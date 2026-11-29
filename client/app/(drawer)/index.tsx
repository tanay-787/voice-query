import React, { useRef } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useNavigation } from "expo-router";
import type { DrawerNavigationProp } from "expo-router/drawer";
import * as DocumentPicker from "expo-document-picker";
import { AppSymbol } from "@/components/primitives/app-symbol";
import { EmptyCollectionState } from "@/components/blocks/empty-collection-v1";
import { PdfCanvas, type PdfCanvasRef } from "@/components/organisms/pdf-canvas";
import { VoicePill } from "@/components/organisms/voice-pill";
import { SpokenAnswerCard } from "@/components/organisms/spoken-answer-card";
import {
  BriefingAnalyzingPill,
  ExecutiveBriefingBar,
  ExecutiveBriefingCard,
} from "@/components/organisms/executive-briefing";
import { useVoiceSession } from "@/hooks/use-voice-session";
import { useDocumentBriefing } from "@/hooks/use-document-briefing";
import { useOnboarding } from "@/context/onboarding-context";
import { useTheme } from "@/context/theme-context";
import { useDocumentStore } from "@/store/document-store";

export default function DocumentCanvasScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<DrawerNavigationProp<any>>();
  const { resetOnboarding } = useOnboarding();
  const { theme, isDark } = useTheme();

  const pdfCanvasRef = useRef<PdfCanvasRef>(null);

  const documents = useDocumentStore((state) => state.documents);
  const activeDocId = useDocumentStore((state) => state.activeDocId);
  const initialize = useDocumentStore((state) => state.initialize);
  const importDocument = useDocumentStore((state) => state.importDocument);
  const syncDocument = useDocumentStore((state) => state.syncDocument);
  const updatePageProgress = useDocumentStore((state) => state.updatePageProgress);
  const deleteDocument = useDocumentStore((state) => state.deleteDocument);

  React.useEffect(() => {
    initialize();
  }, [initialize]);

  // Active doc is either matched by activeDocId or fallback to first document if available
  const activeDoc =
    documents.find((doc) => doc.id === activeDocId) ??
    (documents.length > 0 ? documents[0] : null);

  const targetDocId = activeDoc?.serverDocId || activeDoc?.id || null;
  const [showBriefingCard, setShowBriefingCard] = React.useState<boolean>(false);

  const briefing = useDocumentBriefing({
    docId: targetDocId,
    syncStatus: activeDoc?.syncStatus,
  });

  const voiceSession = useVoiceSession({
    docId: targetDocId,
    currentPage: activeDoc?.currentPage ?? 1,
    onCitationNavigate: (citedPage) => {
      console.log(`[DocumentCanvasScreen] Auto-navigating to cited Page ${citedPage}`);
      pdfCanvasRef.current?.setPage(citedPage);
    },
  });

  // Automatically pause briefing playback if interactive real-time voice connects
  React.useEffect(() => {
    const isVoiceActive =
      voiceSession.status === "connecting" || voiceSession.status === "connected";
    if (isVoiceActive && briefing.isPlaying) {
      briefing.pause();
    }
  }, [voiceSession.status, briefing.isPlaying, briefing]);

  const handlePickDocument = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf"],
        copyToCacheDirectory: true,
      });
      if (!result.canceled && result.assets?.[0]) {
        const asset = result.assets[0];
        await importDocument({
          uri: asset.uri,
          name: asset.name,
          size: asset.size,
        });
      }
    } catch (error) {
      console.warn("[DocumentCanvasScreen] Picker error:", error);
    }
  };

  const handleDeleteActiveDocument = () => {
    if (!activeDoc) return;
    Alert.alert(
      "Delete Document",
      `Are you sure you want to delete "${activeDoc.name}"? This will delete the session and its saved file.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            deleteDocument(activeDoc.id);
          },
        },
      ]
    );
  };

  const handleOpenDocumentMenu = () => {
    if (!activeDoc) return;
    Alert.alert(
      activeDoc.name,
      activeDoc.pageCount > 0 ? `Page ${activeDoc.currentPage} of ${activeDoc.pageCount}` : undefined,
      [
        ...(briefing.briefing
          ? [
              {
                text: "✦ Executive Briefing",
                onPress: () => {
                  briefing.reopen();
                  setShowBriefingCard(true);
                },
              },
            ]
          : []),
        {
          text: "Import New Document",
          onPress: handlePickDocument,
        },
        ...(activeDoc.syncStatus === "error"
          ? [
              {
                text: "Retry Server Sync",
                onPress: () => syncDocument(activeDoc.id),
              },
            ]
          : []),
        {
          text: "Delete Document",
          style: "destructive",
          onPress: handleDeleteActiveDocument,
        },
        { text: "Cancel", style: "cancel" },
      ]
    );
  };

  const sendReadingPosition = voiceSession.sendReadingPosition;
  const activeDocSnapshotRef = useRef<{ id: string; currentPage: number } | null>(null);
  activeDocSnapshotRef.current = activeDoc
    ? { id: activeDoc.id, currentPage: activeDoc.currentPage }
    : null;

  const handlePdfLoadComplete = React.useCallback(
    (total: number) => {
      const snap = activeDocSnapshotRef.current;
      if (snap) {
        updatePageProgress(snap.id, snap.currentPage, total);
      }
    },
    [updatePageProgress]
  );

  const handlePdfPageChange = React.useCallback(
    (page: number, total: number) => {
      const snap = activeDocSnapshotRef.current;
      if (snap) {
        updatePageProgress(snap.id, page, total);
      }
      sendReadingPosition(page);
    },
    [updatePageProgress, sendReadingPosition]
  );

  const isVoiceActive =
    voiceSession.status === "connecting" || voiceSession.status === "connected";

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <StatusBar style={isDark ? "light" : "dark"} />

      {/* Top Header */}
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 8,
            backgroundColor: theme.background,
            borderBottomColor: theme.borderSubtle,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open Sessions"
          hitSlop={12}
          onPress={() => navigation.openDrawer()}
          style={({ pressed }) => [
            styles.headerIconBtn,
            { opacity: pressed ? 0.5 : 1 },
          ]}
        >
          <AppSymbol
            name="sidebar.left"
            fallback="menu"
            size={22}
            color={theme.textPrimary}
            weight="regular"
          />
        </Pressable>

        {activeDoc ? (
          <View style={styles.titleContainer}>
            <View style={styles.titleRow}>
              <Text
                numberOfLines={1}
                ellipsizeMode="middle"
                style={[styles.docTitleText, { color: theme.textPrimary }]}
              >
                {activeDoc.name}
              </Text>
              {activeDoc.syncStatus === "syncing" ? (
                <ActivityIndicator
                  size="small"
                  color={theme.actionPrimary}
                  style={styles.syncIndicator}
                />
              ) : activeDoc.syncStatus === "error" ? (
                <AppSymbol
                  name="exclamationmark.icloud"
                  fallback="alert-circle"
                  size={12}
                  color={theme.destructive}
                />
              ) : null}
            </View>
            {activeDoc.pageCount > 0 ? (
              <Text style={[styles.docSubtitleText, { color: theme.textSecondary }]}>
                Page {activeDoc.currentPage} of {activeDoc.pageCount}
              </Text>
            ) : null}
          </View>
        ) : null}

        {activeDoc ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Document options"
            hitSlop={12}
            onPress={handleOpenDocumentMenu}
            style={({ pressed }) => [
              styles.headerIconBtn,
              { opacity: pressed ? 0.5 : 1 },
            ]}
          >
            <AppSymbol
              name="ellipsis.circle"
              fallback="more-horizontal"
              size={22}
              color={theme.textPrimary}
              weight="regular"
            />
          </Pressable>
        ) : null}
      </View>

      {/* Main Content: Native Canvas vs Empty State */}
      {activeDoc ? (
        <View style={styles.canvasContainer}>
          <PdfCanvas
            ref={pdfCanvasRef}
            key={activeDoc.id}
            sourceUri={activeDoc.uri}
            initialPage={activeDoc.currentPage}
            onLoadComplete={handlePdfLoadComplete}
            onPageChange={handlePdfPageChange}
          />

          {/* Bottom Floating Overlay Stack (Answer Card / Briefing Card + Voice Pill / Briefing Bar) */}
          <View
            pointerEvents="box-none"
            style={[styles.bottomOverlayStack, { bottom: insets.bottom + 14 }]}
          >
            {/* Spoken Answer Card from interactive Q&A */}
            {voiceSession.assistantResponse && (
              <SpokenAnswerCard
                answerText={voiceSession.assistantResponse}
                primaryAnchorPage={voiceSession.primaryAnchorPage}
                currentPage={activeDoc.currentPage}
                autoScroll={voiceSession.autoScroll}
                onToggleAutoScroll={voiceSession.toggleAutoScroll}
                onNavigatePage={(page) => {
                  console.log(`[DocumentCanvasScreen] User tapped navigation to Page ${page}`);
                  pdfCanvasRef.current?.setPage(page);
                }}
                onClose={voiceSession.clearAssistantResponse}
              />
            )}

            {/* Executive Briefing Card (Summary & Key Takeaways) */}
            {!isVoiceActive &&
              briefing.status === "ready" &&
              showBriefingCard &&
              briefing.briefing && (
                <ExecutiveBriefingCard
                  briefing={briefing.briefing}
                  currentPage={activeDoc.currentPage}
                  onNavigatePage={(page) => {
                    console.log(`[DocumentCanvasScreen] Navigating from briefing to Page ${page}`);
                    pdfCanvasRef.current?.setPage(page);
                  }}
                  onClose={() => setShowBriefingCard(false)}
                />
              )}

            {/* 3-Act Native State Machine: Analyzing Pill -> Briefing Bar -> Voice Pill */}
            {!isVoiceActive && briefing.status === "analyzing" ? (
              <BriefingAnalyzingPill />
            ) : !isVoiceActive && briefing.status === "ready" ? (
              <ExecutiveBriefingBar
                isPlaying={briefing.isPlaying}
                isSummaryOpen={showBriefingCard}
                onTogglePlay={briefing.togglePlay}
                onDismiss={briefing.dismiss}
                onToggleSummary={() => setShowBriefingCard((prev) => !prev)}
              />
            ) : (
              <VoicePill
                status={voiceSession.status}
                lastTranscript={
                  voiceSession.assistantResponse ? null : voiceSession.userTranscript
                }
                isSpeaking={voiceSession.isSpeaking}
                onToggle={voiceSession.toggle}
                onInterrupt={voiceSession.interrupt}
              />
            )}
          </View>
        </View>
      ) : (
        <EmptyCollectionState
          title="Your library is clear. Import a PDF or paper to generate vocal briefings and ask questions."
          actionLabel="Pick a Document"
          onActionPress={handlePickDocument}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    zIndex: 10,
    gap: 12,
  },
  titleContainer: {
    flex: 1,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  syncIndicator: {
    marginLeft: 2,
    padding: 2,
  },
  docTitleText: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  docSubtitleText: {
    fontSize: 11,
    fontWeight: "500",
    letterSpacing: -0.1,
    fontVariant: ["tabular-nums"],
    marginTop: 1,
  },
  headerIconBtn: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: 28,
    minHeight: 28,
  },
  debugButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  debugButtonText: {
    fontSize: 12,
  },
  canvasContainer: {
    flex: 1,
    position: "relative",
  },
  bottomOverlayStack: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    gap: 10,
    zIndex: 25,
  },
});
