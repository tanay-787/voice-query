/**
 * useVoiceSession
 *
 * Orchestrates the full-duplex real-time conversational voice loop for VoiceQuery:
 * - Captures 16kHz Int16 Mono PCM audio via expo-audio's useAudioStream.
 * - Manages bidirectional WebSocket communication via VoiceSessionClient.
 * - Controls the half-duplex turn-taking state machine (Listening vs Speaking).
 * - Implements a 150ms CoreAudio teardown buffer when transitioning from speech
 *   playback back to mic recording to avoid AVAudioSessionErrorCodeCannotInterruptOthers.
 *
 * Invariants:
 * - Half-Duplex: Mic capture is stopped when assistant is speaking (BOT_STARTED_SPEAKING)
 *   to eliminate acoustic echo feedback.
 * - Re-Arm Cooldown: 150ms timer allows AVPlayer to detach before AVAudioEngine starts.
 *
 * See docs/architecture/voice-pipeline.md for full specification.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  useAudioStream,
  setAudioModeAsync,
  setIsAudioActiveAsync,
  requestRecordingPermissionsAsync,
} from "expo-audio";
import {
  VoiceSessionClient,
  type VoiceSessionStatus,
  type VoiceSessionEvent,
} from "@/services/voice-session";
import { PcmAudioPlayer } from "@/services/pcm-player";

interface UseVoiceSessionProps {
  docId: string | null;
  currentPage: number;
  onCitationNavigate?: (page: number) => void;
}

export function useVoiceSession({
  docId,
  currentPage,
  onCitationNavigate,
}: UseVoiceSessionProps) {
  const [status, setStatus] = useState<VoiceSessionStatus>("disconnected");
  const statusRef = useRef<VoiceSessionStatus>("disconnected");
  statusRef.current = status;

  const [lastCitation, setLastCitation] = useState<{
    page: number;
    quote?: string;
    primary?: boolean;
  } | null>(null);
  const [userTranscript, setUserTranscript] = useState<string | null>(null);
  const [assistantResponse, setAssistantResponse] = useState<string | null>(null);
  const [primaryAnchorPage, setPrimaryAnchorPage] = useState<number | null>(null);
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const autoScrollRef = useRef<boolean>(true);
  autoScrollRef.current = autoScroll;

  // Track whether auto-navigation has already occurred for the current turn
  const hasNavigatedThisTurnRef = useRef<boolean>(false);

  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const isProcessingRef = useRef<boolean>(false);

  const setIsProcessingSync = useCallback((processing: boolean) => {
    isProcessingRef.current = processing;
    setIsProcessing(processing);
  }, []);

  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const isReceivingTtsRef = useRef<boolean>(false);

  const setIsSpeakingSync = useCallback((speaking: boolean) => {
    isSpeakingRef.current = speaking;
    setIsSpeaking(speaking);
  }, []);

  const clientRef = useRef<VoiceSessionClient | null>(null);
  const currentPageRef = useRef<number>(currentPage);
  currentPageRef.current = currentPage;
  const onCitationNavigateRef = useRef(onCitationNavigate);
  onCitationNavigateRef.current = onCitationNavigate;

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rearmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Setup real-time PCM audio streaming from microphone
  const { stream: audioStream, isStreaming } = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: "int16",
    onBuffer: (buffer) => {
      if (
        clientRef.current &&
        statusRef.current === "connected" &&
        !isSpeakingRef.current &&
        !isReceivingTtsRef.current
      ) {
        clientRef.current.sendAudioChunk(buffer.data);
      }
    },
  });

  const isStartingRecordingRef = useRef<boolean>(false);

  const startRecording = useCallback(async () => {
    if (isStartingRecordingRef.current) return;
    if (statusRef.current !== "connected" && statusRef.current !== "connecting") return;
    if (isSpeakingRef.current || isReceivingTtsRef.current) return;
    if (audioStream.isStreaming) return;

    isStartingRecordingRef.current = true;
    hasNavigatedThisTurnRef.current = false;
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        console.warn("[useVoiceSession] Microphone permission was not granted.");
        return;
      }

      if (
        statusRef.current !== "connected" ||
        isSpeakingRef.current ||
        isReceivingTtsRef.current
      ) {
        return;
      }

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        interruptionMode: "duckOthers",
        shouldRouteThroughEarpiece: false,
      });
      await setIsAudioActiveAsync(true);

      if (
        statusRef.current === "connected" &&
        !isSpeakingRef.current &&
        !isReceivingTtsRef.current &&
        !audioStream.isStreaming
      ) {
        await audioStream.start();
        console.log("[useVoiceSession] Native 16kHz PCM audio stream active.");
      }
    } catch (err) {
      console.warn("[useVoiceSession] Error starting microphone stream:", err);
    } finally {
      isStartingRecordingRef.current = false;
    }
  }, [audioStream]);

  const stopRecording = useCallback(() => {
    if (rearmTimerRef.current) {
      clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
    try {
      if (audioStream.isStreaming) {
        audioStream.stop();
        console.log("[useVoiceSession] Native 16kHz PCM audio stream paused/stopped.");
      }
    } catch (err) {
      console.warn("[useVoiceSession] Error stopping microphone stream:", err);
    }
  }, [audioStream]);

  const startRecordingRef = useRef(startRecording);
  startRecordingRef.current = startRecording;

  const stopRecordingRef = useRef(stopRecording);
  stopRecordingRef.current = stopRecording;

  const pcmPlayerRef = useRef<PcmAudioPlayer | null>(null);
  if (!pcmPlayerRef.current) {
    pcmPlayerRef.current = new PcmAudioPlayer((playing) => {
      if (playing) {
        isReceivingTtsRef.current = false;
        setIsProcessingSync(false);
      }
      setIsSpeakingSync(playing);
      if (!playing && statusRef.current === "connected" && !isProcessingRef.current) {
        console.log("[useVoiceSession] Playback completed. Re-arming microphone for next turn...");
        if (rearmTimerRef.current) {
          clearTimeout(rearmTimerRef.current);
        }
        rearmTimerRef.current = setTimeout(() => {
          if (
            statusRef.current === "connected" &&
            !isSpeakingRef.current &&
            !isProcessingRef.current &&
            !isReceivingTtsRef.current
          ) {
            startRecordingRef.current?.();
          }
        }, 150);
      }
    });
  }

  // Activate microphone hardware when WebSocket session connects
  useEffect(() => {
    if (status === "connected") {
      startRecordingRef.current?.();
    } else {
      stopRecordingRef.current?.();
      pcmPlayerRef.current?.stop();
    }
  }, [status]);

  // Sync reading position whenever currentPage changes and session is connected
  useEffect(() => {
    if (status === "connected" && clientRef.current) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        clientRef.current?.sendReadingPosition(currentPage);
      }, 250);
    }
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [currentPage, status]);

  // Teardown when docId changes or component unmounts
  useEffect(() => {
    return () => {
      if (rearmTimerRef.current) {
        clearTimeout(rearmTimerRef.current);
        rearmTimerRef.current = null;
      }
      if (clientRef.current) {
        clientRef.current.disconnect();
        clientRef.current = null;
      }
      pcmPlayerRef.current?.destroy();
    };
  }, [docId]);

  const connect = useCallback(() => {
    if (!docId) return;

    if (clientRef.current) {
      clientRef.current.disconnect();
    }

    const client = new VoiceSessionClient(docId, currentPageRef.current, {
      onStatusChange: (newStatus) => {
        setStatus(newStatus);
        if (newStatus !== "connected") {
          isReceivingTtsRef.current = false;
          setIsProcessingSync(false);
          setIsSpeakingSync(false);
          stopRecording();
          pcmPlayerRef.current?.stop();
        }
      },
      onEvent: (event: VoiceSessionEvent) => {
        if (event.type === "NAVIGATE_PAGE") {
          const isPrimary = event.primary ?? true;
          setLastCitation({ page: event.page, quote: event.quote, primary: isPrimary });
          if (isPrimary) {
            setPrimaryAnchorPage(event.page);
            if (autoScrollRef.current && !hasNavigatedThisTurnRef.current) {
              console.log(`[useVoiceSession] Auto-navigating (NAVIGATE_PAGE) to primary Page ${event.page}`);
              hasNavigatedThisTurnRef.current = true;
              onCitationNavigateRef.current?.(event.page);
            }
          }
        } else if (event.type === "TRANSCRIPTION") {
          if (event.role === "assistant") {
            setAssistantResponse(event.text);
            if (event.primary_page) {
              setPrimaryAnchorPage(event.primary_page);
              if (autoScrollRef.current && !hasNavigatedThisTurnRef.current) {
                console.log(
                  `[useVoiceSession] Auto-navigating (TRANSCRIPTION fallback) to primary Page ${event.primary_page}`
                );
                hasNavigatedThisTurnRef.current = true;
                onCitationNavigateRef.current?.(event.primary_page);
              }
            }
          } else {
            hasNavigatedThisTurnRef.current = false;
            setUserTranscript(event.text);
          }
        } else if (event.type === "BOT_PROCESSING") {
          setIsProcessingSync(true);
        } else if (event.type === "BOT_STARTED_SPEAKING") {
          // Pause mic for half-duplex isolation while TTS chunks buffer; keep state in processing
          // until PcmAudioPlayer begins actual speaker playback.
          isReceivingTtsRef.current = true;
          stopRecording();
          pcmPlayerRef.current?.clearBuffer();
        } else if (event.type === "BOT_STOPPED_SPEAKING") {
          isReceivingTtsRef.current = false;
          pcmPlayerRef.current
            ?.playBufferedTurn()
            .then((started) => {
              // Do NOT drop back to listening if playback is already active (e.g. safetyTimer triggered)
              if (!started && !pcmPlayerRef.current?.isCurrentlyPlaying()) {
                console.log("[useVoiceSession] No audio was buffered to play. Re-arming microphone.");
                setIsProcessingSync(false);
                setIsSpeakingSync(false);
                startRecording();
              }
            })
            .catch((err) => {
              console.error("[useVoiceSession] Error playing buffered turn:", err);
              if (!pcmPlayerRef.current?.isCurrentlyPlaying()) {
                setIsProcessingSync(false);
                setIsSpeakingSync(false);
                startRecording();
              }
            });
        } else if (event.type === "INTERRUPT") {
          hasNavigatedThisTurnRef.current = false;
          isReceivingTtsRef.current = false;
          if (rearmTimerRef.current) {
            clearTimeout(rearmTimerRef.current);
            rearmTimerRef.current = null;
          }
          pcmPlayerRef.current?.stop();
          setIsProcessingSync(false);
          setIsSpeakingSync(false);
          startRecording();
        }
      },
      onAudioData: (data: ArrayBuffer) => {
        pcmPlayerRef.current?.appendChunk(data);
      },
      onError: (err) => {
        console.warn("[useVoiceSession] Error:", err.message);
      },
    });

    clientRef.current = client;
    client.connect();
  }, [docId, setIsProcessingSync, setIsSpeakingSync, startRecording, stopRecording]);

  const disconnect = useCallback(() => {
    if (rearmTimerRef.current) {
      clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
    if (clientRef.current) {
      clientRef.current.disconnect();
      clientRef.current = null;
    }
    pcmPlayerRef.current?.destroy();
    stopRecording();
    setStatus("disconnected");
    isReceivingTtsRef.current = false;
    setIsProcessingSync(false);
    setIsSpeakingSync(false);
  }, [setIsProcessingSync, setIsSpeakingSync, stopRecording]);

  const toggle = useCallback(() => {
    if (status === "connected" || status === "connecting") {
      disconnect();
    } else {
      connect();
    }
  }, [status, connect, disconnect]);

  const interrupt = useCallback(() => {
    if (rearmTimerRef.current) {
      clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
    clientRef.current?.interrupt();
    pcmPlayerRef.current?.stop();
    isReceivingTtsRef.current = false;
    setIsProcessingSync(false);
    setIsSpeakingSync(false);
    startRecording();
  }, [setIsProcessingSync, setIsSpeakingSync, startRecording]);

  const sendReadingPosition = useCallback((page: number) => {
    clientRef.current?.sendReadingPosition(page);
  }, []);

  const clearAssistantResponse = useCallback(() => {
    setAssistantResponse(null);
    setPrimaryAnchorPage(null);
    hasNavigatedThisTurnRef.current = false;
  }, []);

  return {
    status,
    isConnected: status === "connected",
    isConnecting: status === "connecting",
    isListening: isStreaming,
    isProcessing,
    isSpeaking,
    lastCitation,
    lastTranscript: userTranscript,
    userTranscript,
    assistantResponse,
    primaryAnchorPage,
    autoScroll,
    setAutoScroll,
    toggleAutoScroll: () => setAutoScroll((prev) => !prev),
    clearAssistantResponse,
    connect,
    disconnect,
    toggle,
    interrupt,
    sendReadingPosition,
  };
}
