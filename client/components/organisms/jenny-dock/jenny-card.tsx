import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  runOnJS,
  useReducedMotion,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { AppSymbol } from "@/components/primitives/app-symbol";
import { useTheme } from "@/context/theme-context";
import type { JennyBriefingData } from "./types";

const DISMISS_TRANSLATE_Y = 72;
const DISMISS_VELOCITY_Y = 650;

function triggerLightImpact() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }
}

function triggerSelectionHaptic() {
  if (process.env.EXPO_OS === "ios") {
    Haptics.selectionAsync().catch(() => {});
  }
}

export interface JennyCardContentProps {
  briefing: JennyBriefingData;
  currentPage?: number;
  dragYSV: SharedValue<number>;
  onNavigatePage?: (page: number) => void;
  onClose?: () => void;
}

/**
 * Scrollable Briefing Card content rendered inside JennyDock's Skia u_card SDF bounds.
 * Shares `dragYSV` with the Skia shader so swipe-down dismissal moves card and backdrop in lockstep.
 */
export const JennyCardContent: React.FC<JennyCardContentProps> = ({
  briefing,
  currentPage = 1,
  dragYSV,
  onNavigatePage,
  onClose,
}) => {
  const { theme, isDark } = useTheme();
  const reducedMotion = useReducedMotion();

  const iosLinkColor = isDark ? "#0A84FF" : "#007AFF";

  const handleClose = () => {
    triggerLightImpact();
    onClose?.();
  };

  const dismissGesture = Gesture.Pan()
    .activeOffsetY(8)
    .onUpdate((event) => {
      dragYSV.value =
        event.translationY < 0 ? event.translationY * 0.18 : event.translationY;
    })
    .onEnd((event) => {
      if (
        (event.translationY > DISMISS_TRANSLATE_Y ||
          event.velocityY > DISMISS_VELOCITY_Y) &&
        onClose
      ) {
        if (reducedMotion) {
          dragYSV.value = 0;
          runOnJS(onClose)();
        } else {
          dragYSV.value = withTiming(48, { duration: 120 }, (finished) => {
            if (finished) {
              runOnJS(onClose)();
            }
          });
        }
      } else {
        dragYSV.value = withSpring(0, {
          duration: 240,
          dampingRatio: 0.9,
          velocity: event.velocityY,
        });
      }
    });

  const handlePageTap = (page: number) => {
    triggerSelectionHaptic();
    onNavigatePage?.(page);
  };

  const hasTakeaways =
    Array.isArray(briefing.key_takeaways) && briefing.key_takeaways.length > 0;

  return (
    <View style={styles.container}>
      {/* Swipeable Grabber + Header Row (Briefing + Single Close) */}
      <GestureDetector gesture={dismissGesture}>
        <View style={styles.headerArea}>
          <View
            style={[styles.grabber, { backgroundColor: theme.textTertiary }]}
          />
          <View style={styles.headerRow}>
            <View style={styles.headerLeft}>
              <AppSymbol
                name="list.bullet.rectangle.portrait"
                fallback="file-text"
                size={13}
                color={theme.textSecondary}
              />
              <Text
                style={[styles.headerTitle, { color: theme.textSecondary }]}
                numberOfLines={1}
              >
                Briefing
              </Text>
            </View>

            {onClose ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close briefing"
                hitSlop={8}
                onPress={handleClose}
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
            ) : null}
          </View>
        </View>
      </GestureDetector>

      {/* Scrollable Summary & Interactive Page Chips */}
      <ScrollView
        style={styles.contentScroll}
        contentContainerStyle={styles.contentInner}
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
      >
        {briefing.overview ? (
          <Text style={[styles.overviewText, { color: theme.textPrimary }]}>
            {briefing.overview}
          </Text>
        ) : null}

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
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: "100%",
  },
  headerArea: {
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
  headerTitle: {
    fontSize: 11.5,
    fontWeight: "600",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  closeBtn: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  contentScroll: {
    maxHeight: 192,
  },
  contentInner: {
    paddingHorizontal: 14,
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
