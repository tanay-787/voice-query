import React, { useEffect, useMemo, useRef, useState } from "react";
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
  withDelay,
  withSpring,
  withTiming,
  type WithSpringConfig,
} from "react-native-reanimated";
import { AppSymbol } from "@/components/primitives/app-symbol";
import { useTheme } from "@/context/theme-context";
import {
  DynamicStatus,
  DynamicStatusIcon,
  STATUS_ICON_RESERVE_WIDTH,
} from "./dynamic-status";
import { JennyCardContent } from "./jenny-card";
import type { JennyDockMode, JennyDockProps } from "./types";

export type {
  JennyBriefingData,
  JennyDockMode,
  JennyDockProps,
  JennyTakeaway,
} from "./types";

const HINGE_SIZE = 44;
const PILL_HEIGHT = 44;
const PILL_GAP = 10;
const CANVAS_PAD_V = 12;
const CANVAS_PAD_H = 12;
const STAGE_HEIGHT = 256;
const MAX_CARD_HEIGHT = 248;
const DEFAULT_CARD_HEIGHT = 180;
const GOO_K = 14;

const MORPH_SPRING: WithSpringConfig = {
  damping: 26,
  stiffness: 260,
  mass: 0.75,
};

const TOP_FAB_SPRING: WithSpringConfig = {
  damping: 22,
  stiffness: 210,
  mass: 0.55,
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

// Unified Skia SDF Shader:
// 1. Bottom-right Hinge FAB <-> Leftward status Wing (voice/analyzing)
// 2. Bottom-right Hinge FAB -> Upper Briefing FAB (morph-fab upward liquid peel)
// 3. Upper Briefing FAB -> Bottom Briefing Card (morphs out of upper FAB, never Hinge)
const JENNY_MORPH_SHADER = Skia.RuntimeEffect.Make(`
uniform float4 u_hinge;
uniform float4 u_wing;
uniform float4 u_top_fab;
uniform float4 u_card;
uniform float  u_radius;
uniform float  u_k_wing;
uniform float  u_k_top;
uniform float  u_k_card;
uniform float  u_card_active;
uniform float3 u_color;
uniform float  u_alpha;
uniform float  u_hinge_alpha;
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
  float2 cH = float2(u_hinge.x + u_hinge.z * 0.5, u_hinge.y + u_hinge.w * 0.5);
  float2 hH = float2(u_hinge.z * 0.5, u_hinge.w * 0.5);
  float2 cW = float2(u_wing.x + u_wing.z * 0.5, u_wing.y + u_wing.w * 0.5);
  float2 hW = float2(u_wing.z * 0.5, u_wing.w * 0.5);
  float2 cT = float2(u_top_fab.x + u_top_fab.z * 0.5, u_top_fab.y + u_top_fab.w * 0.5);
  float2 hT = float2(u_top_fab.z * 0.5, u_top_fab.w * 0.5);
  float2 cC = float2(u_card.x + u_card.z * 0.5, u_card.y + u_card.w * 0.5);
  float2 hC = float2(u_card.z * 0.5, u_card.w * 0.5);

  float rH = min(u_radius, min(hH.x, hH.y));
  float rW = min(u_radius, min(hW.x, hW.y));
  float rT = min(u_radius, min(hT.x, hT.y));
  float rC = min(u_radius, min(hC.x, hC.y));

  float dHinge = sdRoundRect(fragcoord - cH, hH, rH);
  float dWing  = sdRoundRect(fragcoord - cW, hW, rW);
  float dTop   = sdRoundRect(fragcoord - cT, hT, rT);
  float dCard  = sdRoundRect(fragcoord - cC, hC, rC);

  float dHingeWing = smin(dHinge, dWing, max(u_k_wing, 0.0001));
  float dTopCard   = smin(dTop, dCard, max(u_k_card, 0.0001));

  // Before Card opens, TopFab peels out of Hinge. Once Card opens, Card pairs strictly
  // with TopFab while Hinge dims independently in place.
  float dMain = mix(
    smin(dHingeWing, dTopCard, max(u_k_top, 0.0001)),
    dTopCard,
    u_card_active
  );

  float bodyMask = 1.0 - smoothstep(-0.75, 0.75, dMain);
  float bodyFillA = bodyMask * u_alpha;
  float bodyRim = bodyMask * smoothstep(-1.6, -0.2, dMain);
  half3 bodyRgb = mix(u_color, u_border, bodyRim * u_border_alpha);

  float hingeMask = (1.0 - smoothstep(-0.75, 0.75, dHinge)) * u_card_active;
  float hingeFillA = hingeMask * u_hinge_alpha;
  float hingeRim = hingeMask * smoothstep(-1.6, -0.2, dHinge);
  half3 hingeRgb = mix(u_color, u_border, hingeRim * u_border_alpha);

  float outA = bodyFillA + hingeFillA * (1.0 - bodyFillA);
  half3 outRgb = bodyRgb * bodyFillA + hingeRgb * hingeFillA * (1.0 - bodyFillA);
  return half4(outRgb, outA);
}
`);

function triggerLightImpact() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }
}

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const n = parseInt(clean, 16);
  if (Number.isNaN(n)) return [0.98, 0.98, 0.99];
  return [(n >> 16) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
}

