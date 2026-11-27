import React, { useEffect, useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  SlideInDown,
  SlideOutDown,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { AppSymbol } from "@/components/primitives/app-symbol";
import { GlassSurface } from "@/components/primitives/glass-surface";
import { useTheme } from "@/context/theme-context";
import { parseAnswerCitations } from "./citation-parser";
import type { SpokenAnswerCardProps } from "./types";

export type { SpokenAnswerCardProps };

const DISMISS_TRANSLATE_Y = 72;
const DISMISS_VELOCITY_Y = 650;

function triggerSelectionHaptic() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.selectionAsync().catch(() => {});
  }
}

export const SpokenAnswerCard: React.FC<SpokenAnswerCardProps> = ({
  answerText,
  primaryAnchorPage,
  currentPage,
  autoScroll = true,
  onToggleAutoScroll,
  onNavigatePage,
  onClose,
  style,
}) => {
  const { theme, isDark } = useTheme();
  const reducedMotion = useReducedMotion();
  const translateY = useSharedValue(0);

  // Reset card position whenever a new answer arrives
  useEffect(() => {
    translateY.value = 0;
  }, [answerText, translateY]);

  const { segments } = useMemo(
    () => parseAnswerCitations(answerText),
    [answerText]
  );

  const isDistantFromAnchor =
    primaryAnchorPage !== null &&
    primaryAnchorPage !== undefined &&
    currentPage !== primaryAnchorPage;

  const iosLinkColor = isDark ? "#0A84FF" : "#007AFF";

  const dismissGesture = Gesture.Pan()
    .activeOffsetY(8)
    .onUpdate((event) => {
      // Allow slight upward rubber-banding, full downward drag
      translateY.value =
        event.translationY < 0
          ? event.translationY * 0.2
          : event.translationY;
    })
    .onEnd((event) => {
      if (
        event.translationY > DISMISS_TRANSLATE_Y ||
        event.velocityY > DISMISS_VELOCITY_Y
      ) {
        if (reducedMotion) {
          runOnJS(onClose)();
        } else {
          translateY.value = withTiming(
            260,
            { duration: 180 },
            (finished) => {
              if (finished) {
                runOnJS(onClose)();
              }
            }
          );
        }
      } else {
        translateY.value = withSpring(0, {
          duration: 320,
          dampingRatio: 0.85,
          velocity: event.velocityY,
        });
      }
    });

  const animatedCardStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  const handleCitationTap = (page: number) => {
    triggerSelectionHaptic();
    onNavigatePage(page);
  };

  const handleAutoScrollToggle = () => {
    triggerSelectionHaptic();
    onToggleAutoScroll?.();
  };

  const handleCloseTap = () => {
    triggerSelectionHaptic();
    onClose();
  };

  return (
    <Animated.View
      entering={reducedMotion ? undefined : SlideInDown.duration(240)}
      exiting={reducedMotion ? undefined : SlideOutDown.duration(180)}
      style={[styles.animatedShell, style]}
    >
      <Animated.View style={animatedCardStyle}>
        <GlassSurface
          borderRadius={22}
          glassStyle="regular"
          blurIntensity={85}
          style={styles.surface}
        >
          {/* Swipeable Grabber + Header Chrome */}
          <GestureDetector gesture={dismissGesture}>
            <View style={styles.dragZone}>
              <View
                style={[styles.grabber, { backgroundColor: theme.textTertiary }]}
              />

              <View style={styles.headerRow}>
                <View style={styles.headerLeft}>
                  {isDistantFromAnchor ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Return to primary anchor Page ${primaryAnchorPage}`}
                      hitSlop={{ top: 8, bottom: 8, left: 6, right: 8 }}
                      onPress={() => handleCitationTap(primaryAnchorPage)}
                      style={({ pressed }) => [
                        styles.returnAnchorBtn,
                        {
                          backgroundColor: theme.actionPrimary,
                          opacity: pressed ? 0.78 : 1,
                        },
                      ]}
                    >
                      <AppSymbol
                        name="arrow.uturn.backward"
                        fallback="corner-up-left"
                        size={11}
                        color={theme.actionPrimaryLabel}
                      />
                      <Text
                        style={[
                          styles.returnAnchorText,
                          { color: theme.actionPrimaryLabel },
                        ]}
                      >
                        Return to Page {primaryAnchorPage}
                      </Text>
                    </Pressable>
                  ) : primaryAnchorPage ? (
                    <View
                      style={[
                        styles.anchorBadge,
                        {
                          backgroundColor: isDark
                            ? "rgba(255, 255, 255, 0.12)"
                            : "rgba(0, 0, 0, 0.05)",
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.anchorText,
                          { color: theme.textPrimary },
                        ]}
                      >
                        On Page {primaryAnchorPage}
                      </Text>
                    </View>
                  ) : (
                    <Text
                      style={[styles.headerTitle, { color: theme.textPrimary }]}
                    >
                      Answer
                    </Text>
                  )}
                </View>

                <View style={styles.headerRight}>
                  {onToggleAutoScroll && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: autoScroll }}
                      accessibilityLabel={
                        autoScroll
                          ? "Auto navigation enabled. Tap to switch to manual"
                          : "Manual navigation enabled. Tap to switch to auto"
                      }
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      onPress={handleAutoScrollToggle}
                      style={({ pressed }) => [
                        styles.modeChip,
                        {
                          backgroundColor: autoScroll
                            ? isDark
                              ? "rgba(255, 255, 255, 0.12)"
                              : "rgba(0, 0, 0, 0.06)"
                            : "transparent",
                          opacity: pressed ? 0.7 : 1,
                        },
                      ]}
                    >
                      <AppSymbol
                        name={autoScroll ? "location.fill" : "location.slash"}
                        fallback={autoScroll ? "navigation" : "navigation-2"}
                        size={12}
                        color={autoScroll ? theme.success : theme.textTertiary}
                      />
                      <Text
                        style={[
                          styles.modeChipText,
                          {
                            color: autoScroll
                              ? theme.textPrimary
                              : theme.textTertiary,
                          },
                        ]}
                      >
                        {autoScroll ? "Auto" : "Manual"}
                      </Text>
                    </Pressable>
                  )}

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss answer card"
                    hitSlop={8}
                    onPress={handleCloseTap}
                    style={({ pressed }) => [
                      styles.closeBtn,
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
                      size={12}
                      color={theme.textPrimary}
                    />
                  </Pressable>
                </View>
              </View>
            </View>
          </GestureDetector>

          {/* Scrollable Spoken Answer Body with Tappable Inline Citations */}
          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
          >
            <Text
              selectable
              style={[styles.bodyText, { color: theme.textPrimary }]}
            >
              {segments.map((seg, idx) => {
                if (seg.type === "citation") {
                  const isCurrent = currentPage === seg.page;
                  return (
                    <Text
                      key={idx}
                      onPress={() => handleCitationTap(seg.page)}
                      accessibilityRole="link"
                      accessibilityLabel={`Navigate to Page ${seg.page}`}
                      style={[
                        styles.inlineCitation,
                        {
                          color: isCurrent ? theme.success : iosLinkColor,
                        },
                      ]}
                    >
                      {seg.content} ↗
                    </Text>
                  );
                }
                return <Text key={idx}>{seg.content}</Text>;
              })}
            </Text>
          </ScrollView>
        </GlassSurface>
      </Animated.View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  animatedShell: {
    width: "100%",
  },
  surface: {
    maxHeight: 228,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 6,
  },
  dragZone: {
    paddingTop: 8,
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  grabber: {
    width: 34,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    opacity: 0.35,
    marginBottom: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 30,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerTitle: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  modeChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 15,
    borderCurve: "continuous",
  },
  modeChipText: {
    fontSize: 12,
    fontWeight: "600",
  },
  returnAnchorBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    borderCurve: "continuous",
  },
  returnAnchorText: {
    fontSize: 12,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  anchorBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 12,
    borderCurve: "continuous",
  },
  anchorText: {
    fontSize: 12,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollView: {
    maxHeight: 154,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 14,
  },
  bodyText: {
    fontSize: 15,
    lineHeight: 22,
    letterSpacing: -0.15,
    fontWeight: "400",
  },
  inlineCitation: {
    fontWeight: "600",
  },
});

export default SpokenAnswerCard;
