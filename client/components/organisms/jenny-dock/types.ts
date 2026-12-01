import type { StyleProp, ViewStyle } from "react-native";

export type JennyDockMode =
  | "idle"
  | "analyzing"
  | "briefing_ready"
  | "briefing_playing"
  | "briefing_paused"
  | "briefing_finished"
  | "listening"
  | "reviewing"
  | "speaking";

export interface JennyTakeaway {
  point: string;
  page?: number;
}

export interface JennyBriefingData {
  title?: string;
  overview: string;
  key_takeaways: JennyTakeaway[];
}

export interface JennyDockProps {
  mode: JennyDockMode;
  /**
   * Briefing payload rendered when the Card morphs out of the upper Briefing FAB.
   */
  briefing?: JennyBriefingData;
  currentPage?: number;
  /**
   * Primary bottom-right Hinge FAB action (disabled while Briefing Card is active).
   */
  onPrimaryPress: () => void;
  /**
   * Upper Briefing FAB + Card controls
   */
  onOpenBriefing?: () => void;
  onToggleBriefingPlay?: () => void;
  onReplayBriefing?: () => void;
  onCloseBriefing?: () => void;
  onNavigatePage?: (page: number) => void;
  style?: StyleProp<ViewStyle>;
}