function parseRgba01(rgba: string): {
  rgb: [number, number, number];
  alpha: number;
} {
  const match = rgba.match(
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i
  );
  if (!match) return { rgb: [0, 0, 0], alpha: 0.08 };
  return {
    rgb: [
      Number(match[1]) / 255,
      Number(match[2]) / 255,
      Number(match[3]) / 255,
    ],
    alpha: match[4] !== undefined ? Number(match[4]) : 1,
  };
}

function isVoiceMode(mode: JennyDockMode): boolean {
  return (
    mode === "listening" ||
    mode === "reviewing" ||
    mode === "speaking"
  );
}

function isCardMode(mode: JennyDockMode): boolean {
  return (
    mode === "briefing_playing" ||
    mode === "briefing_paused" ||
    mode === "briefing_finished"
  );
}

function isTopFabVisible(mode: JennyDockMode): boolean {
  return mode === "briefing_ready" || isCardMode(mode);
}

const PROCESSING_WORDS = ["Thinking", "Finding", "Tracing", "Reviewing"] as const;
const PROCESSING_STEP_INTERVAL_MS = 1000;

function isWingVisible(mode: JennyDockMode): boolean {
  return mode === "analyzing" || isVoiceMode(mode);
}

function getStatusLabel(
  mode: JennyDockMode,
  processingWordIndex: number
): string | null {
  switch (mode) {
    case "analyzing":
      return "Analyzing";
    case "listening":
      return "Listening";
    case "reviewing":
      return PROCESSING_WORDS[processingWordIndex % PROCESSING_WORDS.length];
    case "speaking":
      return "Speaking";
    default:
      return null;
  }
}

