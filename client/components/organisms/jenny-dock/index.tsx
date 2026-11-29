import React, { useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import * as Haptics from "expo-haptics";
import {
  Canvas,
  Fill,
  Shader,
  Skia,
  type Uniforms,
} from "@shopify/react-native-skia";
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type WithSpringConfig,
} from "react-native-reanimated";
import { AppSymbol } from "@/components/primitives/app-symbol";
import { useTheme } from "@/context/theme-context";
import { DynamicStatus } from "./dynamic-status";
import type { JennyDockMode, JennyDockProps } from "./types";

export type { JennyDockMode, JennyDockProps } from "./types";

const HINGE_SIZE = 44;
const PILL_HEIGHT = 44;
const PILL_GAP = 10;
const CANVAS_PAD_V = 12;
const CANVAS_PAD_H = 12;
// Calibrated so a 10px resting gap has clean midpoint separation (d = +1.5px)
// while mid-transition bridges cleanly via polynomial smin.
const GOO_K = 14;

// Critically damped spring: fluid GPU glide with zero horizontal wobble
const MORPH_SPRING: WithSpringConfig = {
  damping: 26,
  stiffness: 260,
  mass: 0.75,
};

const PRESS_IN_SPRING: WithSpringConfig = {
  damping: 18,
  stiffness: 240,
  mass: 0.5,
};

const PRESS_OUT_SPRING: WithSpringConfig = {
  damping: 20,
  stiffness: 280,
  mass: 0.5,
};

const GOOEY_DOCK_SHADER = Skia.RuntimeEffect.Make(`
uniform float4 u_wing;
uniform float4 u_hinge;
uniform float  u_radius;
uniform float  u_k;
uniform float3 u_color;
uniform float  u_alpha;
uniform float3 u_border;
uniform float  u_border_alpha;

float sdRoundRect(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

half4 main(float2 fragcoord) {
  float2 cA = float2(u_wing.x + u_wing.z * 0.5, u_wing.y + u_wing.w * 0.5);
  float2 hA = float2(u_wing.z * 0.5, u_wing.w * 0.5);
  float2 cB = float2(u_hinge.x + u_hinge.z * 0.5, u_hinge.y + u_hinge.w * 0.5);
  float2 hB = float2(u_hinge.z * 0.5, u_hinge.w * 0.5);

  float rA = min(u_radius, min(hA.x, hA.y));
  float rB = min(u_radius, min(hB.x, hB.y));

  float dA = sdRoundRect(fragcoord - cA, hA, rA);
  float dB = sdRoundRect(fragcoord - cB, hB, rB);
  float d = smin(dA, dB, max(u_k, 0.0001));

  // Anti-aliased pill fill + subtle hairline rim
  float shapeMask = 1.0 - smoothstep(-0.75, 0.75, d);
  float fillA = shapeMask * u_alpha;
  float rimMask = shapeMask * smoothstep(-1.6, -0.2, d);
  half3 bodyRgb = mix(u_color, u_border, rimMask * u_border_alpha);

  return half4(bodyRgb * fillA, fillA);
}
`);

function triggerLightImpact() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }
}

function isVoiceMode(mode: JennyDockMode): boolean {
  return (
    mode === "listening" ||
    mode === "understanding" ||
    mode === "reviewing" ||
    mode === "speaking"
  );
}

function isBriefingMode(mode: JennyDockMode): boolean {
  return (
    mode === "briefing_playing" ||
    mode === "briefing_paused" ||
    mode === "briefing_finished"
  );
}

function getStatusLabel(mode: JennyDockMode): string | null {
  switch (mode) {
    case "analyzing":
      return "Analyzing";
    case "briefing_playing":
    case "briefing_paused":
    case "briefing_finished":
      return "Briefing";
    case "listening":
      return "Listening";
    case "understanding":
      return "Understanding";
    case "reviewing":
      return "Reviewing";
    case "speaking":
      return "Speaking";
    case "idle":
    default:
      return null;
  }
}

