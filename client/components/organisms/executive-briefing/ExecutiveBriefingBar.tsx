import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { AppSymbol } from "@/components/primitives/app-symbol";
import { GlassSurface } from "@/components/primitives/glass-surface";
import { useTheme } from "@/context/theme-context";
import type { BriefingBarProps } from "./types";

function triggerImpact() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }
}

export const ExecutiveBriefingBar: React.FC<BriefingBarProps> = ({
  isPlaying,
  isSummaryOpen = false,
  onTogglePlay,
  onDismiss,
  onToggleSummary,
  style,
}) => {
  const { theme, isDark } = useTheme();
  const reducedMotion = useReducedMotion();

  const handlePlayToggle = () => {
    triggerImpact();
    onTogglePlay();
  };

  const handleDismiss = () => {
    triggerImpact();
    onDismiss();
  };

  const handleSummaryToggle = () => {
    triggerImpact();
    onToggleSummary();
  };

  return (
    <GlassSurface borderRadius={26} style={[styles.connectedSurface, style]}>
      <View style={styles.connectedBar}>
        {/* Left: Summary toggle & Briefing Status */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isSummaryOpen ? "Hide executive summary" : "View executive summary"}
          hitSlop={6}
          onPress={handleSummaryToggle}
          style={({ pressed }) => [
            styles.statusCluster,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
          {isPlaying ? (
            <AppSymbol
              name="waveform"
              fallback="volume-2"
              size={15}
              color={theme.textPrimary}
              animationSpec={
                reducedMotion
                  ? undefined
                  : { effect: { type: "pulse" }, repeating: true }
              }
            />
          ) : (
            <AppSymbol
              name="sparkles"
              fallback="zap"
              size={15}
              color={theme.textPrimary}
            />
          )}
          <Text
            style={[styles.connectedLabel, { color: theme.textPrimary }]}
            numberOfLines={1}
          >
            {isPlaying ? "Playing Briefing" : "Executive Briefing"}
          </Text>
        </Pressable>

        {/* Right Controls */}
        <View style={styles.actionsCluster}>
          {/* Play/Pause Button */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? "Stop briefing playback" : "Play executive briefing"}
            hitSlop={6}
            onPress={handlePlayToggle}
            style={({ pressed }) => [
              styles.circleBtn,
              {
                backgroundColor: isDark
                  ? "rgba(255, 255, 255, 0.12)"
                  : "rgba(0, 0, 0, 0.06)",
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <AppSymbol
              name={isPlaying ? "stop.fill" : "play.fill"}
              fallback={isPlaying ? "square" : "play"}
              size={11}
              color={theme.textPrimary}
            />
          </Pressable>

          {/* Dismiss Button */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss briefing"
            hitSlop={6}
            onPress={handleDismiss}
            style={({ pressed }) => [
              styles.circleBtn,
              {
                backgroundColor: isDark
                  ? "rgba(255, 255, 255, 0.12)"
                  : "rgba(0, 0, 0, 0.06)",
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <AppSymbol
              name="xmark"
              fallback="x"
              size={11}
              color={theme.textSecondary}
            />
          </Pressable>
        </View>
      </View>
    </GlassSurface>
  );
};

const styles = StyleSheet.create({
  connectedSurface: {
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 14,
    elevation: 6,
  },
  connectedBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 50,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 7,
    gap: 10,
  },
  statusCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  connectedLabel: {
    fontSize: 14,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  actionsCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  circleBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
});
