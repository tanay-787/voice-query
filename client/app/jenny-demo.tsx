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
  type JennyBriefingData,
  type JennyDockMode,
} from "@/components/organisms/jenny-dock";
import { useTheme } from "@/context/theme-context";

const ALL_MODES: Array<{ mode: JennyDockMode; label: string }> = [
  { mode: "idle", label: "Idle" },
  { mode: "analyzing", label: "Analyzing" },
  { mode: "briefing_ready", label: "Ready (FAB)" },
  { mode: "briefing_playing", label: "Briefing" },
  { mode: "briefing_paused", label: "Paused" },
  { mode: "briefing_finished", label: "Finished" },
  { mode: "listening", label: "Listening" },
  { mode: "reviewing", label: "Thinking…" },
  { mode: "speaking", label: "Speaking" },
];

const MOCK_BRIEFING: JennyBriefingData = {
  title: "Attention Is All You Need",
  overview:
    "Introduces the Transformer, replacing recurrence and convolutions with multi-head self-attention for parallel sequence modeling.",
  key_takeaways: [
    {
      point:
        "Sequential RNN bottlenecks preclude training parallelization across sequence lengths.",
      page: 1,
    },
    {
      point:
        "Stacked encoder-decoder architecture built on self-attention and feed-forward sublayers.",
      page: 3,
    },
    {
      point:
        "Scaled Dot-Product Attention scales query-key dot products by 1/√dₖ before softmax.",
      page: 4,
    },
    {
      point:
        "Achieves 28.4 BLEU on WMT 2014 English-to-German and 41.8 BLEU on English-to-French.",
      page: 8,
    },
  ],
};

export default function JennyDemoScreen() {
  const insets = useSafeAreaInsets();
  const { theme, isDark } = useTheme();

  const [mode, setMode] = useState<JennyDockMode>("idle");
  const [currentPage, setCurrentPage] = useState<number>(3);
  const [lastAction, setLastAction] = useState<string>(
    "Tap the bottom-right Jenny FAB or run ▶ Briefing Flow"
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
    setMode("analyzing");
    setLastAction(
      "Step 1: Analyzing → Step 2: [✦] peels UP from Jenny FAB → Step 3: Card morphs out of [✦]"
    );

    timersRef.current.push(
      setTimeout(() => {
        setMode("briefing_ready");
      }, 1500),
      setTimeout(() => {
        setMode("briefing_playing");
      }, 2700),
      setTimeout(() => {
        setMode("briefing_finished");
      }, 6000)
    );
  };

  const runVoiceTurnSimulation = () => {
    clearTimers();
    setMode("listening");
    setLastAction(
      "Simulating: Listening → [Thinking → Finding → Tracing → Reviewing] → Speaking → Listening"
    );

    timersRef.current.push(
      setTimeout(() => {
        setMode("reviewing");
      }, 1400),
      setTimeout(() => {
        setMode("speaking");
      }, 5500),
      setTimeout(() => {
        setMode("listening");
      }, 7700)
    );
  };

  const handlePrimaryPress = () => {
    clearTimers();
    const isInVoice =
      mode === "listening" ||
      mode === "reviewing" ||
      mode === "speaking";

    if (isInVoice) {
      setMode("idle");
      setLastAction("Hinge tapped → Stopped live voice session");
      return;
    }

    setMode("listening");
    setLastAction("Jenny FAB tapped → Upper [✦] tucked away, started Listening");
  };

  const handleOpenBriefing = () => {
    clearTimers();
    setMode("briefing_playing");
    setLastAction("Upper [✦] tapped → Card morphed out of [✦], Jenny FAB disabled");
  };

  const handleToggleBriefingPlay = () => {
    clearTimers();
    if (mode === "briefing_playing") {
      setMode("briefing_paused");
      setLastAction("Upper FAB tapped → Paused briefing");
    } else {
      setMode("briefing_playing");
      setLastAction("Upper FAB tapped → Resumed briefing");
    }
  };

  const handleReplayBriefing = () => {
    clearTimers();
    setMode("briefing_playing");
    setLastAction("Upper FAB tapped → Replaying briefing");
  };

  const handleCloseBriefing = () => {
    clearTimers();
    setMode("briefing_ready");
    setLastAction(
      "Card closed → Melted back into upper [✦], Jenny FAB re-enabled"
    );
  };

  const handleNavigatePage = (page: number) => {
    setCurrentPage(page);
    setLastAction(`Chip P. ${page} tapped → Navigated PDF canvas to Page ${page}`);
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

        <Text style={[styles.pageBadge, { color: theme.textSecondary }]}>
          Page {currentPage}
        </Text>
      </View>

      {/* Scrollable Mock PDF Paper + Simulator Controls */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 270 },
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

        {/* Simulated PDF Page Canvas */}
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
            3 Model Architecture (Currently viewing Page {currentPage})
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
            encoder and decoder. Scroll up and down behind the bottom dock and
            card to verify legibility and frosted contrast.
          </Text>
        </View>
      </ScrollView>

      {/* Unified 2-Stage Morph Dock + Card Overlay */}
      <View
        pointerEvents="box-none"
        style={[styles.bottomSlot, { bottom: insets.bottom + 14 }]}
      >
        <JennyDock
          mode={mode}
          briefing={MOCK_BRIEFING}
          currentPage={currentPage}
          onPrimaryPress={handlePrimaryPress}
          onOpenBriefing={handleOpenBriefing}
          onToggleBriefingPlay={handleToggleBriefingPlay}
          onReplayBriefing={handleReplayBriefing}
          onCloseBriefing={handleCloseBriefing}
          onNavigatePage={handleNavigatePage}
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
  pageBadge: {
    minWidth: 74,
    textAlign: "right",
    fontSize: 13,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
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
  bottomSlot: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "flex-end",
  },
});
