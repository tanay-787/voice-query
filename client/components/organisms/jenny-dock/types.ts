import type { StyleProp, ViewStyle } from "react-native";

export type JennyDockMode =
  | "idle"
  | "analyzing"
  | "briefing_playing"
  | "briefing_paused"
  | "briefing_finished"
  | "listening"
  | "understanding"
  | "reviewing"
  | "speaking";

export interface JennyDockProps {
  mode: JennyDockMode;
  /**
   * Whether a briefing is available to recall while in idle mode.
   */
  hasBriefing?: boolean;
  /**
   * Primary rightmost corner Hinge action:
   * - In idle / analyzing / briefing_* modes: starts or interrupts into live Voice.
   * - In live voice modes: stops the active Voice session.
   */
  onPrimaryPress: () => void;
  /**
   * Briefing Wing controls
   */
  onToggleBriefingPlay?: () => void;
  onReplayBriefing?: () => void;
  onCloseBriefing?: () => void;
  onRecallBriefing?: () => void;
  style?: StyleProp<ViewStyle>;
}
