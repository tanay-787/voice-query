import { create } from "zustand";
import { Paths, Directory, File } from "expo-file-system";
import {
  type DocumentItem,
  getAllDocuments,
  insertDocument,
  updateDocumentProgress as repoUpdateProgress,
  updateDocumentLastOpened,
  updateDocumentSyncStatus,
  saveDocumentBriefingLocal,
  deleteDocumentRecord,
  getActiveDocId,
  setActiveDocId,
} from "@/db/document-repository";
import { checkServerHealth, deleteDocumentApi, uploadPdfDocument } from "@/services/api";

export type { DocumentItem };

interface ImportAssetInput {
  uri: string;
  name: string;
  size?: number;
}

interface DocumentStore {
  documents: DocumentItem[];
  activeDocId: string | null;
  isInitialized: boolean;
  isImporting: boolean;

  // Actions
  initialize: () => Promise<void>;
  importDocument: (asset: ImportAssetInput) => Promise<DocumentItem>;
  syncDocument: (id: string) => Promise<void>;
  selectDocument: (id: string) => void;
  updatePageProgress: (id: string, page: number, totalPages?: number) => void;
  deleteDocument: (id: string) => Promise<void>;
  getActiveDoc: () => DocumentItem | null;
}

let initPromise: Promise<void> | null = null;
const PROGRESS_PERSIST_DEBOUNCE_MS = 350;
const progressPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearProgressPersistTimer(id: string) {
  const existing = progressPersistTimers.get(id);
  if (existing !== undefined) {
    clearTimeout(existing);
    progressPersistTimers.delete(id);
  }
}

