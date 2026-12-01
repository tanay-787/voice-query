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
import { InlineCitationLink } from "@/components/primitives/inline-citation-link";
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
        <View
          style={[
            styles.surface,
            {
              backgroundColor: isDark
                ? "rgba(33, 33, 38, 0.985)"
                : "rgba(250, 250, 252, 0.985)",
              borderColor: isDark
                ? "rgba(255, 255, 255, 0.14)"
                : "rgba(0, 0, 0, 0.08)",
            },
          ]}
        >
          {/* Swipeable Grabber + Header Chrome (aligned with JennyCard) */}
          <GestureDetector gesture={dismissGesture}>
            <View style={styles.dragZone}>
              <View
                style={[styles.grabber, { backgroundColor: theme.textTertiary }]}
              />

              <View style={styles.headerRow}>
                <View style={styles.headerLeft}>
                  <AppSymbol
                    name="quote.bubble"
                    fallback="message-circle"
                    size={13}
                    color={theme.textSecondary}
                  />
                  <Text
                    style={[styles.headerTitle, { color: theme.textSecondary }]}
                    numberOfLines={1}
                  >
                    Answer
                  </Text>

                  {isDistantFromAnchor ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Return to primary anchor Page ${primaryAnchorPage}`}
                      hitSlop={{ top: 8, bottom: 8, left: 6, right: 8 }}
                      onPress={() => handleCitationTap(primaryAnchorPage)}
                      style={({ pressed }) => [
                        styles.pageChip,
                        styles.returnChip,
                        {
                          backgroundColor: iosLinkColor,
                          opacity: pressed ? 0.65 : 1,
                        },
                      ]}
                    >
                      <AppSymbol
                        name="arrow.uturn.backward"
                        fallback="corner-up-left"
                        size={10}
                        color="#FFFFFF"
                      />
                      <Text
                        style={[styles.pageChipText, { color: "#FFFFFF" }]}
                      >
                        P{primaryAnchorPage}
                      </Text>
                    </Pressable>
                  ) : null}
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
                              ? "rgba(255, 255, 255, 0.10)"
                              : "rgba(0, 0, 0, 0.05)"
                            : "transparent",
                          opacity: pressed ? 0.7 : 1,
                        },
                      ]}
                    >
                      <AppSymbol
                        name={autoScroll ? "location.fill" : "location.slash"}
                        fallback={autoScroll ? "navigation" : "navigation-2"}
                        size={11}
                        color={autoScroll ? theme.textPrimary : theme.textTertiary}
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
                      { opacity: pressed ? 0.55 : 1 },
                    ]}
                  >
                    <AppSymbol
                      name="xmark"
                      fallback="x"
                      size={13}
                      color={theme.textSecondary}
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
                  return (
                    <InlineCitationLink
                      key={idx}
                      page={seg.page}
                      onPress={handleCitationTap}
                      style={styles.inlineCitation}
                    >
                      {seg.content}↗
                    </InlineCitationLink>
                  );
                }
                return <Text key={idx}>{seg.content}</Text>;
              })}
            </Text>
          </ScrollView>
        </View>
      </Animated.View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  animatedShell: {
    width: "100%",
  },
  surface: {
    maxHeight: 192,
    borderRadius: 22,
    borderCurve: "continuous",
    borderWidth: 1,
    overflow: "hidden",
  },
  dragZone: {
    paddingTop: 8,
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  grabber: {
    width: 32,
    height: 3.5,
    borderRadius: 2,
    alignSelf: "center",
    opacity: 0.3,
    marginBottom: 6,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 24,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerTitle: {
    fontSize: 11.5,
    fontWeight: "600",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  modeChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 22,
    paddingHorizontal: 7,
    borderRadius: 11,
    borderCurve: "continuous",
  },
  modeChipText: {
    fontSize: 11,
    fontWeight: "600",
  },
  pageChip: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  returnChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  pageChipText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: -0.1,
    fontVariant: ["tabular-nums"],
  },
  closeBtn: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollView: {
    maxHeight: 132,
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  bodyText: {
    fontSize: 13.5,
    lineHeight: 19,
    letterSpacing: -0.1,
    fontWeight: "400",
  },
  inlineCitation: {
    fontWeight: "600",
  },
});

export default SpokenAnswerCard;
