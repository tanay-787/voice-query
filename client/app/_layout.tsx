import React from "react";
import { Stack } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { OnboardingProvider, useOnboarding } from "@/context/onboarding-context";
import { ThemeProvider, useTheme } from "@/context/theme-context";

function RootNavigation() {
  const { hasSeenOnboarding, isLoading } = useOnboarding();
  const { theme } = useTheme();

  if (isLoading) {
    return null;
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: theme.background },
      }}
    >
      <Stack.Protected guard={!hasSeenOnboarding}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>

      <Stack.Protected guard={hasSeenOnboarding}>
        <Stack.Screen name="(drawer)" />
        <Stack.Screen name="jenny-demo" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  if (!fontsLoaded) {
    return null;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider>
        <OnboardingProvider>
          <RootNavigation />
        </OnboardingProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
