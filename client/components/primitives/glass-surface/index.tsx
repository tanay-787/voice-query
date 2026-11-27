import React, { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { BlurView } from "expo-blur";
import {
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
  type GlassStyle,
} from "expo-glass-effect";
import { useTheme } from "@/context/theme-context";

export interface GlassSurfaceProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  borderRadius?: number;
  isInteractive?: boolean;
  tintColor?: string;
  glassStyle?: GlassStyle;
  blurIntensity?: number;
  colorScheme?: "auto" | "light" | "dark";
}

const supportsLiquidGlass =
  process.env.EXPO_OS === "ios" &&
  isLiquidGlassAvailable() &&
  isGlassEffectAPIAvailable();

/**
 * Adaptive native backdrop surface:
 * 1. Solid high-contrast surface when Reduce Transparency is enabled.
 * 2. Native Liquid Glass (`GlassView`) on iOS 26+.
 * 3. `BlurView` (`systemChromeMaterial` or `dark`) fallback on older iOS / Android.
 */
export const GlassSurface: React.FC<GlassSurfaceProps> = ({
  children,
  style,
  borderRadius = 24,
  isInteractive = false,
  tintColor,
  glassStyle = "regular",
  blurIntensity = 88,
  colorScheme = "auto",
}) => {
  const { theme, isDark } = useTheme();
  const [reduceTransparency, setReduceTransparency] = useState(false);

  const resolvedScheme =
    colorScheme === "auto" || !colorScheme
      ? isDark
        ? "dark"
        : "light"
      : colorScheme;

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((enabled) => {
        if (mounted) setReduceTransparency(enabled);
      })
      .catch(() => {});

    const sub = AccessibilityInfo.addEventListener(
      "reduceTransparencyChanged",
      setReduceTransparency
    );
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  if (reduceTransparency) {
    return (
      <View
        style={[
          styles.solidFallback,
          {
            borderRadius,
            backgroundColor:
              resolvedScheme === "dark" ? "#18181B" : theme.surface,
            borderColor: theme.border,
          },
          style,
        ]}
      >
        {children}
      </View>
    );
  }

  if (supportsLiquidGlass) {
    return (
      <GlassView
        glassEffectStyle={glassStyle}
        isInteractive={isInteractive}
        tintColor={tintColor}
        colorScheme={resolvedScheme}
        style={[
          styles.glassBase,
          {
            borderRadius,
          },
          style,
        ]}
      >
        {children}
      </GlassView>
    );
  }

  return (
    <BlurView
      tint={resolvedScheme === "dark" ? "dark" : "systemChromeMaterial"}
      intensity={blurIntensity}
      style={[
        styles.blurFallback,
        {
          borderRadius,
          borderColor: theme.border,
          backgroundColor: tintColor,
        },
        style,
      ]}
    >
      {children}
    </BlurView>
  );
};

const styles = StyleSheet.create({
  glassBase: {
    borderCurve: "continuous",
  },
  blurFallback: {
    overflow: "hidden",
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  solidFallback: {
    overflow: "hidden",
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
});

export default GlassSurface;
