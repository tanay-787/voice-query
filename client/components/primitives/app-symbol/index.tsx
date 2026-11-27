import React from "react";
import { Feather } from "@expo/vector-icons";
import {
  SymbolView,
  type AnimationSpec,
  type SymbolType,
  type SymbolViewProps,
  type SymbolWeight,
} from "expo-symbols";

type SFSymbolName = Extract<SymbolViewProps["name"], string>;

export interface AppSymbolProps {
  name: SFSymbolName;
  fallback: React.ComponentProps<typeof Feather>["name"];
  size?: number;
  color: string;
  weight?: SymbolWeight;
  type?: SymbolType;
  animationSpec?: AnimationSpec;
}

/**
 * Renders native SF Symbols on iOS (with optional symbol animations)
 * and falls back cleanly to Feather icons on Android/Web.
 */
export const AppSymbol: React.FC<AppSymbolProps> = ({
  name,
  fallback,
  size = 16,
  color,
  weight = "semibold",
  type = "monochrome",
  animationSpec,
}) => {
  if (process.env.EXPO_OS === "ios") {
    return (
      <SymbolView
        name={name}
        size={size}
        tintColor={color}
        weight={weight}
        type={type}
        resizeMode="scaleAspectFit"
        animationSpec={animationSpec}
        fallback={<Feather name={fallback} size={size} color={color} />}
      />
    );
  }

  return <Feather name={fallback} size={size} color={color} />;
};

export default AppSymbol;
