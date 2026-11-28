import type { StyleProp, ViewStyle } from "react-native";
import type { LocalBriefingRecord } from "@/db/document-repository";

export interface BriefingBarProps {
  isPlaying: boolean;
  isSummaryOpen?: boolean;
  onTogglePlay: () => void;
  onDismiss: () => void;
  onToggleSummary: () => void;
  style?: StyleProp<ViewStyle>;
}

export interface BriefingCardProps {
  briefing: LocalBriefingRecord;
  currentPage?: number;
  onNavigatePage: (page: number) => void;
  onClose: () => void;
  style?: StyleProp<ViewStyle>;
}
