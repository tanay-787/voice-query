import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

const GLYPH_SLOT_WIDTH = 18;
const GLYPH_GAP = 6;
const SWAP_DURATION_MS = 260;

export const STATUS_ICON_RESERVE_WIDTH = GLYPH_SLOT_WIDTH + GLYPH_GAP;

interface SwapSnapshot<T> {
  key: string;
  payload: T;
}

/**
 * Shared vertical cross-lift transition (`+/-6px`, zero scale shimmer, zero exiting snapshot jump)
 * keyed strictly by `itemKey` so visual updates inside the same key stay motionless.
 */
function useCrossLiftSwap<T>(itemKey: string, payload: T) {
  const reducedMotion = useReducedMotion();

  const [pair, setPair] = useState<{
    curr: SwapSnapshot<T>;
    prev: SwapSnapshot<T> | null;
  }>({
    curr: { key: itemKey, payload },
    prev: null,
  });

  const swapSV = useSharedValue<number>(1);
  const clearPrevTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearPrevTimerRef.current) {
        clearTimeout(clearPrevTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (pair.curr.key === itemKey) {
      return;
    }

    if (clearPrevTimerRef.current) {
      clearTimeout(clearPrevTimerRef.current);
      clearPrevTimerRef.current = null;
    }

    if (reducedMotion) {
      swapSV.value = 1;
      setPair({
        curr: { key: itemKey, payload },
        prev: null,
      });
      return;
    }

    const previousSnapshot = pair.curr;
    swapSV.value = 0;
    setPair({
      curr: { key: itemKey, payload },
      prev: previousSnapshot,
    });

    swapSV.value = withTiming(1, {
      duration: SWAP_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });

    clearPrevTimerRef.current = setTimeout(() => {
      setPair((current) =>
        current.curr.key === itemKey ? { curr: current.curr, prev: null } : current
      );
    }, SWAP_DURATION_MS + 20);
  }, [itemKey, payload, reducedMotion, pair.curr, swapSV]);

  // Keep payload fresh when itemKey has not changed (e.g. theme change or continuous pulse)
  const activePayload: T =
    pair.curr.key === itemKey ? payload : pair.curr.payload;

  const prevStyle = useAnimatedStyle(() => ({
    opacity: interpolate(swapSV.value, [0, 0.55], [1, 0], Extrapolation.CLAMP),
    transform: [
      {
        translateY: interpolate(
          swapSV.value,
          [0, 0.65],
          [0, -6],
          Extrapolation.CLAMP
        ),
      },
    ],
  }));

  const currStyle = useAnimatedStyle(() => ({
    opacity: interpolate(swapSV.value, [0.15, 1], [0, 1], Extrapolation.CLAMP),
    transform: [
      {
        translateY: interpolate(
          swapSV.value,
          [0, 1],
          [6, 0],
          Extrapolation.CLAMP
        ),
      },
    ],
  }));

  return {
    activePayload,
    prevPayload: pair.prev?.payload ?? null,
    prevStyle,
    currStyle,
  };
}

interface DynamicStatusIconProps {
  /**
   * Key governing when the icon swaps (keep mode-scoped so cosmetic word rotation leaves icon at rest).
   */
  iconKey: string;
  icon: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

/**
 * Leading status icon viewport positioned independently from label text swaps.
 */
export const DynamicStatusIcon: React.FC<DynamicStatusIconProps> = ({
  iconKey,
  icon,
  style,
}) => {
  const { activePayload, prevPayload, prevStyle, currStyle } = useCrossLiftSwap(
    iconKey,
    icon
  );

  return (
    <View style={[styles.iconRoot, style]} pointerEvents="none">
      {prevPayload ? (
        <Animated.View style={[styles.iconLayer, prevStyle]}>
          {prevPayload}
        </Animated.View>
      ) : null}
      <Animated.View style={[styles.iconLayer, currStyle]}>
        {activePayload}
      </Animated.View>
    </View>
  );
};

interface DynamicStatusProps {
  /**
   * Key identifying the current state label (triggers smooth vertical cross-lift on change).
   */
  stateKey: string;
  label: string;
  reserveLeadingWidth?: number;
  textStyle?: StyleProp<TextStyle>;
}

/**
 * Smoothly cross-dissolves and lifts state labels in place (`+/-6px`, zero scale shimmer)
 * pinned strictly to the right edge of the Wing while reserving space for a steady left icon.
 */
export const DynamicStatus: React.FC<DynamicStatusProps> = ({
  stateKey,
  label,
  reserveLeadingWidth = 0,
  textStyle,
}) => {
  const { activePayload, prevPayload, prevStyle, currStyle } = useCrossLiftSwap(
    stateKey,
    label
  );

  return (
    <View style={styles.root}>
      {/* Invisible sizer sets exact horizontal pill width without overlap */}
      <View style={styles.sizerGhost} pointerEvents="none" accessible={false}>
        {reserveLeadingWidth > 0 ? (
          <View style={{ width: reserveLeadingWidth }} />
        ) : null}
        <Text style={textStyle} numberOfLines={1}>
          {label}
        </Text>
      </View>

      {/* Pinned right-aligned viewport so outgoing text never shifts left on width changes */}
      <View style={styles.viewport} pointerEvents="none">
        {prevPayload ? (
          <Animated.View style={[styles.rowLayer, prevStyle]}>
            <Text style={textStyle} numberOfLines={1}>
              {prevPayload}
            </Text>
          </Animated.View>
        ) : null}

        <Animated.View style={[styles.rowLayer, currStyle]}>
          <Text style={textStyle} numberOfLines={1}>
            {activePayload}
          </Text>
        </Animated.View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    position: "relative",
    height: 30,
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  sizerGhost: {
    opacity: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  viewport: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 4,
    width: 240,
    overflow: "hidden",
    justifyContent: "center",
    alignItems: "flex-end",
  },
  rowLayer: {
    position: "absolute",
    right: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  iconRoot: {
    width: GLYPH_SLOT_WIDTH,
    height: 30,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  iconLayer: {
    position: "absolute",
    inset: 0,
    alignItems: "center",
    justifyContent: "center",
  },
});
