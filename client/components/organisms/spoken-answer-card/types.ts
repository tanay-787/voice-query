import type { StyleProp, ViewStyle } from "react-native";

export interface SpokenAnswerCardProps {
  answerText: string;
  primaryAnchorPage?: number | null;
  currentPage: number;
  autoScroll?: boolean;
  onToggleAutoScroll?: () => void;
  onNavigatePage: (page: number) => void;
  onClose: () => void;
  style?: StyleProp<ViewStyle>;
}
