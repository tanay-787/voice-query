import React, { useState } from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";
import { useTheme } from "@/context/theme-context";

export interface InlineCitationLinkProps {
  children: React.ReactNode;
  page: number;
  muted?: boolean;
  onPress: (page: number) => void;
  style?: StyleProp<TextStyle>;
}

/**
 * Inline `<Text>` page link that suppresses iOS's gray highlight rectangle and
 * mirrors `<Pressable>`'s opacity-dimming feedback via native color alpha.
 */
export const InlineCitationLink: React.FC<InlineCitationLinkProps> = ({
  children,
  page,
  muted = false,
  onPress,
  style,
}) => {
  const { theme } = useTheme();
  const [pressed, setPressed] = useState(false);

  const restColor = muted ? theme.textTertiary : theme.accent;
  const pressedColor = muted ? theme.textTertiaryPressed : theme.accentPressed;

  return (
    <Text
      suppressHighlighting
      onPress={() => onPress(page)}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      accessibilityRole="link"
      accessibilityLabel={`Navigate to Page ${page}`}
      style={[style, { color: pressed ? pressedColor : restColor }]}
    >
      {children}
    </Text>
  );
};

export default InlineCitationLink;
