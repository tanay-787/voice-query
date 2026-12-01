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
import { InlineCitationLink } from "@/components/primitives/inline-citation-link";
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
  const { theme } = useTheme();
  const reducedMotion = useReducedMotion();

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
                  <Text style={[styles.bullet, { color: theme.textTertiary }]}>
                    •
                  </Text>
                  <Text
                    style={[
                      styles.takeawayText,
                      { color: theme.textPrimary },
                    ]}
                  >
                    {item.point}
                    {targetPage !== undefined && targetPage > 0 ? (
                      <>
                        {"  "}
                        <InlineCitationLink
                          page={targetPage}
                          muted={isCurrent}
                          onPress={handlePageTap}
                          style={styles.inlinePageLink}
                        >
                          P{targetPage}↗
                        </InlineCitationLink>
                      </>
                    ) : null}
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
    gap: 7,
  },
  bullet: {
    fontSize: 13,
    lineHeight: 18,
  },
  inlinePageLink: {
    fontSize: 12,
    fontWeight: "500",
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