export const JennyDock: React.FC<JennyDockProps> = ({
  mode,
  briefing,
  currentPage = 1,
  onPrimaryPress,
  onOpenBriefing,
  onToggleBriefingPlay,
  onReplayBriefing,
  onCloseBriefing,
  onNavigatePage,
  style,
}) => {
  const { theme } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const reducedMotion = useReducedMotion();

  const showWing = isWingVisible(mode);
  const showTopFab = isTopFabVisible(mode);
  const showCard = isCardMode(mode) && !!briefing;
  const voiceActive = isVoiceMode(mode);

  const [processingWordIndex, setProcessingWordIndex] = useState<number>(0);

  useEffect(() => {
    if (mode !== "reviewing") {
      return;
    }
    setProcessingWordIndex(0);
    const timer = setInterval(() => {
      setProcessingWordIndex((prev) => (prev + 1) % PROCESSING_WORDS.length);
    }, PROCESSING_STEP_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [mode]);

  // Preserve wing label briefly during retraction so text fades inside the shrinking blob
  const displayWingModeRef = useRef<JennyDockMode>(mode);
  if (showWing) {
    displayWingModeRef.current = mode;
  }
  const displayWingMode = showWing ? mode : displayWingModeRef.current;
  const statusLabel = getStatusLabel(displayWingMode, processingWordIndex);

  // Preserve card payload briefly during close so it melts smoothly back into the upper FAB
  const cachedBriefingRef = useRef(briefing);
  if (briefing) {
    cachedBriefingRef.current = briefing;
  }
  const activeBriefing = briefing ?? cachedBriefingRef.current;

  const dockWidth = Math.max(240, windowWidth - 32);
  const cardTargetW = Math.max(180, dockWidth - HINGE_SIZE - PILL_GAP);
  const canvasWidth = dockWidth + CANVAS_PAD_H * 2;
  const canvasHeight = STAGE_HEIGHT + CANVAS_PAD_V * 2;

  const wingProgressSV = useSharedValue<number>(showWing ? 1 : 0);
  const wingWidthSV = useSharedValue<number>(HINGE_SIZE);
  const topFabProgressSV = useSharedValue<number>(showTopFab ? 1 : 0);
  const cardProgressSV = useSharedValue<number>(showCard ? 1 : 0);
  const cardHeightSV = useSharedValue<number>(DEFAULT_CARD_HEIGHT);
  const cardDragYSV = useSharedValue<number>(0);
  const hingeScaleSV = useSharedValue<number>(1);
  const topFabScaleSV = useSharedValue<number>(1);

  useEffect(() => {
    if (reducedMotion) {
      wingProgressSV.value = showWing ? 1 : 0;
    } else {
      wingProgressSV.value = withSpring(showWing ? 1 : 0, MORPH_SPRING);
    }
  }, [showWing, wingProgressSV, reducedMotion]);

  useEffect(() => {
    if (reducedMotion) {
      topFabProgressSV.value = showTopFab ? 1 : 0;
      cardProgressSV.value = showCard ? 1 : 0;
      if (!showCard) cardDragYSV.value = 0;
      return;
    }

    const topAlreadyUp = topFabProgressSV.value >= 0.7;
    topFabProgressSV.value = withSpring(showTopFab ? 1 : 0, TOP_FAB_SPRING);

    if (showCard) {
      cardDragYSV.value = 0;
      // Enforce the 2-stage choreography: upper Briefing FAB peels out first,
      // then Card morphs directly out of that upper FAB.
      const cardDelay = topAlreadyUp ? 0 : 140;
      cardProgressSV.value = withDelay(
        cardDelay,
        withSpring(1, MORPH_SPRING)
      );
    } else {
      cardProgressSV.value = withSpring(0, MORPH_SPRING, (finished) => {
        if (finished) {
          cardDragYSV.value = 0;
        }
      });
    }
  }, [
    showTopFab,
    showCard,
    topFabProgressSV,
    cardProgressSV,
    cardDragYSV,
    reducedMotion,
  ]);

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

  const handleCardLayout = (e: LayoutChangeEvent) => {
    const measuredH = Math.min(
      MAX_CARD_HEIGHT,
      Math.max(108, Math.ceil(e.nativeEvent.layout.height))
    );
    if (reducedMotion || cardProgressSV.value < 0.05) {
      cardHeightSV.value = measuredH;
    } else {
      cardHeightSV.value = withTiming(measuredH, {
        duration: 200,
        easing: Easing.out(Easing.cubic),
      });
    }
  };

  const colorRGB = useMemo<[number, number, number]>(
    () => hexToRgb01(theme.surfaceFloating),
    [theme.surfaceFloating]
  );
  const { rgb: borderRGB, alpha: borderAlpha } = useMemo(
    () => parseRgba01(theme.borderFloating),
    [theme.borderFloating]
  );

  const uniforms = useDerivedValue<Uniforms>(() => {
    const wP = wingProgressSV.value;
    const tP = topFabProgressSV.value;
    const cP = cardProgressSV.value;

    const hingeBaseX = CANVAS_PAD_H + dockWidth - HINGE_SIZE;
    const bottomY = CANVAS_PAD_V + STAGE_HEIGHT - HINGE_SIZE;

    // 1. Hinge rect (scales subtly around center on tap)
    const hScale = hingeScaleSV.value;
    const hSize = HINGE_SIZE * hScale;
    const hOff = (HINGE_SIZE - hSize) * 0.5;
    const hingeX = hingeBaseX + hOff;
    const hingeY = bottomY + hOff;

    // 2. Wing rect (Right -> Left out of Hinge)
    const targetWingW = wingWidthSV.value;
    const curWingW = HINGE_SIZE + (targetWingW - HINGE_SIZE) * wP;
    const expandedWingX = hingeBaseX - PILL_GAP - targetWingW;
    const curWingX = hingeBaseX + (expandedWingX - hingeBaseX) * wP;

    // 3. Upper Briefing FAB rect (morph-fab upward peel out of Hinge)
    const tScale = topFabScaleSV.value;
    const tSize = HINGE_SIZE * tScale;
    const tOff = (HINGE_SIZE - tSize) * 0.5;
    const topFabExpandedY = bottomY - HINGE_SIZE - PILL_GAP;
    const curTopFabY = bottomY + (topFabExpandedY - bottomY) * tP + tOff;
    const curTopFabX = hingeBaseX + tOff;

    // 4. Card rect (morphs Left & Down strictly out of Upper Briefing FAB)
    const targetCardH = cardHeightSV.value;
    const expandedCardX = CANVAS_PAD_H;
    const expandedCardY = bottomY + HINGE_SIZE - targetCardH;
    const curCardX = hingeBaseX + (expandedCardX - hingeBaseX) * cP;
    const curCardY =
      curTopFabY + (expandedCardY - curTopFabY) * cP + cardDragYSV.value * cP;
    const curCardW = HINGE_SIZE + (cardTargetW - HINGE_SIZE) * cP;
    const curCardH = HINGE_SIZE + (targetCardH - HINGE_SIZE) * cP;

    const cardActive = cP > 0.02 ? 1 : 0;
    const hingeAlpha = 0.94 - 0.54 * cP; // smoothly dims from 0.94 -> 0.40 when disabled

    // Zero smin dilation when overlapping at rest (p == 0), strong liquid pull mid-flight,
    // and clean crisp separation (k = 6 -> +3.5px gap clearance) once settled at p == 1.
    const kWing =
      wP <= 0.01 ? 0.0001 : 6 + (GOO_K - 6) * Math.sin(Math.min(1, wP) * Math.PI);
    const kTop =
      cardActive > 0 || tP <= 0.01
        ? 0.0001
        : 6 + (GOO_K - 6) * Math.sin(Math.min(1, tP) * Math.PI);
    const kCard =
      cP <= 0.01 ? 0.0001 : 6 + (GOO_K - 6) * Math.sin(Math.min(1, cP) * Math.PI);

    return {
      u_hinge: [hingeX, hingeY, hSize, hSize],
      u_wing: [curWingX, bottomY, curWingW, PILL_HEIGHT],
      u_top_fab: [curTopFabX, curTopFabY, tSize, tSize],
      u_card: [curCardX, curCardY, curCardW, curCardH],
      u_radius: PILL_HEIGHT / 2,
      u_k_wing: kWing,
      u_k_top: kTop,
      u_k_card: kCard,
      u_card_active: cardActive,
      u_color: colorRGB,
      u_alpha: 0.94,
      u_hinge_alpha: hingeAlpha,
      u_border: borderRGB,
      u_border_alpha: borderAlpha,
    };
  }, [JENNY_MORPH_SHADER, dockWidth, cardTargetW, colorRGB, borderRGB, borderAlpha]);

  const wingClipStyle = useAnimatedStyle(() => {
    const p = wingProgressSV.value;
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

  const topFabSlotStyle = useAnimatedStyle(() => {
    const p = topFabProgressSV.value;
    const travelY = HINGE_SIZE + PILL_GAP;
    return {
      opacity: interpolate(p, [0.35, 0.92], [0, 1], Extrapolation.CLAMP),
      transform: [
        { translateY: (1 - p) * travelY },
        { scale: topFabScaleSV.value },
      ],
    };
  });

  const cardClipStyle = useAnimatedStyle(() => {
    const cP = cardProgressSV.value;
    const tP = topFabProgressSV.value;
    const topFabBottom = HINGE_SIZE + PILL_GAP;
    const targetH = cardHeightSV.value;

    const startLeft = dockWidth - HINGE_SIZE;
    const startTop = STAGE_HEIGHT - HINGE_SIZE - topFabBottom * tP;
    const endTop = STAGE_HEIGHT - targetH;

    return {
      left: interpolate(cP, [0, 1], [startLeft, 0]),
      top: interpolate(cP, [0, 1], [startTop, endTop]) + cardDragYSV.value * cP,
      width: HINGE_SIZE + (cardTargetW - HINGE_SIZE) * cP,
      height: HINGE_SIZE + (targetH - HINGE_SIZE) * cP,
      opacity: interpolate(cP, [0.32, 0.88], [0, 1], Extrapolation.CLAMP),
    };
  }, [dockWidth, cardTargetW]);

  const hingeContainerStyle = useAnimatedStyle(() => ({
    opacity: interpolate(
      cardProgressSV.value,
      [0, 1],
      [1, 0.42],
      Extrapolation.CLAMP
    ),
  }));

  const hingeIconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: hingeScaleSV.value }],
  }));

  const renderStatusGlyph = () => {
    if (displayWingMode === "analyzing") {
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

    switch (displayWingMode) {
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
      default:
        return null;
    }
  };

  const handleTopFabPress = () => {
    triggerLightImpact();
    if (mode === "briefing_ready") {
      onOpenBriefing?.();
    } else if (mode === "briefing_finished") {
      onReplayBriefing?.();
    } else {
      onToggleBriefingPlay?.();
    }
  };

  const renderTopFabIcon = () => {
    if (mode === "briefing_playing") {
      return (
        <AppSymbol
          name="pause.fill"
          fallback="pause"
          size={15}
          color={theme.textPrimary}
        />
      );
    }
    if (mode === "briefing_paused") {
      return (
        <AppSymbol
          name="play.fill"
          fallback="play"
          size={15}
          color={theme.textPrimary}
        />
      );
    }
    if (mode === "briefing_finished") {
      return (
        <AppSymbol
          name="arrow.counterclockwise"
          fallback="rotate-ccw"
          size={15}
          color={theme.textPrimary}
        />
      );
    }
    // briefing_ready: Compact summary card icon with subtle ready indicator dot
    return (
      <View style={styles.readyIconWrap}>
        <AppSymbol
          name="list.bullet.rectangle.portrait"
          fallback="file-text"
          size={16}
          color={theme.textPrimary}
        />
        <View
          style={[
            styles.readyDot,
            { backgroundColor: theme.accent },
          ]}
        />
      </View>
    );
  };

  return (
    <View
      style={[
        styles.root,
        { width: dockWidth, height: STAGE_HEIGHT },
        style,
      ]}
      pointerEvents="box-none"
    >
      {JENNY_MORPH_SHADER ? (
        <Canvas
          pointerEvents="none"
          style={[
            styles.canvas,
            {
              width: canvasWidth,
              height: canvasHeight,
              right: -CANVAS_PAD_H,
              bottom: -CANVAS_PAD_V,
            },
          ]}
        >
          <Fill>
            <Shader source={JENNY_MORPH_SHADER} uniforms={uniforms} />
          </Fill>
        </Canvas>
      ) : null}

      {/* Stage 3: Briefing Card content clipped inside Skia u_card SDF bounds */}
      {activeBriefing ? (
        <Animated.View
          pointerEvents={showCard ? "auto" : "none"}
          style={[styles.cardClipBox, cardClipStyle]}
        >
          <View
            onLayout={handleCardLayout}
            style={[styles.cardMeasureWrap, { width: cardTargetW }]}
          >
            <JennyCardContent
              briefing={activeBriefing}
              currentPage={currentPage}
              dragYSV={cardDragYSV}
              onNavigatePage={onNavigatePage}
              onClose={onCloseBriefing}
            />
          </View>
        </Animated.View>
      ) : null}

      {/* Horizontal Wing (Analyzing / Live Voice states) */}
      <Animated.View
        pointerEvents={showWing ? "auto" : "none"}
        style={[styles.wingClipSlot, wingClipStyle]}
      >
        {statusLabel ? (
          <DynamicStatusIcon
            iconKey={displayWingMode}
            icon={renderStatusGlyph()}
            style={styles.wingIconSlot}
          />
        ) : null}
        <View onLayout={handleWingLayout} style={styles.wingMeasureWrap}>
          {statusLabel ? (
            <DynamicStatus
              stateKey={statusLabel}
              label={statusLabel}
              reserveLeadingWidth={STATUS_ICON_RESERVE_WIDTH}
              textStyle={[
                styles.statusText,
                {
                  color:
                    displayWingMode === "analyzing"
                      ? theme.textSecondary
                      : theme.textPrimary,
                },
              ]}
            />
          ) : null}
        </View>
      </Animated.View>

      {/* Stage 2: Upper Briefing FAB (morphs upward out of Hinge via morph-fab physics) */}
      <Animated.View
        pointerEvents={showTopFab ? "auto" : "none"}
        style={[styles.topFabSlot, topFabSlotStyle]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            mode === "briefing_ready"
              ? "Start executive briefing"
              : mode === "briefing_playing"
              ? "Pause briefing"
              : mode === "briefing_finished"
              ? "Replay briefing"
              : "Resume briefing"
          }
          hitSlop={6}
          onPress={handleTopFabPress}
          onPressIn={() => {
            if (!reducedMotion) {
              topFabScaleSV.value = withSpring(0.92, PRESS_IN_SPRING);
            }
          }}
          onPressOut={() => {
            if (!reducedMotion) {
              topFabScaleSV.value = withSpring(1, PRESS_OUT_SPRING);
            }
          }}
          style={styles.fabTouchTarget}
        >
          {renderTopFabIcon()}
        </Pressable>
      </Animated.View>

      {/* Stage 1: Fixed Bottom-Right Jenny Hinge FAB (disabled while Briefing Card is active) */}
      <Animated.View
        pointerEvents={showCard ? "none" : "auto"}
        style={[styles.hingeSlot, hingeContainerStyle]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            voiceActive ? "Stop Jenny voice session" : "Ask Jenny"
          }
          disabled={showCard}
          hitSlop={6}
          onPress={() => {
            triggerLightImpact();
            onPrimaryPress();
          }}
          onPressIn={() => {
            if (!reducedMotion) {
              hingeScaleSV.value = withSpring(0.92, PRESS_IN_SPRING);
            }
          }}
          onPressOut={() => {
            if (!reducedMotion) {
              hingeScaleSV.value = withSpring(1, PRESS_OUT_SPRING);
            }
          }}
          style={styles.fabTouchTarget}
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
      </Animated.View>
    </View>
  );
};

export default JennyDock;

const styles = StyleSheet.create({
  root: {
    position: "relative",
    alignSelf: "flex-end",
  },
  canvas: {
    position: "absolute",
  },
  cardClipBox: {
    position: "absolute",
    borderRadius: PILL_HEIGHT / 2,
    overflow: "hidden",
  },
  cardMeasureWrap: {
    position: "absolute",
    right: 0,
    top: 0,
  },
  wingClipSlot: {
    position: "absolute",
    bottom: 0,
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
  wingIconSlot: {
    position: "absolute",
    left: 14,
  },
  topFabSlot: {
    position: "absolute",
    right: 0,
    bottom: HINGE_SIZE + PILL_GAP,
    width: HINGE_SIZE,
    height: HINGE_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  hingeSlot: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: HINGE_SIZE,
    height: HINGE_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  fabTouchTarget: {
    width: HINGE_SIZE,
    height: HINGE_SIZE,
    borderRadius: HINGE_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  readyIconWrap: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  readyDot: {
    position: "absolute",
    top: 1,
    right: 1,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusText: {
    fontSize: 13.5,
    fontWeight: "600",
    letterSpacing: -0.2,
    fontVariant: ["tabular-nums"],
  },
});
