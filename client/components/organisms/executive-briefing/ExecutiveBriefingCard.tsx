import React, { useEffect } from "react";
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
import type { BriefingCardProps } from "./types";

const DISMISS_TRANSLATE_Y = 72;
const DISMISS_VELOCITY_Y = 650;

function triggerSelectionHaptic() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.selectionAsync().catch(() => {});
  }
}

export const ExecutiveBriefingCard: React.FC<BriefingCardProps> = ({
  briefing,
  currentPage,
  onNavigatePage,
  onClose,
  style,
}) => {
  const { theme, isDark } = useTheme();
  const reducedMotion = useReducedMotion();
  const translateY = useSharedValue(0);

  useEffect(() => {
    translateY.value = 0;
  }, [briefing, translateY]);

  const iosLinkColor = isDark ? "#0A84FF" : "#007AFF";

  const dismissGesture = Gesture.Pan()
    .activeOffsetY(8)
    .onUpdate((event) => {
      translateY.value =
        event.translationY < 0 ? event.translationY * 0.2 : event.translationY;
    })
    .onEnd((event) => {
      if (
        event.translationY > DISMISS_TRANSLATE_Y ||
        event.velocityY > DISMISS_VELOCITY_Y
      ) {
        if (reducedMotion) {
          runOnJS(onClose)();
        } else {
          translateY.value = withTiming(260, { duration: 180 }, (finished) => {
            if (finished) {
              runOnJS(onClose)();
            }
          });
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

  const handlePageTap = (page: number) => {
    triggerSelectionHaptic();
    onNavigatePage(page);
  };

  const handleCloseTap = () => {
    triggerSelectionHaptic();
    onClose();
  };

  const hasTakeaways =
    Array.isArray(briefing.key_takeaways) && briefing.key_takeaways.length > 0;

  return (
    <Animated.View
      entering={reducedMotion ? undefined : SlideInDown.duration(240)}
      exiting={reducedMotion ? undefined : SlideOutDown.duration(180)}
      style={[styles.animatedContainer, animatedCardStyle, style]}
    >
      <GestureDetector gesture={dismissGesture}>
        <GlassSurface
          borderRadius={22}
          blurIntensity={85}
          style={styles.cardSurface}
        >
          {/* Header Bar */}
          <View style={styles.cardHeader}>
            <View style={styles.headerLeft}>
              <View
                style={[
                  styles.iconBadge,
                  {
                    backgroundColor: isDark
                      ? "rgba(255, 255, 255, 0.08)"
                      : "rgba(0, 0, 0, 0.05)",
                  },
                ]}
              >
                <AppSymbol
                  name="sparkles"
                  fallback="zap"
                  size={12}
                  color={iosLinkColor}
                />
              </View>
              <Text
                style={[styles.headerTitle, { color: theme.textSecondary }]}
                numberOfLines={1}
              >
                Executive Briefing
              </Text>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close executive briefing card"
              hitSlop={8}
              onPress={handleCloseTap}
              style={({ pressed }) => [
                styles.closeButton,
                {
                  backgroundColor: isDark
                    ? "rgba(255, 255, 255, 0.1)"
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

          {/* Scrollable Content */}
          <ScrollView
            style={styles.contentScroll}
            contentContainerStyle={styles.contentInner}
            showsVerticalScrollIndicator={false}
            nestedScrollEnabled
          >
            {/* Overview paragraph */}
            {briefing.overview ? (
              <Text style={[styles.overviewText, { color: theme.textPrimary }]}>
                {briefing.overview}
              </Text>
            ) : null}

            {/* Key Takeaways with Interactive Page Chips */}
            {hasTakeaways ? (
              <View style={styles.takeawaysContainer}>
                {briefing.key_takeaways.map((item, idx) => {
                  const targetPage = item.page;
                  const isCurrent =
                    targetPage !== undefined && targetPage === currentPage;

                  return (
                    <View key={`takeaway-${idx}`} style={styles.takeawayRow}>
                      {targetPage !== undefined && targetPage > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Navigate to Page ${targetPage}`}
                          onPress={() => handlePageTap(targetPage)}
                          style={({ pressed }) => [
                            styles.pageChip,
                            {
                              backgroundColor: isCurrent
                                ? iosLinkColor
                                : isDark
                                ? "rgba(10, 132, 255, 0.18)"
                                : "rgba(0, 122, 255, 0.12)",
                              opacity: pressed ? 0.75 : 1,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.pageChipText,
                              {
                                color: isCurrent ? "#FFFFFF" : iosLinkColor,
                              },
                            ]}
                          >
                            P. {targetPage}
                          </Text>
                        </Pressable>
                      ) : null}
                      <Text
                        style={[
                          styles.takeawayText,
                          { color: theme.textPrimary },
                        ]}
                      >
                        {item.point}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </ScrollView>
        </GlassSurface>
      </GestureDetector>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  animatedContainer: {
    width: "100%",
    maxWidth: 420,
    alignSelf: "center",
  },
  cardSurface: {
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 14,
    elevation: 6,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  iconBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: 12.5,
    fontWeight: "600",
    letterSpacing: -0.1,
    textTransform: "uppercase",
  },
  closeButton: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  contentScroll: {
    maxHeight: 220,
  },
  contentInner: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    gap: 10,
  },
  overviewText: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "400",
    letterSpacing: -0.1,
  },
  takeawaysContainer: {
    gap: 8,
    marginTop: 2,
  },
  takeawayRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  pageChip: {
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 6,
    marginTop: 1,
  },
  pageChipText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: -0.1,
    fontVariant: ["tabular-nums"],
  },
  takeawayText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "400",
    letterSpacing: -0.1,
  },
});
