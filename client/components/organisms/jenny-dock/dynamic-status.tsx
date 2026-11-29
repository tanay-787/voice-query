import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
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
const SWAP_DURATION_MS = 260;

interface StatusSnapshot {
  key: string;
  label: string;
  icon?: React.ReactNode;
}

interface DynamicStatusProps {
  /**
   * Key identifying the current state label (triggers smooth vertical cross-lift on change).
   */
  stateKey: string;
  label: string;
  icon?: React.ReactNode;
  textStyle?: StyleProp<TextStyle>;
}

/**
 * Smoothly cross-dissolves and lifts state labels in place (`+/-6px`, zero scale shimmer,
 * zero Reanimated exiting snapshot jumps) pinned strictly to the right edge of the Wing.
 */
export const DynamicStatus: React.FC<DynamicStatusProps> = ({
  stateKey,
  label,
  icon,
  textStyle,
}) => {
  const reducedMotion = useReducedMotion();

  const [pair, setPair] = useState<{
    curr: StatusSnapshot;
    prev: StatusSnapshot | null;
  }>({
    curr: { key: stateKey, label, icon },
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
    if (pair.curr.key === stateKey) {
      return;
    }

    if (clearPrevTimerRef.current) {
      clearTimeout(clearPrevTimerRef.current);
      clearPrevTimerRef.current = null;
    }

    if (reducedMotion) {
      swapSV.value = 1;
      setPair({
        curr: { key: stateKey, label, icon },
        prev: null,
      });
      return;
    }

    const previousSnapshot = pair.curr;
    swapSV.value = 0;
    setPair({
      curr: { key: stateKey, label, icon },
      prev: previousSnapshot,
    });

    swapSV.value = withTiming(1, {
      duration: SWAP_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });

    clearPrevTimerRef.current = setTimeout(() => {
      setPair((current) =>
        current.curr.key === stateKey ? { curr: current.curr, prev: null } : current
      );
    }, SWAP_DURATION_MS + 20);
  }, [stateKey, label, icon, reducedMotion, pair.curr, swapSV]);

  // When stateKey hasn't changed (e.g. Briefing Playing -> Paused), keep live icon fresh
  const activeSnapshot: StatusSnapshot =
    pair.curr.key === stateKey ? { key: stateKey, label, icon } : pair.curr;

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

  return (
    <View style={styles.root}>
      {/* Invisible sizer sets exact horizontal pill width without overlap */}
      <View style={styles.sizerGhost} pointerEvents="none" accessible={false}>
        {icon ? <View style={styles.glyphBox} /> : null}
        <Text style={textStyle} numberOfLines={1}>
          {label}
        </Text>
      </View>

      {/* Pinned right-aligned viewport so outgoing text never shifts left on width changes */}
      <View style={styles.viewport} pointerEvents="none">
        {pair.prev ? (
          <Animated.View style={[styles.rowLayer, prevStyle]}>
            {pair.prev.icon ? (
              <View style={styles.glyphBox}>{pair.prev.icon}</View>
            ) : null}
            <Text style={textStyle} numberOfLines={1}>
              {pair.prev.label}
            </Text>
          </Animated.View>
        ) : null}

        <Animated.View style={[styles.rowLayer, currStyle]}>
          {activeSnapshot.icon ? (
            <View style={styles.glyphBox}>{activeSnapshot.icon}</View>
          ) : null}
          <Text style={textStyle} numberOfLines={1}>
            {activeSnapshot.label}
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
    gap: 6,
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
    gap: 6,
  },
  glyphBox: {
    width: GLYPH_SLOT_WIDTH,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