export const JennyDock: React.FC<JennyDockProps> = ({
  mode,
  hasBriefing = true,
  onPrimaryPress,
  onToggleBriefingPlay,
  onReplayBriefing,
  onCloseBriefing,
  onRecallBriefing,
  style,
}) => {
  const { theme, isDark } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const reducedMotion = useReducedMotion();

  const showWing =
    mode !== "idle" || (mode === "idle" && hasBriefing && !!onRecallBriefing);

  // Preserve previous active mode during collapse so Wing controls fade smoothly
  // inside the retracting Skia SDF blob instead of popping off on frame 0.
  const displayModeRef = useRef<JennyDockMode>(mode);
  if (showWing) {
    displayModeRef.current = mode;
  }
  const displayMode = showWing ? mode : displayModeRef.current;

  const voiceActive = isVoiceMode(mode);
  const briefingActive = isBriefingMode(displayMode);
  const statusLabel = getStatusLabel(displayMode);

  const dockWidth = Math.max(240, windowWidth - 32);
  const canvasWidth = dockWidth + CANVAS_PAD_H * 2;
  const canvasHeight = PILL_HEIGHT + CANVAS_PAD_V * 2;

  const progressSV = useSharedValue<number>(showWing ? 1 : 0);
  const wingWidthSV = useSharedValue<number>(HINGE_SIZE);
  const hingeScaleSV = useSharedValue<number>(1);

  useEffect(() => {
    if (reducedMotion) {
      progressSV.value = showWing ? 1 : 0;
    } else {
      progressSV.value = withSpring(showWing ? 1 : 0, MORPH_SPRING);
    }
  }, [showWing, progressSV, reducedMotion]);

  const handleWingLayout = (e: LayoutChangeEvent) => {
    if (!showWing) return;
    const measuredW = Math.max(HINGE_SIZE, Math.ceil(e.nativeEvent.layout.width));
    if (reducedMotion) {
      wingWidthSV.value = measuredW;
    } else if (wingWidthSV.value === HINGE_SIZE) {
      wingWidthSV.value = withTiming(measuredW, {
        duration: 180,
        easing: Easing.out(Easing.cubic),
      });
    } else {
      wingWidthSV.value = withTiming(measuredW, {
        duration: 260,
        easing: Easing.out(Easing.cubic),
      });
    }
  };

  const colorRGB = useMemo<[number, number, number]>(
    () => (isDark ? [0.13, 0.13, 0.15] : [0.98, 0.98, 0.99]),
    [isDark]
  );
  const borderRGB = useMemo<[number, number, number]>(
    () => (isDark ? [1.0, 1.0, 1.0] : [0.0, 0.0, 0.0]),
    [isDark]
  );
  const borderAlpha = isDark ? 0.14 : 0.08;

  const uniforms = useDerivedValue<Uniforms>(() => {
    const p = progressSV.value;
    const hScale = hingeScaleSV.value;
    const scaledHingeSize = HINGE_SIZE * hScale;
    const hingeCenterOffset = (HINGE_SIZE - scaledHingeSize) * 0.5;
    const hingeBaseX = CANVAS_PAD_H + dockWidth - HINGE_SIZE;
    const targetWingW = wingWidthSV.value;

    const currentWingW = HINGE_SIZE + (targetWingW - HINGE_SIZE) * p;
    const expandedWingX = hingeBaseX - PILL_GAP - targetWingW;
    const currentWingX = hingeBaseX + (expandedWingX - hingeBaseX) * p;

    return {
      u_wing: [currentWingX, CANVAS_PAD_V, currentWingW, PILL_HEIGHT],
      u_hinge: [
        hingeBaseX + hingeCenterOffset,
        CANVAS_PAD_V + hingeCenterOffset,
        scaledHingeSize,
        scaledHingeSize,
      ],
      u_radius: PILL_HEIGHT / 2,
      u_k: GOO_K,
      u_color: colorRGB,
      u_alpha: 0.94,
      u_border: borderRGB,
      u_border_alpha: borderAlpha,
    };
  }, [dockWidth, colorRGB, borderRGB, borderAlpha]);

  // Keep interactive Wing content strictly clipped inside the animating Skia SDF bounds
  const wingClipStyle = useAnimatedStyle(() => {
    const p = progressSV.value;
    const currentW = HINGE_SIZE + (wingWidthSV.value - HINGE_SIZE) * p;
    return {
      width: currentW,
      opacity: interpolate(p, [0.35, 0.9], [0, 1], Extrapolation.CLAMP),
      transform: [
        {
          translateX: interpolate(p, [0.2, 1], [12, 0], Extrapolation.CLAMP),
        },
      ],
    };
  });

  const hingeIconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: hingeScaleSV.value }],
  }));

  const circleBg = isDark
    ? "rgba(255, 255, 255, 0.12)"
    : "rgba(0, 0, 0, 0.06)";

  const handleHingePress = () => {
    triggerLightImpact();
    onPrimaryPress();
  };

  const handleHingePressIn = () => {
    if (!reducedMotion) {
      hingeScaleSV.value = withSpring(0.92, PRESS_IN_SPRING);
    }
  };

  const handleHingePressOut = () => {
    if (!reducedMotion) {
      hingeScaleSV.value = withSpring(1, PRESS_OUT_SPRING);
    }
  };

  const renderStatusGlyph = () => {
    if (displayMode === "analyzing") {
      return <ActivityIndicator size="small" color={theme.textSecondary} />;
    }

    const pulseSpec = reducedMotion
      ? undefined
      : { effect: { type: "pulse" as const }, repeating: true };

    const variableSpec = reducedMotion
      ? undefined
      : {
          repeating: true,
          variableAnimationSpec: {
            iterative: true,
            dimInactiveLayers: true,
          },
        };

    switch (displayMode) {
      case "listening":
        return (
          <AppSymbol
            name="waveform.and.mic"
            fallback="mic"
            size={15}
            color={theme.textPrimary}
            animationSpec={variableSpec}
          />
        );
      case "understanding":
        return (
          <AppSymbol
            name="ellipsis"
            fallback="more-horizontal"
            size={15}
            color={theme.textPrimary}
            animationSpec={variableSpec}
          />
        );
      case "reviewing":
        return (
          <AppSymbol
            name="doc.text.magnifyingglass"
            fallback="search"
            size={14}
            color={theme.textPrimary}
            animationSpec={pulseSpec}
          />
        );
      case "speaking":
        return (
          <AppSymbol
            name="waveform"
            fallback="volume-2"
            size={15}
            color={theme.textPrimary}
            animationSpec={
              reducedMotion
                ? undefined
                : {
                    repeating: true,
                    variableAnimationSpec: {
                      reversing: true,
                      iterative: true,
                      dimInactiveLayers: true,
                    },
                  }
            }
          />
        );
      case "briefing_playing":
        return (
          <AppSymbol
            name="sparkles"
            fallback="zap"
            size={14}
            color={theme.textPrimary}
            animationSpec={pulseSpec}
          />
        );
      case "briefing_paused":
      case "briefing_finished":
        return (
          <AppSymbol
            name="sparkles"
            fallback="zap"
            size={14}
            color={theme.textPrimary}
          />
        );
      default:
        return null;
    }
  };

  const renderWingContent = () => {
    if (displayMode === "idle" && hasBriefing && onRecallBriefing) {
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open briefing"
          hitSlop={6}
          onPress={() => {
            triggerLightImpact();
            onRecallBriefing();
          }}
          style={({ pressed }) => [
            styles.recallChip,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <AppSymbol
            name="sparkles"
            fallback="zap"
            size={15}
            color={theme.textPrimary}
          />
        </Pressable>
      );
    }

    if (!statusLabel) return null;

    return (
      <View style={styles.wingInner}>
        {briefingActive && onCloseBriefing ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close briefing"
            hitSlop={6}
            onPress={() => {
              triggerLightImpact();
              onCloseBriefing();
            }}
            style={({ pressed }) => [
              styles.wingCircleBtn,
              { backgroundColor: circleBg, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <AppSymbol
              name="xmark"
              fallback="x"
              size={11}
              color={theme.textSecondary}
            />
          </Pressable>
        ) : null}

        {(displayMode === "briefing_playing" ||
          displayMode === "briefing_paused") &&
        onToggleBriefingPlay ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              displayMode === "briefing_playing"
                ? "Pause briefing"
                : "Play briefing"
            }
            hitSlop={6}
            onPress={() => {
              triggerLightImpact();
              onToggleBriefingPlay();
            }}
            style={({ pressed }) => [
              styles.wingCircleBtn,
              { backgroundColor: circleBg, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <AppSymbol
              name={
                displayMode === "briefing_playing" ? "pause.fill" : "play.fill"
              }
              fallback={displayMode === "briefing_playing" ? "pause" : "play"}
              size={11}
              color={theme.textPrimary}
            />
          </Pressable>
        ) : displayMode === "briefing_finished" && onReplayBriefing ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Replay briefing"
            hitSlop={6}
            onPress={() => {
              triggerLightImpact();
              onReplayBriefing();
            }}
            style={({ pressed }) => [
              styles.wingCircleBtn,
              { backgroundColor: circleBg, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <AppSymbol
              name="arrow.counterclockwise"
              fallback="rotate-ccw"
              size={11}
              color={theme.textPrimary}
            />
          </Pressable>
        ) : null}

        <DynamicStatus
          stateKey={statusLabel}
          label={statusLabel}
          icon={renderStatusGlyph()}
          textStyle={[
            styles.statusText,
            {
              color:
                displayMode === "analyzing"
                  ? theme.textSecondary
                  : theme.textPrimary,
            },
          ]}
        />
      </View>
    );
  };

  return (
    <View
      style={[
        styles.root,
        { width: dockWidth, height: PILL_HEIGHT },
        style,
      ]}
      pointerEvents="box-none"
    >
      {GOOEY_DOCK_SHADER ? (
        <Canvas
          pointerEvents="none"
          style={[
            styles.canvas,
            {
              width: canvasWidth,
              height: canvasHeight,
              right: -CANVAS_PAD_H,
              top: -CANVAS_PAD_V,
            },
          ]}
        >
          <Fill>
            <Shader source={GOOEY_DOCK_SHADER} uniforms={uniforms} />
          </Fill>
        </Canvas>
      ) : null}

      {/* Clipped Wing container locked strictly inside animating Skia SDF pill */}
      <Animated.View
        pointerEvents={showWing ? "auto" : "none"}
        style={[styles.wingClipSlot, wingClipStyle]}
      >
        <View onLayout={handleWingLayout} style={styles.wingMeasureWrap}>
          {renderWingContent()}
        </View>
      </Animated.View>

      {/* Pinned Corner Hinge (never translates laterally) */}
      <View style={styles.hingeSlot}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            voiceActive
              ? "Stop Jenny voice session"
              : briefingActive
              ? "Interrupt briefing and talk to Jenny"
              : "Ask Jenny"
          }
          hitSlop={6}
          onPress={handleHingePress}
          onPressIn={handleHingePressIn}
          onPressOut={handleHingePressOut}
          style={styles.hingeButton}
        >
          <Animated.View style={hingeIconStyle}>
            <AppSymbol
              name={voiceActive ? "stop.fill" : "mic.fill"}
              fallback={voiceActive ? "square" : "mic"}
              size={voiceActive ? 13 : 16}
              color={theme.textPrimary}
            />
          </Animated.View>
        </Pressable>
      </View>
    </View>
  );
};

export default JennyDock;

const styles = StyleSheet.create({
  root: {
    position: "relative",
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  canvas: {
    position: "absolute",
  },
  wingClipSlot: {
    position: "absolute",
    right: HINGE_SIZE + PILL_GAP,
    height: PILL_HEIGHT,
    borderRadius: PILL_HEIGHT / 2,
    overflow: "hidden",
    justifyContent: "center",
    alignItems: "flex-end",
  },
  wingMeasureWrap: {
    position: "absolute",
    right: 0,
    height: PILL_HEIGHT,
    paddingHorizontal: 10,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
  },
  hingeSlot: {
    width: HINGE_SIZE,
    height: HINGE_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  hingeButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  wingInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  recallChip: {
    width: 24,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  wingCircleBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  statusText: {
    fontSize: 13.5,
    fontWeight: "600",
    letterSpacing: -0.2,
    fontVariant: ["tabular-nums"],
  },
});
