import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { GlassSurface } from "@/components/primitives/glass-surface";
import { useTheme } from "@/context/theme-context";

export const BriefingAnalyzingPill: React.FC = () => {
  const { theme } = useTheme();

  return (
    <GlassSurface
      borderRadius={18}
      glassStyle="regular"
      blurIntensity={85}
      style={styles.pillGlassWrapper}
    >
      <View style={styles.glassCtaButton}>
        <ActivityIndicator size="small" color={theme.textPrimary} />
        <Text style={[styles.glassCtaLabel, { color: theme.textPrimary }]}>
          Analyzing Document…
        </Text>
      </View>
    </GlassSurface>
  );
};

const styles = StyleSheet.create({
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
