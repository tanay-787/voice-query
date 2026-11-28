import { File, UploadType } from "expo-file-system";
import Constants from "expo-constants";
import * as Device from "expo-device";
import { Platform } from "react-native";

const DEFAULT_SERVER_PORT = 5001;

/**
 * Resolves the backend HTTP base URL dynamically.
 * Priority:
 * 1. Explicit EXPO_PUBLIC_API_URL environment variable.
 * 2. Physical device (Device.isDevice === true): dev server host LAN IP.
 * 3. Android Emulator: 10.0.2.2 loopback alias.
 * 4. iOS Simulator / Web / macOS: 127.0.0.1 loopback.
 */
export function getApiBaseUrl(): string {
  if (process.env.EXPO_PUBLIC_API_URL) {
    return process.env.EXPO_PUBLIC_API_URL.replace(/\/+$/, "");
  }

  // Physical device must use host LAN IP to reach dev machine
  if (Device.isDevice) {
    const hostUri = Constants.expoConfig?.hostUri;
    if (hostUri) {
      const host = hostUri.split(":")[0];
      return `http://${host}:${DEFAULT_SERVER_PORT}`;
    }
  }

  // Android emulator connects to host machine via 10.0.2.2
  if (Platform.OS === "android") {
    return `http://10.0.2.2:${DEFAULT_SERVER_PORT}`;
  }

  // iOS Simulator shares macOS network stack, 127.0.0.1 directly routes to host
  return `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;
}

/**
 * Resolves the WebSocket base URL from the HTTP base URL.
 */
export function getWebSocketBaseUrl(): string {
  const httpUrl = getApiBaseUrl();
  return httpUrl.replace(/^http/, "ws");
}

export interface ServerHealthResponse {
  status: string;
  service?: string;
  model?: string;
  provider?: string;
  storage?: string;
  database?: string;
}

/**
 * Checks server connectivity on app boot or on demand.
 * Outputs diagnostic logs to Metro/debugger console to verify network reachability.
 */
export async function checkServerHealth(): Promise<boolean> {
  const baseUrl = getApiBaseUrl();
  const endpoint = `${baseUrl}/api/health`;

  console.log(`[API] Checking connectivity to backend at ${endpoint}...`);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(endpoint, {
      method: "GET",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
      },
    });

    clearTimeout(timeoutId);

    if (res.ok) {
      const data = (await res.json()) as ServerHealthResponse;
      console.log(`[API] Connected to server at ${baseUrl} (status: ${data.status})`);
      return true;
    } else {
      console.warn(
        `[API] Server responded with error status ${res.status} at ${endpoint}`
      );
      return false;
    }
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err?.name === "AbortError") {
      console.warn(
        `[API] Health check timed out after 4000ms connecting to ${endpoint}. ` +
          `Ensure the FastAPI backend is running on port ${DEFAULT_SERVER_PORT}.`
      );
    } else {
      console.warn(
        `[API] Could not connect to server at ${endpoint}: ${err?.message ?? err}. ` +
          `Ensure the FastAPI backend is running on port ${DEFAULT_SERVER_PORT}.`
      );
    }
    return false;
  }
}

export interface IngestDocumentResponse {
  success: boolean;
  deduplicated: boolean;
  document: {
    id: string;
    name: string;
    source_type: string;
    page_count: number;
    status: string;
    file_hash?: string;
    blob_url?: string;
  };
  briefing?: {
    id: string;
    type: string;
    ai_response_text: string;
    overview?: string;
    key_takeaways?: Array<{ point?: string; page?: number }>;
  };
}

/**
 * Uploads a local PDF document to the FastAPI backend.
 * Streams natively through the Expo File System multipart engine without
 * loading whole PDF buffers into JavaScript memory.
 */
export async function uploadPdfDocument(
  fileUri: string,
  canonicalId: string
): Promise<IngestDocumentResponse> {
  const baseUrl = getApiBaseUrl();
  const uploadUrl = `${baseUrl}/api/documents/upload`;
  const file = new File(fileUri);

  console.log(
    `[API] Uploading document ${canonicalId} to ${uploadUrl} (sourceUri: ${fileUri})...`
  );

  const controller = new AbortController();
  // PDF extraction, Azure Blob upload, AI briefing generation, and Cosmos DB writes can take 30-90s on multi-page papers
  const timeoutId = setTimeout(() => {
    controller.abort();
    console.warn(`[API] Upload timed out after 120s for document ${canonicalId}`);
  }, 120000);

  try {
    const result = await file.upload(uploadUrl, {
      uploadType: UploadType.MULTIPART,
      fieldName: "file",
      mimeType: "application/pdf",
      parameters: {
        id: canonicalId,
      },
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    console.log(
      `[API] Upload response status: HTTP ${result.status} for document ${canonicalId}`
    );

    if (result.status < 200 || result.status >= 300) {
      throw new Error(`Upload failed with HTTP ${result.status}: ${result.body}`);
    }

    const data = JSON.parse(result.body) as IngestDocumentResponse;
    console.log(
      `[API] Successfully ingested document: ${data.document?.id ?? canonicalId} (pages: ${data.document?.page_count ?? 0})`
    );
    return data;
  } catch (error: any) {
    clearTimeout(timeoutId);
    console.error(
      `[API] Failed to upload document ${canonicalId} to ${uploadUrl}:`,
      error?.message ?? error
    );
    throw error;
  }
}

/**
 * Deletes a document session, its extracted pages, and associated storage blobs from the backend.
 */
export async function deleteDocumentApi(docId: string): Promise<boolean> {
  const baseUrl = getApiBaseUrl();
  const endpoint = `${baseUrl}/api/documents/${encodeURIComponent(docId)}`;
  console.log(`[API] Deleting document ${docId} from backend at ${endpoint}...`);

  try {
    const res = await fetch(endpoint, {
      method: "DELETE",
      headers: {
        Accept: "application/json",
      },
    });

    if (res.ok || res.status === 404) {
      console.log(`[API] Successfully purged document ${docId} from backend.`);
      return true;
    } else {
      console.warn(`[API] Backend returned status ${res.status} when deleting ${docId}`);
      return false;
    }
  } catch (err: any) {
    console.warn(`[API] Failed to delete document ${docId} from backend:`, err?.message ?? err);
    return false;
  }
}

export interface DocumentBriefing {
  id: string;
  document_id: string;
  type: string;
  status: "completed" | "analyzing" | "failed";
  overview?: string;
  spoken_briefing?: string;
  ai_response_text?: string;
  audio_url?: string;
  key_takeaways?: Array<{ point: string; page?: number }>;
  definitions?: Array<{ term: string; definition: string }>;
  citations?: Array<{ page: number }>;
}

/**
 * Fetches the executive briefing for a document.
 * Supports server-side long polling up to waitSeconds (default 8s).
 */
export async function fetchDocumentBriefing(
  docId: string,
  waitSeconds: number = 8
): Promise<DocumentBriefing | null> {
  const baseUrl = getApiBaseUrl();
  const endpoint = `${baseUrl}/api/documents/${encodeURIComponent(docId)}/briefing?wait=${waitSeconds}`;
  console.log(`[API] Requesting executive briefing for ${docId} (wait=${waitSeconds}s)...`);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), (waitSeconds + 4) * 1000);

  try {
    const res = await fetch(endpoint, {
      method: "GET",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
      },
    });

    clearTimeout(timeoutId);

    if (res.status === 200) {
      const data = (await res.json()) as DocumentBriefing;
      data.spoken_briefing = data.spoken_briefing || data.ai_response_text;
      console.log(`[API] Received completed briefing for ${docId}:`, data.overview?.slice(0, 60));
      return data;
    }

    if (res.status === 202) {
      console.log(`[API] Document ${docId} is still being analyzed by backend.`);
      return {
        id: `int_${docId}_briefing`,
        document_id: docId,
        type: "briefing",
        status: "analyzing",
      };
    }

    console.warn(`[API] Briefing endpoint returned HTTP ${res.status} for ${docId}`);
    return null;
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err?.name === "AbortError") {
      console.log(`[API] Long poll timed out for ${docId}, server still processing.`);
      return {
        id: `int_${docId}_briefing`,
        document_id: docId,
        type: "briefing",
        status: "analyzing",
      };
    }
    console.warn(`[API] Failed to fetch briefing for ${docId}:`, err?.message ?? err);
    return null;
  }
}
