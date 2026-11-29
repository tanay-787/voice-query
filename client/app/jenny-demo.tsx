import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { router } from "expo-router";
import { AppSymbol } from "@/components/primitives/app-symbol";
import {
  JennyDock,
  type JennyDockMode,
} from "@/components/organisms/jenny-dock";
import { useTheme } from "@/context/theme-context";

const ALL_MODES: Array<{ mode: JennyDockMode; label: string }> = [
  { mode: "idle", label: "Idle" },
  { mode: "analyzing", label: "Analyzing" },
  { mode: "briefing_playing", label: "Briefing" },
  { mode: "briefing_paused", label: "Paused" },
  { mode: "briefing_finished", label: "Finished" },
  { mode: "listening", label: "Listening" },
  { mode: "understanding", label: "Understanding" },
  { mode: "reviewing", label: "Reviewing" },
  { mode: "speaking", label: "Speaking" },
];

export default function JennyDemoScreen() {
  const insets = useSafeAreaInsets();
  const { theme, isDark } = useTheme();

  const [mode, setMode] = useState<JennyDockMode>("idle");
  const [hasBriefing, setHasBriefing] = useState<boolean>(true);
  const [lastAction, setLastAction] = useState<string>(
    "Tap the corner Hinge or pick a state below"
  );

  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) {
      clearTimeout(timer);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  const setManualMode = (nextMode: JennyDockMode, note?: string) => {
    clearTimers();
    setMode(nextMode);
    setLastAction(note ?? `State → ${nextMode}`);
  };

  const runBriefingSimulation = () => {
    clearTimers();
    setHasBriefing(true);
    setMode("analyzing");
    setLastAction("Simulating: Analyzing (1.6s) → Briefing → Finished (stays open)");

    timersRef.current.push(
      setTimeout(() => {
        setMode("briefing_playing");
      }, 1600),
      setTimeout(() => {
        setMode("briefing_finished");
      }, 4800)
    );
  };

  const runVoiceTurnSimulation = () => {
    clearTimers();
    setMode("listening");
    setLastAction(
      "Simulating: Listening → Understanding → Reviewing → Speaking → Listening"
    );

    timersRef.current.push(
      setTimeout(() => {
        setMode("understanding");
      }, 1400),
      setTimeout(() => {
        setMode("reviewing");
      }, 2800),
      setTimeout(() => {
        setMode("speaking");
      }, 4200),
      setTimeout(() => {
        setMode("listening");
      }, 6400)
    );
  };

  const handlePrimaryPress = () => {
    clearTimers();
    const isInVoice =
      mode === "listening" ||
      mode === "understanding" ||
      mode === "reviewing" ||
      mode === "speaking";

    if (isInVoice) {
      setMode("idle");
      setLastAction("Hinge tapped → Stopped live voice session");
      return;
    }

    if (
      mode === "briefing_playing" ||
      mode === "briefing_paused" ||
      mode === "briefing_finished"
    ) {
      setMode("listening");
      setLastAction("Hinge tapped → Interrupted briefing directly into Listening");
      return;
    }

    setMode("listening");
    setLastAction("Hinge tapped → Started Jenny voice (Listening)");
  };

  const handleToggleBriefingPlay = () => {
    clearTimers();
    if (mode === "briefing_playing") {
      setMode("briefing_paused");
      setLastAction("Wing tapped → Paused briefing");
    } else {
      setMode("briefing_playing");
      setLastAction("Wing tapped → Resumed briefing");
    }
  };

  const handleReplayBriefing = () => {
    clearTimers();
    setMode("briefing_playing");
    setLastAction("Wing tapped → Replaying briefing");
  };

  const handleCloseBriefing = () => {
    clearTimers();
    setHasBriefing(false);
    setMode("idle");
    setLastAction("Wing Close (✕) tapped → Tucked back to corner Hinge");
  };

  const handleRecallBriefing = () => {
    clearTimers();
    setMode("briefing_playing");
    setLastAction("Recall (✦) tapped → Opened briefing");
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <StatusBar style={isDark ? "light" : "dark"} />

      {/* Header */}
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 8,
            borderBottomColor: theme.borderSubtle,
            backgroundColor: theme.background,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to document viewer"
          hitSlop={10}
          onPress={() => router.back()}
          style={({ pressed }) => [
            styles.backBtn,
            { opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <AppSymbol
            name="chevron.left"
            fallback="chevron-left"
            size={20}
            color={theme.textPrimary}
          />
          <Text style={[styles.backLabel, { color: theme.textPrimary }]}>
            Canvas
          </Text>
        </Pressable>

        <Text style={[styles.headerTitle, { color: theme.textPrimary }]}>
          Jenny Dock Lab
        </Text>

        <View style={styles.headerSpacer} />
      </View>

      {/* Scrollable Mock PDF Paper + Simulator Controls */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 110 },
        ]}
      >
        {/* Sandbox Controls Card */}
        <View
          style={[
            styles.controlsCard,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
            },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>
            EVENT LOG
          </Text>
          <Text style={[styles.eventText, { color: theme.textPrimary }]}>
            {lastAction}
          </Text>

          <Text
            style={[
              styles.sectionTitle,
              { color: theme.textSecondary, marginTop: 14 },
            ]}
          >
            AUTO FLOWS
          </Text>
          <View style={styles.chipRow}>
            <Pressable
              onPress={runBriefingSimulation}
              style={[
                styles.flowBtn,
                { backgroundColor: theme.actionPrimary },
              ]}
            >
              <Text
                style={[styles.flowBtnText, { color: theme.actionPrimaryLabel }]}
              >
                ▶ Briefing Flow
              </Text>
            </Pressable>

            <Pressable
              onPress={runVoiceTurnSimulation}
              style={[
                styles.flowBtn,
                { backgroundColor: theme.actionPrimary },
              ]}
            >
              <Text
                style={[styles.flowBtnText, { color: theme.actionPrimaryLabel }]}
              >
                ▶ Voice Turn Flow
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setHasBriefing((prev) => !prev)}
              style={[
                styles.chip,
                {
                  backgroundColor: theme.surfaceMuted,
                  borderColor: hasBriefing ? theme.actionPrimary : theme.border,
                },
              ]}
            >
              <Text style={[styles.chipText, { color: theme.textPrimary }]}>
                Recallable: {hasBriefing ? "On" : "Off"}
              </Text>
            </Pressable>
          </View>

          <Text
            style={[
              styles.sectionTitle,
              { color: theme.textSecondary, marginTop: 14 },
            ]}
          >
            MANUAL STATES
          </Text>
          <View style={styles.chipRow}>
            {ALL_MODES.map((item) => {
              const selected = mode === item.mode;
              return (
                <Pressable
                  key={item.mode}
                  onPress={() => setManualMode(item.mode)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: selected
                        ? theme.actionPrimary
                        : theme.surfaceMuted,
                      borderColor: selected ? theme.actionPrimary : theme.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      {
                        color: selected
                          ? theme.actionPrimaryLabel
                          : theme.textPrimary,
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Simulated PDF Page Canvas for Visual Contrast & Scroll Testing */}
        <View
          style={[
            styles.mockPaper,
            {
              backgroundColor: isDark ? "#1C1C1E" : "#FFFFFF",
              borderColor: theme.borderSubtle,
            },
          ]}
        >
          <Text style={[styles.paperTitle, { color: theme.textPrimary }]}>
            Attention Is All You Need
          </Text>
          <Text style={[styles.paperMeta, { color: theme.textSecondary }]}>
            Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit...
          </Text>

          <Text style={[styles.paperHeading, { color: theme.textPrimary }]}>
            3 Model Architecture
          </Text>
          <Text style={[styles.paperBody, { color: theme.textSecondary }]}>
            Most competitive neural sequence transduction models have an
            encoder-decoder structure. Here, the encoder maps an input sequence
            of symbol representations (x₁, ..., xₙ) to a sequence of continuous
            representations z = (z₁, ..., zₙ). Given z, the decoder then
            generates an output sequence (y₁, ..., yₘ) of symbols one element
            at a time.
          </Text>

          <View
            style={[
              styles.mockFigure,
              {
                backgroundColor: theme.surfaceMuted,
                borderColor: theme.border,
              },
            ]}
          >
            <Text style={[styles.figureText, { color: theme.textSecondary }]}>
              Figure 1: Scaled Dot-Product & Multi-Head Attention Blocks
            </Text>
          </View>

          <Text style={[styles.paperBody, { color: theme.textSecondary }]}>
            The Transformer follows this overall architecture using stacked
            self-attention and point-wise, fully connected layers for both the
            encoder and decoder. Scroll up and down behind the bottom-right dock
            to inspect glass refraction, corner reachability, and reading-spine
            clearance across every state.
          </Text>

          <Text style={[styles.paperBody, { color: theme.textSecondary }]}>
            3.2.1 Scaled Dot-Product Attention: We compute the dot products of
            the query with all keys, divide each by √dₖ, and apply a softmax
            function to obtain the weights on the values. In practice, we
            compute the attention function on a set of queries simultaneously,
            packed together into a matrix Q.
          </Text>
        </View>
      </ScrollView>

      {/* Bottom-Right Anchored Jenny Dock */}
      <View
        pointerEvents="box-none"
        style={[
          styles.dockOverlay,
          { bottom: insets.bottom + 14 },
        ]}
      >
        <JennyDock
          mode={mode}
          hasBriefing={hasBriefing}
          onPrimaryPress={handlePrimaryPress}
          onToggleBriefingPlay={handleToggleBriefingPlay}
          onReplayBriefing={handleReplayBriefing}
          onCloseBriefing={handleCloseBriefing}
          onRecallBriefing={handleRecallBriefing}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 14,
    paddingBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minWidth: 74,
  },
  backLabel: {
    fontSize: 15,
    fontWeight: "500",
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  headerSpacer: {
    minWidth: 74,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
  },
  controlsCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.6,
    marginBottom: 6,
  },
  eventText: {
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  flowBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 14,
  },
  flowBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: {
    fontSize: 12.5,
    fontWeight: "500",
  },
  mockPaper: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 20,
    gap: 12,
  },
  paperTitle: {
    fontSize: 20,
    fontWeight: "700",
    letterSpacing: -0.4,
  },
  paperMeta: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  paperHeading: {
    fontSize: 15,
    fontWeight: "600",
    marginTop: 6,
  },
  paperBody: {
    fontSize: 14,
    lineHeight: 21,
  },
  mockFigure: {
    height: 140,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
    marginVertical: 4,
  },
  figureText: {
    fontSize: 12.5,
    fontWeight: "500",
    textAlign: "center",
  },
  dockOverlay: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "flex-end",
  },
});