export const useDocumentStore = create<DocumentStore>((set, get) => ({
  documents: [],
  activeDocId: null,
  isInitialized: false,
  isImporting: false,

  initialize: async () => {
    if (get().isInitialized) return;
    if (initPromise) return initPromise;

    // Run health check diagnostics asynchronously on app init
    checkServerHealth().catch((err) => {
      console.warn("[DocumentStore] Initial server health check failed:", err);
    });

    initPromise = (async () => {
      try {
        const storedDocs = await getAllDocuments();
        const storedActiveId = await getActiveDocId();

        let resolvedActiveId: string | null = null;
        if (storedActiveId && storedDocs.some((d) => d.id === storedActiveId)) {
          resolvedActiveId = storedActiveId;
        } else if (storedDocs.length > 0) {
          resolvedActiveId = storedDocs[0].id;
        }

        set({
          documents: storedDocs,
          activeDocId: resolvedActiveId,
          isInitialized: true,
        });
      } catch (error) {
        console.warn("[DocumentStore] Failed to initialize from SQLite:", error);
        set({ isInitialized: true });
      } finally {
        initPromise = null;
      }
    })();

    return initPromise;
  },

  importDocument: async (asset: ImportAssetInput) => {
    set({ isImporting: true });
    console.log(`[DocumentStore] Importing asset "${asset.name}" (${asset.uri})`);
    try {
      // 1. Ensure sandboxed 'documents' directory exists using the new File System API
      const docsDir = new Directory(Paths.document, "documents");
      if (!docsDir.exists) {
        docsDir.create({ intermediates: true, idempotent: true });
      }

      const id = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const targetFile = new File(docsDir, `${id}.pdf`);
      const sourceFile = new File(asset.uri);

      // 2. Copy the file into app sandbox
      await sourceFile.copy(targetFile);

      const now = Date.now();
      const newDoc: DocumentItem = {
        id,
        name: asset.name,
        uri: targetFile.uri,
        size: asset.size,
        pageCount: 1,
        currentPage: 1,
        createdAt: now,
        lastOpenedAt: now,
        syncStatus: "syncing",
      };

      // 3. Persist to SQLite
      await insertDocument(newDoc);
      await setActiveDocId(newDoc.id);

      // 4. Update Zustand reactive state
      set((state) => ({
        documents: [newDoc, ...state.documents.filter((d) => d.id !== id)],
        activeDocId: newDoc.id,
        isImporting: false,
      }));

      // 5. Asynchronously sync to backend in background (non-blocking)
      get()
        .syncDocument(newDoc.id)
        .catch((err) => {
          console.warn("[DocumentStore] Background sync failed:", err);
        });

      return newDoc;
    } catch (error) {
      set({ isImporting: false });
      throw error;
    }
  },

  syncDocument: async (id: string) => {
    const doc = get().documents.find((d) => d.id === id);
    if (!doc || doc.syncStatus === "synced") return;

    console.log(`[DocumentStore] Syncing document "${doc.name}" (${doc.id}) to backend...`);

    set((state) => ({
      documents: state.documents.map((d) =>
        d.id === id ? { ...d, syncStatus: "syncing" } : d
      ),
    }));

    try {
      const response = await uploadPdfDocument(doc.uri, doc.id);
      const serverDocId = response.document.id;
      const serverPageCount = response.document.page_count;

      console.log(
        `[DocumentStore] Document "${doc.name}" (${id}) successfully synced. Server ID: ${serverDocId}, Pages: ${serverPageCount}`
      );

      await updateDocumentSyncStatus(id, "synced", serverDocId);
      if (serverPageCount && serverPageCount > 0) {
        await repoUpdateProgress(id, doc.currentPage, serverPageCount);
      }

      // Persist completed briefing returned by ingest/clone so useDocumentBriefing resolves in 0ms
      const serverBriefing = response.briefing;
      const serverSpoken =
        serverBriefing?.spoken_briefing || serverBriefing?.ai_response_text;
      if (
        serverBriefing &&
        serverBriefing.status === "completed" &&
        serverSpoken &&
        serverBriefing.audio_url
      ) {
        await saveDocumentBriefingLocal(serverDocId, serverBriefing);
      }

      set((state) => ({
        documents: state.documents.map((d) =>
          d.id === id
            ? {
                ...d,
                serverDocId,
                pageCount: serverPageCount || d.pageCount,
                syncStatus: "synced",
              }
            : d
        ),
      }));
    } catch (error) {
      console.warn(`[DocumentStore] Sync failed for doc ${id}:`, error);
      await updateDocumentSyncStatus(id, "error");
      set((state) => ({
        documents: state.documents.map((d) =>
          d.id === id ? { ...d, syncStatus: "error" } : d
        ),
      }));
    }
  },

  selectDocument: (id: string) => {
    const now = Date.now();
    set((state) => ({
      activeDocId: id,
      documents: state.documents.map((doc) =>
        doc.id === id ? { ...doc, lastOpenedAt: now } : doc
      ),
    }));

    // Async persist to SQLite
    updateDocumentLastOpened(id, now).catch((err) =>
      console.warn("[DocumentStore] Failed to persist last opened:", err)
    );
    setActiveDocId(id).catch((err) =>
      console.warn("[DocumentStore] Failed to persist activeDocId:", err)
    );
  },

  updatePageProgress: (id: string, page: number, totalPages?: number) => {
    const currentDoc = get().documents.find((doc) => doc.id === id);
    if (!currentDoc) return;

    const nextPageCount =
      totalPages !== undefined && totalPages > 0
        ? totalPages
        : currentDoc.pageCount;

    if (
      currentDoc.currentPage === page &&
      currentDoc.pageCount === nextPageCount
    ) {
      return;
    }

    set((state) => ({
      documents: state.documents.map((doc) => {
        if (doc.id !== id) return doc;
        return {
          ...doc,
          currentPage: page,
          pageCount: nextPageCount,
        };
      }),
    }));

    // Debounce SQLite persistence so rapid page boundaries during scroll flings don't queue writes
    clearProgressPersistTimer(id);
    const timer = setTimeout(() => {
      progressPersistTimers.delete(id);
      repoUpdateProgress(id, page, totalPages).catch((err) =>
        console.warn("[DocumentStore] Failed to persist progress:", err)
      );
    }, PROGRESS_PERSIST_DEBOUNCE_MS);
    progressPersistTimers.set(id, timer);
  },

  deleteDocument: async (id: string) => {
    clearProgressPersistTimer(id);
    const docToDelete = get().documents.find((d) => d.id === id);
    if (docToDelete) {
      try {
        const fileToDelete = new File(docToDelete.uri);
        if (fileToDelete.exists) {
          fileToDelete.delete();
        }
      } catch (err) {
        console.warn("[DocumentStore] Failed to remove file from disk:", err);
      }
    }

    // Delete record from SQLite
    try {
      await deleteDocumentRecord(id);
    } catch (err) {
      console.warn("[DocumentStore] Failed to delete record from SQLite:", err);
    }

    // Purge document metadata, pages, and storage blobs from backend asynchronously
    const targetServerId = docToDelete?.serverDocId || id;
    deleteDocumentApi(targetServerId).catch((err) => {
      console.warn(`[DocumentStore] Failed to purge backend document ${targetServerId}:`, err);
    });

    const remainingDocs = get().documents.filter((d) => d.id !== id);
    let nextActiveId = get().activeDocId;

    if (get().activeDocId === id) {
      nextActiveId = remainingDocs.length > 0 ? remainingDocs[0].id : null;
      await setActiveDocId(nextActiveId).catch((err) =>
        console.warn("[DocumentStore] Failed to persist activeDocId after delete:", err)
      );
    }

    set({
      documents: remainingDocs,
      activeDocId: nextActiveId,
    });
  },

  getActiveDoc: () => {
    const { documents, activeDocId } = get();
    if (!activeDocId) {
      return documents.length > 0 ? documents[0] : null;
    }
    return documents.find((doc) => doc.id === activeDocId) ?? null;
  },
}));
