import { useCallback, useEffect, useRef, useState } from "react";
import {
  createAudioPlayer,
  setAudioModeAsync,
  setIsAudioActiveAsync,
  type AudioPlayer,
} from "expo-audio";
import {
  getDocumentBriefingLocal,
  saveDocumentBriefingLocal,
  type LocalBriefingRecord,
} from "@/db/document-repository";
import { fetchDocumentBriefing } from "@/services/api";

export type BriefingStatus = "idle" | "analyzing" | "ready" | "dismissed";
export type BriefingPlaybackState = "idle" | "playing" | "paused" | "finished";

const SAS_EXPIRY_BUFFER_MS = 5 * 60 * 1000;

function isSasUrlExpired(
  url?: string | null,
  bufferMs: number = SAS_EXPIRY_BUFFER_MS
): boolean {
  if (!url) return true;
  const match = url.match(/[?&]se=([^&]+)/i);
  if (!match?.[1]) return false;
  const expiryMs = Date.parse(decodeURIComponent(match[1]));
  if (Number.isNaN(expiryMs)) return false;
  return Date.now() + bufferMs >= expiryMs;
}

interface UseDocumentBriefingProps {
  docId: string | null;
  syncStatus?: string;
  autoPlay?: boolean;
}

export function useDocumentBriefing({
  docId,
  syncStatus,
  autoPlay = false,
}: UseDocumentBriefingProps) {
  const [status, setStatus] = useState<BriefingStatus>("idle");
  const [playbackState, setPlaybackState] = useState<BriefingPlaybackState>("idle");
  const isPlaying = playbackState === "playing";
  const [briefing, setBriefing] = useState<LocalBriefingRecord | null>(null);

  const playerRef = useRef<AudioPlayer | null>(null);
  const statusSubRef = useRef<{ remove: () => void } | null>(null);
  const activeDocIdRef = useRef<string | null>(docId);
  activeDocIdRef.current = docId;
  const hasAutoPlayedRef = useRef<boolean>(false);

  const stopAudio = useCallback((nextState: BriefingPlaybackState = "idle") => {
    if (statusSubRef.current) {
      try {
        statusSubRef.current.remove();
      } catch (err) {
        console.warn("[BriefingHook] Error removing status listener:", err);
      }
      statusSubRef.current = null;
    }
    if (playerRef.current) {
      try {
        playerRef.current.pause();
        playerRef.current.remove();
      } catch (err) {
        console.warn("[BriefingHook] Error pausing/removing player:", err);
      }
      playerRef.current = null;
    }
    setPlaybackState(nextState);
  }, []);

  const refreshBriefingAudioUrl = useCallback(
    async (targetDocId: string): Promise<LocalBriefingRecord | null> => {
      try {
        const result = await fetchDocumentBriefing(targetDocId, 4);
        const spokenText = result?.spoken_briefing || result?.ai_response_text;
        if (
          result &&
          result.status === "completed" &&
          spokenText &&
          result.audio_url
        ) {
          await saveDocumentBriefingLocal(targetDocId, result);
          const refreshed = await getDocumentBriefingLocal(targetDocId);
          if (refreshed && activeDocIdRef.current === targetDocId) {
            setBriefing(refreshed);
          }
          return refreshed;
        }
      } catch (err) {
        console.warn(`[BriefingHook] Failed to refresh briefing SAS URL for ${targetDocId}:`, err);
      }
      return null;
    },
    []
  );

  const playWithUrl = useCallback(
    async (url: string, allowRefreshRetry: boolean = true) => {
      const targetDocId = activeDocIdRef.current;
      let resolvedUrl = url;

      if (targetDocId && isSasUrlExpired(resolvedUrl)) {
        console.log(`[BriefingHook] Cached SAS URL expired for ${targetDocId}, refreshing...`);
        const refreshed = await refreshBriefingAudioUrl(targetDocId);
        if (activeDocIdRef.current !== targetDocId) return;
        if (refreshed?.audio_url) {
          resolvedUrl = refreshed.audio_url;
        }
      }

      try {
        stopAudio();

        console.log(`[BriefingHook] Initializing audio playback session for: ${resolvedUrl}`);
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: false,
          interruptionMode: "duckOthers",
          shouldRouteThroughEarpiece: false,
        });
        await setIsAudioActiveAsync(true);

        const player = createAudioPlayer(resolvedUrl, {
          keepAudioSessionActive: true,
        });
        player.volume = 1.0;
        playerRef.current = player;

        const sub = player.addListener("playbackStatusUpdate", (playbackStatus: any) => {
          if (playbackStatus.status === "error" || playbackStatus.error) {
            console.error("[BriefingHook] Audio playback error:", playbackStatus.error || playbackStatus);
            stopAudio();
            if (allowRefreshRetry && targetDocId && activeDocIdRef.current === targetDocId) {
              console.log(`[BriefingHook] Retrying playback with fresh SAS URL for ${targetDocId}...`);
              refreshBriefingAudioUrl(targetDocId).then((refreshed) => {
                if (
                  refreshed?.audio_url &&
                  activeDocIdRef.current === targetDocId
                ) {
                  playWithUrl(refreshed.audio_url, false);
                }
              });
            }
          } else if (playbackStatus.didJustFinish) {
            console.log("[BriefingHook] Briefing audio playback completed.");
            stopAudio("finished");
          }
        });
        statusSubRef.current = sub;

        player.play();
        setPlaybackState("playing");
        console.log("[BriefingHook] Successfully started playing executive briefing audio.");
      } catch (err) {
        console.error("[BriefingHook] Failed to play briefing audio:", err);
        stopAudio();
      }
    },
    [stopAudio, refreshBriefingAudioUrl]
  );

  const play = useCallback(async () => {
    if (!briefing?.audio_url) {
      console.warn("[BriefingHook] No audio URL available for briefing playback");
      return;
    }
    // Resume from current playback position when paused instead of restarting at 0:00
    if (playerRef.current) {
      try {
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: false,
          interruptionMode: "duckOthers",
          shouldRouteThroughEarpiece: false,
        });
        await setIsAudioActiveAsync(true);
        playerRef.current.play();
        setPlaybackState("playing");
        return;
      } catch (err) {
        console.warn("[BriefingHook] Resume failed, reloading player:", err);
      }
    }
    await playWithUrl(briefing.audio_url);
  }, [briefing?.audio_url, playWithUrl]);

  const replay = useCallback(async () => {
    if (!briefing?.audio_url) {
      console.warn("[BriefingHook] No audio URL available for briefing replay");
      return;
    }
    await playWithUrl(briefing.audio_url);
  }, [briefing?.audio_url, playWithUrl]);

  const pause = useCallback(() => {
    if (playerRef.current) {
      try {
        playerRef.current.pause();
      } catch (err) {
        console.warn("[BriefingHook] Error pausing player:", err);
      }
      setPlaybackState("paused");
    }
  }, []);

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      pause();
    } else {
      play();
    }
  }, [isPlaying, pause, play]);

  const dismiss = useCallback(() => {
    stopAudio();
    setStatus("dismissed");
  }, [stopAudio]);

  const reopen = useCallback(() => {
    if (briefing) {
      setStatus("ready");
    }
  }, [briefing]);

  // Load briefing from SQLite cache or poll from server when docId or syncStatus changes
  useEffect(() => {
    let isCancelled = false;
    hasAutoPlayedRef.current = false;

    if (!docId) {
      stopAudio();
      setBriefing(null);
      setStatus("idle");
      return;
    }

    stopAudio();
    setBriefing(null);

    async function resolveBriefing() {
      if (!docId) return;

      // 1. Check local SQLite cache first (0ms latency)
      try {
        const localRecord = await getDocumentBriefingLocal(docId);
        if (isCancelled || activeDocIdRef.current !== docId) return;

        const spoken = localRecord?.spoken_briefing || (localRecord as any)?.ai_response_text;
        if (localRecord && spoken && localRecord.audio_url) {
          console.log(`[BriefingHook] Loaded cached briefing from SQLite for ${docId}`);
          setBriefing(localRecord);
          setStatus("ready");

          const urlExpired = isSasUrlExpired(localRecord.audio_url);
          if (urlExpired) {
            console.log(`[BriefingHook] Cached audio SAS expired for ${docId}; refreshing in background.`);
            const refreshed = await refreshBriefingAudioUrl(docId);
            if (isCancelled || activeDocIdRef.current !== docId) return;
            const urlToPlay = refreshed?.audio_url ?? localRecord.audio_url;
            if (autoPlay && !hasAutoPlayedRef.current && urlToPlay) {
              hasAutoPlayedRef.current = true;
              setTimeout(() => {
                if (activeDocIdRef.current === docId) {
                  playWithUrl(urlToPlay, false);
                }
              }, 350);
            }
            return;
          }

          if (autoPlay && !hasAutoPlayedRef.current) {
            hasAutoPlayedRef.current = true;
            setTimeout(() => {
              if (activeDocIdRef.current === docId) {
                playWithUrl(localRecord.audio_url!);
              }
            }, 350);
          }
          return;
        }
      } catch (dbErr) {
        console.warn(`[BriefingHook] SQLite cache check failed for ${docId}:`, dbErr);
      }

      // 2. Do not fire a wasted wait=8 server poll against a local temp ID while upload is in-flight
      if (syncStatus === "syncing") {
        setStatus("analyzing");
        return;
      }
      if (syncStatus === "error") {
        setStatus("idle");
        return;
      }

      // 3. If not in cache, start analyzing state
      setStatus("analyzing");

      // 4. Poll backend for briefing (supports server-side long polling up to 8s per attempt)
      let attempts = 0;
      const maxAttempts = 6;

      while (!isCancelled && activeDocIdRef.current === docId && attempts < maxAttempts) {
        attempts++;
        try {
          const result = await fetchDocumentBriefing(docId, 8);
          if (isCancelled || activeDocIdRef.current !== docId) return;

          const spokenText = result?.spoken_briefing || result?.ai_response_text;

          // Only accept briefing once audio_url is generated and attached
          if (
            result &&
            result.status === "completed" &&
            spokenText &&
            result.audio_url
          ) {
            await saveDocumentBriefingLocal(docId, result);
            const saved = await getDocumentBriefingLocal(docId);
            if (isCancelled || activeDocIdRef.current !== docId) return;

            const finalRecord: LocalBriefingRecord = saved || {
              id: result.id,
              document_id: docId,
              type: "briefing",
              overview: result.overview || "",
              spoken_briefing: spokenText,
              audio_url: result.audio_url,
              key_takeaways: result.key_takeaways || [],
              definitions: result.definitions || [],
              citations: result.citations || [],
              created_at: Math.floor(Date.now() / 1000),
            };

            setBriefing(finalRecord);
            setStatus("ready");
            console.log(`[BriefingHook] Briefing ready with audio for ${docId}: ${finalRecord.audio_url}`);

            if (autoPlay && !hasAutoPlayedRef.current && finalRecord.audio_url) {
              hasAutoPlayedRef.current = true;
              setTimeout(() => {
                if (activeDocIdRef.current === docId) {
                  playWithUrl(finalRecord.audio_url!);
                }
              }, 350);
            }
            return;
          }

          // If still analyzing, wait 1.5 seconds before next poll
          await new Promise((res) => setTimeout(res, 1500));
        } catch (pollErr) {
          console.warn(`[BriefingHook] Briefing poll attempt ${attempts} error:`, pollErr);
          await new Promise((res) => setTimeout(res, 1500));
        }
      }

      // If exhausted attempts and still not completed, fall back to idle
      if (!isCancelled && activeDocIdRef.current === docId) {
        setStatus("idle");
      }
    }

    resolveBriefing();

    return () => {
      isCancelled = true;
      stopAudio();
    };
  }, [docId, syncStatus, autoPlay, stopAudio, playWithUrl, refreshBriefingAudioUrl]);

  return {
    status,
    playbackState,
    isPlaying,
    briefing,
    play,
    replay,
    pause,
    togglePlay,
    dismiss,
    reopen,
  };
}
