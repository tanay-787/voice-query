import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { AppSymbol } from "@/components/primitives/app-symbol";
import { GlassSurface } from "@/components/primitives/glass-surface";
import { RippleButton } from "@/components/primitives/ripple-button";
import { useTheme } from "@/context/theme-context";
import type { VoicePillProps } from "./types";

export type { VoicePillProps };

function triggerImpact() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }
}

export const VoicePill: React.FC<VoicePillProps> = ({
  status,
  lastTranscript,
  isSpeaking = false,
  onToggle,
  onInterrupt,
  style,
}) => {
  const { theme, isDark } = useTheme();
  const reducedMotion = useReducedMotion();

  const handleToggle = () => {
    triggerImpact();
    onToggle();
  };

  return (
    <View style={[styles.wrapper, style]} pointerEvents="box-none">
      {/* User Transcription Toast Pill */}
      {lastTranscript ? (
        <GlassSurface borderRadius={18} blurIntensity={80} style={styles.toastSurface}>
          <View style={styles.toastInner}>
            <AppSymbol
              name="person.fill"
              fallback="user"
              size={11}
              color={theme.textPrimary}
            />
            <Text
              numberOfLines={1}
              style={[styles.toastText, { color: theme.textPrimary }]}
            >
              “{lastTranscript}”
            </Text>
          </View>
        </GlassSurface>
      ) : null}

      {/* Main Interactive Voice Pill */}
      {status === "connected" ? (
        <GlassSurface borderRadius={26} style={styles.connectedSurface}>
          <View style={styles.connectedBar}>
            {/* Live Voice State */}
            <View style={styles.statusCluster}>
              {isSpeaking ? (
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
                  name="waveform.and.mic"
                  fallback="mic"
                  size={15}
                  color={theme.textPrimary}
                  animationSpec={
                    reducedMotion
                      ? undefined
                      : { effect: { type: "pulse" }, repeating: true }
                  }
                />
              )}
              <Text
                style={[styles.connectedLabel, { color: theme.textPrimary }]}
                numberOfLines={1}
              >
                {isSpeaking ? "Speaking" : "Listening"}
              </Text>
            </View>

            {/* Right Controls */}
            <View style={styles.actionsCluster}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Stop voice session"
                hitSlop={6}
                onPress={handleToggle}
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
                  name="stop.fill"
                  fallback="square"
                  size={11}
                  color={theme.textPrimary}
                />
              </Pressable>
            </View>
          </View>
        </GlassSurface>
      ) : status === "connecting" ? (
        <GlassSurface
          borderRadius={18}
          glassStyle="regular"
          blurIntensity={85}
          style={styles.pillGlassWrapper}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Connecting to voice session. Tap to cancel"
            onPress={handleToggle}
            style={({ pressed }) => [
              styles.glassCtaButton,
              {
                opacity: pressed ? 0.75 : 1,
                transform: [{ scale: pressed ? 0.97 : 1 }],
              },
            ]}
          >
            <ActivityIndicator size="small" color={theme.textPrimary} />
            <Text style={[styles.glassCtaLabel, { color: theme.textPrimary }]}>
              Connecting…
            </Text>
          </Pressable>
        </GlassSurface>
      ) : status === "error" ? (
        <GlassSurface
          borderRadius={18}
          glassStyle="regular"
          blurIntensity={85}
          style={styles.pillGlassWrapper}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Connection failed. Tap to retry"
            onPress={handleToggle}
            style={({ pressed }) => [
              styles.glassCtaButton,
              {
                opacity: pressed ? 0.75 : 1,
                transform: [{ scale: pressed ? 0.97 : 1 }],
              },
            ]}
          >
            <AppSymbol
              name="exclamationmark.triangle.fill"
              fallback="alert-circle"
              size={14}
              color="#F87171"
            />
            <Text style={[styles.glassCtaLabel, { color: "#F87171" }]}>
              Retry Voice
            </Text>
          </Pressable>
        </GlassSurface>
      ) : (
        <GlassSurface
          borderRadius={18}
          glassStyle="regular"
          blurIntensity={85}
          style={styles.pillGlassWrapper}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Start real-time voice session"
            onPress={handleToggle}
            style={({ pressed }) => [
              styles.glassCtaButton,
              {
                opacity: pressed ? 0.75 : 1,
                transform: [{ scale: pressed ? 0.97 : 1 }],
              },
            ]}
          >
            <AppSymbol
              name="mic.fill"
              fallback="mic"
              size={14}
              color={theme.textPrimary}
            />
            <Text style={[styles.glassCtaLabel, { color: theme.textPrimary }]}>
              Start Voice
            </Text>
          </Pressable>
        </GlassSurface>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  toastSurface: {
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
  },
  toastInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  toastText: {
    fontSize: 13,
    fontWeight: "500",
    maxWidth: 240,
  },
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
    fontVariant: ["tabular-nums"],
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
  pillGlassWrapper: {
    borderRadius: 18,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 3,
  },
  glassCtaButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    height: 34,
    paddingHorizontal: 14,
    gap: 6,
  },
  glassCtaLabel: {
    fontSize: 13.5,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
});

export default VoicePill;
