import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Pdf, { type PdfRef } from "react-native-pdf";
import { Feather } from "@expo/vector-icons";
import { useTheme } from "@/context/theme-context";
import type { PdfCanvasProps, PdfCanvasRef } from "./types";

export type { PdfCanvasProps, PdfCanvasRef };

const PdfCanvasInner = forwardRef<PdfCanvasRef, PdfCanvasProps>(
  (
    {
      sourceUri,
      initialPage = 1,
      fitPolicy = 0,
      spacing = 12,
      enablePaging = false,
      onPageChange,
      onLoadComplete,
      onError,
      onScaleChange,
      style,
    },
    ref
  ) => {
    const { theme } = useTheme();
    const pdfRef = useRef<PdfRef>(null);

    // Freeze initialPage per sourceUri so parent progress updates never feed back into
    // RNPDFPdfView's controlled `page` prop (which snaps PDFView to page top & calls layoutDocumentView).
    const frozenSourceUriRef = useRef<string>(sourceUri);
    const frozenInitialPageRef = useRef<number>(initialPage);
    const currentPageRef = useRef<number>(frozenInitialPageRef.current);
    const totalPagesRef = useRef<number>(0);
    const isLoadedRef = useRef<boolean>(false);
    const pendingPageRef = useRef<number | null>(null);
    const lastObservedNativePageRef = useRef<number>(1);
    const ignoringInitialPageBounceRef = useRef<boolean>(initialPage > 1);
    const restoreFrameRef = useRef<number | null>(null);

    if (frozenSourceUriRef.current !== sourceUri) {
      frozenSourceUriRef.current = sourceUri;
      frozenInitialPageRef.current = initialPage;
      currentPageRef.current = initialPage;
      totalPagesRef.current = 0;
      isLoadedRef.current = false;
      pendingPageRef.current = null;
      lastObservedNativePageRef.current = 1;
      ignoringInitialPageBounceRef.current = initialPage > 1;
      if (restoreFrameRef.current !== null) {
        cancelAnimationFrame(restoreFrameRef.current);
        restoreFrameRef.current = null;
      }
    }

    const onPageChangeRef = useRef(onPageChange);
    onPageChangeRef.current = onPageChange;
    const onLoadCompleteRef = useRef(onLoadComplete);
    onLoadCompleteRef.current = onLoadComplete;
    const onErrorRef = useRef(onError);
    onErrorRef.current = onError;

    const [loadError, setLoadError] = useState<Error | null>(null);

    useEffect(() => {
      setLoadError(null);
      return () => {
        if (restoreFrameRef.current !== null) {
          cancelAnimationFrame(restoreFrameRef.current);
          restoreFrameRef.current = null;
        }
      };
    }, [sourceUri]);

    // Forward imperative control with strict bounds clamping to prevent PDFKit NSRangeException crashes
    useImperativeHandle(
      ref,
      () => ({
        setPage: (pageNumber: number) => {
          if (!Number.isFinite(pageNumber)) return;
          const requestedPage = Math.round(pageNumber);

          if (!isLoadedRef.current || totalPagesRef.current <= 0) {
            pendingPageRef.current = requestedPage;
            return;
          }

          const clampedPage = Math.max(
            1,
            Math.min(requestedPage, totalPagesRef.current)
          );
          currentPageRef.current = clampedPage;
          ignoringInitialPageBounceRef.current = false;
          pdfRef.current?.setPage(clampedPage);
        },
        getPage: () => currentPageRef.current,
      }),
      []
    );

    const handleLoadComplete = useCallback((numberOfPages: number) => {
      setLoadError(null);
      isLoadedRef.current = true;
      totalPagesRef.current = numberOfPages;

      const queuedPage = pendingPageRef.current;
      pendingPageRef.current = null;
      const targetRestore =
        queuedPage ??
        (frozenInitialPageRef.current > 1 ? frozenInitialPageRef.current : null);

      if (targetRestore !== null && numberOfPages > 0) {
        const safeTarget = Math.max(1, Math.min(targetRestore, numberOfPages));
        if (restoreFrameRef.current !== null) {
          cancelAnimationFrame(restoreFrameRef.current);
        }
        restoreFrameRef.current = requestAnimationFrame(() => {
          restoreFrameRef.current = null;
          ignoringInitialPageBounceRef.current = false;
          if (lastObservedNativePageRef.current !== safeTarget) {
            currentPageRef.current = safeTarget;
            pdfRef.current?.setPage(safeTarget);
          }
        });
      } else {
        ignoringInitialPageBounceRef.current = false;
      }

      onLoadCompleteRef.current?.(numberOfPages);
    }, []);

    const handlePageChanged = useCallback((page: number, numberOfPages: number) => {
      if (numberOfPages > 0) {
        totalPagesRef.current = numberOfPages;
      }
      lastObservedNativePageRef.current = page;

      // RNPDFPdfView assigns `_pdfView.document` (which emits Page 1) before calling `goToDestination`.
      // Swallow that transient Page 1 notification so reopened documents don't overwrite saved progress.
      if (
        ignoringInitialPageBounceRef.current &&
        page === 1 &&
        frozenInitialPageRef.current > 1
      ) {
        return;
      }

      ignoringInitialPageBounceRef.current = false;
      currentPageRef.current = page;
      onPageChangeRef.current?.(page, numberOfPages);
    }, []);

    const handleError = useCallback((error: Error) => {
      setLoadError(error);
      onErrorRef.current?.(error);
    }, []);

    // Skip react-native-pdf's async CacheDir SHA1 stat when opening an already-local sandboxed file:// PDF
    const source = useMemo(
      () => ({ uri: sourceUri, cache: !sourceUri.startsWith("file://") }),
      [sourceUri]
    );
    const containerStyle = useMemo(
      () => [styles.container, { backgroundColor: theme.background }, style],
      [theme.background, style]
    );
    const pdfStyle = useMemo(
      () => [styles.pdf, { backgroundColor: theme.background }],
      [theme.background]
    );

    const renderActivityIndicator = useCallback(
      (progress: number) => (
        <View style={[styles.centered, { backgroundColor: theme.background }]}>
          <ActivityIndicator size="large" color={theme.actionPrimary} />
          {progress > 0 && progress < 1 ? (
            <Text style={[styles.progressText, { color: theme.textSecondary }]}>
              {Math.round(progress * 100)}%
            </Text>
          ) : null}
        </View>
      ),
      [theme.background, theme.actionPrimary, theme.textSecondary]
    );

    if (loadError) {
      return (
        <View style={[containerStyle, styles.centered]}>
          <Feather name="alert-circle" size={32} color={theme.destructive} />
          <Text style={[styles.errorTitle, { color: theme.textPrimary }]}>
            Unable to render PDF
          </Text>
          <Text style={[styles.errorDetail, { color: theme.textSecondary }]}>
            {loadError.message || "An unexpected error occurred while loading."}
          </Text>
        </View>
      );
    }

    return (
      <View style={containerStyle}>
        <Pdf
          ref={pdfRef}
          source={source}
          page={frozenInitialPageRef.current}
          fitPolicy={fitPolicy}
          spacing={spacing}
          enablePaging={enablePaging}
          showsVerticalScrollIndicator
          onLoadComplete={handleLoadComplete}
          onPageChanged={handlePageChanged}
          onError={handleError}
          onScaleChanged={onScaleChange}
          renderActivityIndicator={renderActivityIndicator}
          style={pdfStyle}
        />
      </View>
    );
  }
);

PdfCanvasInner.displayName = "PdfCanvas";

function arePdfCanvasPropsEqual(
  prev: PdfCanvasProps,
  next: PdfCanvasProps
): boolean {
  return (
    prev.sourceUri === next.sourceUri &&
    prev.fitPolicy === next.fitPolicy &&
    prev.spacing === next.spacing &&
    prev.enablePaging === next.enablePaging &&
    prev.onPageChange === next.onPageChange &&
    prev.onLoadComplete === next.onLoadComplete &&
    prev.onError === next.onError &&
    prev.onScaleChange === next.onScaleChange &&
    prev.style === next.style
  );
}

export const PdfCanvas = memo(PdfCanvasInner, arePdfCanvasPropsEqual);

export default PdfCanvas;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: "100%",
    height: "100%",
  },
  pdf: {
    flex: 1,
    width: "100%",
    height: "100%",
  },
  centered: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    zIndex: 2,
  },
  progressText: {
    marginTop: 8,
    fontSize: 12,
    fontWeight: "500",
  },
  errorTitle: {
    marginTop: 12,
    fontSize: 16,
    fontWeight: "600",
  },
  errorDetail: {
    marginTop: 6,
    fontSize: 13,
    textAlign: "center",
    maxWidth: 280,
  },
});
