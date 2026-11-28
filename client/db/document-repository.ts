import { getDatabase } from "./index";

export interface DocumentRow {
  id: string;
  name: string;
  uri: string;
  size: number | null;
  page_count: number;
  current_page: number;
  created_at: number;
  last_opened_at: number;
  server_doc_id: string | null;
  sync_status: string;
}

export interface DocumentItem {
  id: string;
  name: string;
  uri: string;
  size?: number;
  pageCount: number;
  currentPage: number;
  createdAt: number;
  lastOpenedAt: number;
  serverDocId?: string;
  syncStatus?: "local" | "syncing" | "synced" | "error";
}

function mapRowToDocument(row: DocumentRow): DocumentItem {
  return {
    id: row.id,
    name: row.name,
    uri: row.uri,
    size: row.size ?? undefined,
    pageCount: row.page_count,
    currentPage: row.current_page,
    createdAt: row.created_at,
    lastOpenedAt: row.last_opened_at,
    serverDocId: row.server_doc_id ?? undefined,
    syncStatus: (row.sync_status as DocumentItem["syncStatus"]) ?? "local",
  };
}

export async function getAllDocuments(): Promise<DocumentItem[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<DocumentRow>(
    "SELECT * FROM documents ORDER BY last_opened_at DESC;"
  );
  return rows.map(mapRowToDocument);
}

export async function insertDocument(doc: DocumentItem): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `INSERT INTO documents (
      id, name, uri, size, page_count, current_page, created_at, last_opened_at, server_doc_id, sync_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    doc.id,
    doc.name,
    doc.uri,
    doc.size ?? null,
    doc.pageCount,
    doc.currentPage,
    doc.createdAt,
    doc.lastOpenedAt,
    doc.serverDocId ?? null,
    doc.syncStatus ?? "local"
  );
}

export async function updateDocumentProgress(
  id: string,
  page: number,
  totalPages?: number
): Promise<void> {
  const db = await getDatabase();
  if (totalPages !== undefined && totalPages > 0) {
    await db.runAsync(
      "UPDATE documents SET current_page = ?, page_count = ? WHERE id = ?;",
      page,
      totalPages,
      id
    );
  } else {
    await db.runAsync(
      "UPDATE documents SET current_page = ? WHERE id = ?;",
      page,
      id
    );
  }
}

export async function updateDocumentLastOpened(
  id: string,
  timestamp: number
): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    "UPDATE documents SET last_opened_at = ? WHERE id = ?;",
    timestamp,
    id
  );
}

export async function updateDocumentSyncStatus(
  id: string,
  syncStatus: DocumentItem["syncStatus"],
  serverDocId?: string
): Promise<void> {
  const db = await getDatabase();
  if (serverDocId !== undefined) {
    await db.runAsync(
      "UPDATE documents SET sync_status = ?, server_doc_id = ? WHERE id = ?;",
      syncStatus ?? "local",
      serverDocId,
      id
    );
  } else {
    await db.runAsync(
      "UPDATE documents SET sync_status = ? WHERE id = ?;",
      syncStatus ?? "local",
      id
    );
  }
}

export async function deleteDocumentRecord(id: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync("DELETE FROM documents WHERE id = ?;", id);
}

export async function getActiveDocId(): Promise<string | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_meta WHERE key = 'active_doc_id';"
  );
  return row?.value ?? null;
}

export async function setActiveDocId(id: string | null): Promise<void> {
  const db = await getDatabase();
  if (id === null) {
    await db.runAsync("DELETE FROM app_meta WHERE key = 'active_doc_id';");
  } else {
    await db.runAsync(
      "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('active_doc_id', ?);",
      id
    );
  }
}

export interface LocalBriefingRecord {
  id: string;
  document_id: string;
  type: string;
  overview: string;
  spoken_briefing: string;
  audio_url?: string;
  key_takeaways: Array<{ point: string; page?: number }>;
  definitions: Array<{ term: string; definition: string }>;
  citations: Array<{ page: number }>;
  created_at: number;
}

interface InteractionRow {
  id: string;
  document_id: string;
  type: string;
  user_query: string | null;
  user_audio_uri: string | null;
  ai_response_text: string | null;
  ai_audio_uri: string | null;
  citations: string | null;
  created_at: number;
}

export async function getDocumentBriefingLocal(
  docId: string
): Promise<LocalBriefingRecord | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<InteractionRow>(
    `SELECT i.* FROM interactions i
     LEFT JOIN documents d ON (d.id = i.document_id OR d.server_doc_id = i.document_id)
     WHERE (i.document_id = ? OR d.id = ? OR d.server_doc_id = ?) AND i.type = 'briefing'
     ORDER BY i.created_at DESC LIMIT 1;`,
    docId,
    docId,
    docId
  );

  if (!row) return null;

  let metadata: {
    overview?: string;
    key_takeaways?: Array<{ point: string; page?: number }>;
    definitions?: Array<{ term: string; definition: string }>;
    citations?: Array<{ page: number }>;
  } = {};

  if (row.citations) {
    try {
      metadata = JSON.parse(row.citations);
    } catch (err) {
      console.warn("[DocumentRepository] Failed to parse briefing metadata:", err);
    }
  }

  const overview = metadata.overview ?? "";
  const spoken = row.ai_response_text ?? "";

  // Invalidate stale or incomplete records without audio or with raw page snippets
  if (!row.ai_audio_uri || overview.startsWith("--- [Page") || spoken.startsWith("--- [Page")) {
    console.log(`[DocumentRepository] Stale/fallback briefing detected for ${docId}, re-fetching from backend.`);
    return null;
  }

  return {
    id: row.id,
    document_id: row.document_id,
    type: row.type,
    overview,
    spoken_briefing: spoken,
    audio_url: row.ai_audio_uri,
    key_takeaways: metadata.key_takeaways ?? [],
    definitions: metadata.definitions ?? [],
    citations: metadata.citations ?? [],
    created_at: row.created_at,
  };
}

export async function saveDocumentBriefingLocal(
  docId: string,
  briefing: {
    id?: string;
    overview?: string;
    spoken_briefing?: string;
    ai_response_text?: string;
    audio_url?: string;
    key_takeaways?: Array<{ point: string; page?: number }>;
    definitions?: Array<{ term: string; definition: string }>;
    citations?: Array<{ page: number }>;
  }
): Promise<void> {
  const db = await getDatabase();
  const briefingId = briefing.id || `int_${docId}_briefing`;
  const spokenText = briefing.spoken_briefing || briefing.ai_response_text || "";
  const audioUri = briefing.audio_url || null;
  const now = Math.floor(Date.now() / 1000);

  const metadataJson = JSON.stringify({
    overview: briefing.overview || "",
    key_takeaways: briefing.key_takeaways || [],
    definitions: briefing.definitions || [],
    citations: briefing.citations || [],
  });

  await db.runAsync(
    `INSERT OR REPLACE INTO interactions (
      id, document_id, type, user_query, user_audio_uri, ai_response_text, ai_audio_uri, citations, created_at
    ) VALUES (?, ?, 'briefing', NULL, NULL, ?, ?, ?, ?);`,
    briefingId,
    docId,
    spokenText,
    audioUri,
    metadataJson,
    now
  );
}
