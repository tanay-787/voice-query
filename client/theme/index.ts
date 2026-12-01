export const theme = {
  light: {
    // Canvas & Surfaces
    background: "#F7F7F6",
    surface: "#FFFFFF",
    surfaceMuted: "#F5F7FA",
    surfaceFloating: "#FAFAFC",
    surfaceFloatingCard: "rgba(250, 250, 252, 0.985)",
    chipSurface: "rgba(0, 0, 0, 0.05)",

    // Typography
    textPrimary: "#111111",
    textSecondary: "#6D7480",
    textTertiary: "#9A9A9A",
    textTertiaryPressed: "rgba(0, 0, 0, 0.22)",

    // Interactive Actions & Buttons
    actionPrimary: "#1F1F1F",
    actionPrimaryPressed: "#0A0A0A",
    actionPrimaryLabel: "#FFFFFF",
    actionSecondary: "#F0F0F0",
    actionSecondaryPressed: "#E4E4E4",
    actionSecondaryLabel: "#111111",

    // Borders & Dividers
    border: "rgba(0, 0, 0, 0.08)",
    borderSubtle: "#E3E7EC",
    borderFloating: "rgba(0, 0, 0, 0.08)",

    // Functional & Brand Accents
    accent: "#0071E3",
    accentPressed: "rgba(0, 113, 227, 0.45)",
    accentLabel: "#FFFFFF",
    accentLavender: "#DCD8F7",
    accentMint: "#CFE6D2",
    success: "#34C759",
    destructive: "#DC2626",
  },
  dark: {
    // Canvas & Surfaces
    background: "#171716",
    surface: "#18181B",
    surfaceMuted: "#2B2A25",
    surfaceFloating: "#212126",
    surfaceFloatingCard: "rgba(33, 33, 38, 0.985)",
    chipSurface: "rgba(255, 255, 255, 0.10)",

    // Typography
    textPrimary: "#F6F3EC",
    textSecondary: "#A1A1AA",
    textTertiary: "#71717A",
    textTertiaryPressed: "rgba(255, 255, 255, 0.25)",

    // Interactive Actions & Buttons
    actionPrimary: "#F6F3EC",
    actionPrimaryPressed: "#E7E3DA",
    actionPrimaryLabel: "#111111",
    actionSecondary: "#2A2A27",
    actionSecondaryPressed: "#343430",
    actionSecondaryLabel: "#F6F3EC",

    // Borders & Dividers
    border: "rgba(255, 255, 255, 0.08)",
    borderSubtle: "#2B2A25",
    borderFloating: "rgba(255, 255, 255, 0.14)",

    // Functional & Brand Accents
    accent: "#2997FF",
    accentPressed: "rgba(41, 151, 255, 0.45)",
    accentLabel: "#FFFFFF",
    accentLavender: "#5B5282",
    accentMint: "#3D5A42",
    success: "#4ADE80",
    destructive: "#F87171",
  },
} as const;

export type ThemeMode = "light" | "dark";
export type AppTheme = (typeof theme)[ThemeMode];
