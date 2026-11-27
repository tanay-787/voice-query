import type { StyleProp, ViewStyle } from "react-native";
import type { VoiceSessionStatus } from "@/services/voice-session";

export interface VoicePillProps {
  status: VoiceSessionStatus;
  lastTranscript?: string | null;
  isSpeaking?: boolean;
  onToggle: () => void;
  onInterrupt?: () => void;
  style?: StyleProp<ViewStyle>;
}
