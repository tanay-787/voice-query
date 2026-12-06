# VoiceQuery

VoiceQuery is an early-stage, voice-first document companion. Import a PDF, listen to a short briefing, ask spoken follow-up questions, and navigate to the pages cited in answers.

> **Development status:** VoiceQuery is actively being built. Features, APIs, and setup details may change; this is not yet a production-ready release.

## What works today

- Import PDFs into the mobile app and keep a local copy in the app's documents directory.
- Read PDFs in the document canvas, with recent documents and page progress stored locally.
- Upload and process PDFs on the backend, extract page text, and generate an executive briefing with spoken audio.
- Ask questions by voice over a real-time WebSocket session. Answers are grounded in extracted document text, spoken aloud, and can navigate the PDF to a cited page.
- Ingest a public web page through a backend endpoint. URL ingestion is not currently exposed in the mobile UI.

The client currently focuses on the PDF workflow. Web builds can be started for development, but native PDF and audio functionality is intended for iOS and Android and web feature parity is not established.

## How it is put together

```text
Expo mobile client
  |-- PDF reader, local document library, and SQLite persistence
  |-- REST API for document upload and briefing retrieval
  `-- WebSocket PCM audio + JSON control events
          |
FastAPI backend
  |-- PDF/text extraction and document-grounded dialogue
  |-- Pipecat voice pipeline (VAD -> speech recognition -> LLM -> speech synthesis)
  `-- Azure Blob Storage, Cosmos DB, Azure AI Foundry, and Azure Speech
```

The client is built with React Native, Expo SDK 57, TypeScript, Expo Router, Zustand, Expo SQLite, and `expo-audio`. The Python backend uses FastAPI and Pipecat. It uses Azure AI Foundry for briefing and question-answer generation, Azure Speech for speech recognition and synthesis, Azure Blob Storage for PDF/briefing audio files, and Azure Cosmos DB for document metadata, extracted pages, and interactions. PDF text extraction uses PyMuPDF with a `pypdf` fallback.

## Repository layout

| Path | Purpose |
| --- | --- |
| `client/` | Expo mobile app, PDF canvas, voice session, and local persistence |
| `server/` | FastAPI API and real-time voice/document processing |
| `docs/architecture/` | Voice pipeline and interaction architecture notes |
| `product/` | Product hypothesis, research, and planning documents |

## Run locally

### Prerequisites

- Node.js 22 and pnpm 9
- Python 3.13 or newer and [uv](https://docs.astral.sh/uv/)
- For native development: the iOS or Android toolchain required by Expo
- Azure AI Foundry, Azure Speech, Azure Blob Storage, and Azure Cosmos DB resources for backend features that call those services

Install the JavaScript workspace dependencies and sync the Python environment:

```sh
pnpm install
uv sync --directory server
```

Configure the backend:

```sh
cp server/.env.example server/.env
```

Edit `server/.env` with your Azure credentials and resource names. The example uses `PORT=5000`, while the client's automatic local development URLs use port `5001`. Set the backend `PORT=5001`, or set `EXPO_PUBLIC_API_URL` in the client environment to the backend's reachable HTTP URL, including its port. For a physical device, that URL must use an address reachable on the device's network.

Start the backend and Expo development server together:

```sh
pnpm dev
```

Or start them separately:

```sh
pnpm server:dev
pnpm client:start
```

The Expo client uses native modules for PDF display and audio streaming, so use a compatible development build rather than relying on Expo Go for the full experience. The `client/` directory also provides `pnpm client:android` and `pnpm client:ios` for native runs when the platform toolchain is installed.

## Configuration

Backend settings are read from `server/.env` (see [`server/.env.example`](server/.env.example)):

| Variable | Purpose |
| --- | --- |
| `AZURE_AI_ENDPOINT`, `AZURE_AI_KEY`, `AZURE_AI_MODEL` | Azure AI Foundry endpoint, key, and model |
| `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | Speech recognition and speech synthesis |
| `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_CONTAINER` | PDF and briefing-audio storage |
| `AZURE_COSMOS_ENDPOINT`, `AZURE_COSMOS_KEY`, `AZURE_COSMOS_DATABASE` | Cosmos DB connection and database |
| `AZURE_COSMOS_CONTAINER`, `AZURE_COSMOS_CONTAINER_PAGES`, `AZURE_COSMOS_CONTAINER_INTERACTIONS` | Cosmos DB containers |
| `PORT`, `DEBUG` | Backend listen port and development reload behavior |

The client reads `EXPO_PUBLIC_API_URL` to override its automatically selected backend URL. Do not put secrets in `EXPO_PUBLIC_*` variables; values with that prefix are included in the client bundle.

## Backend endpoints

- `GET /api/health` — service health
- `POST /api/documents/upload` — upload and index a PDF
- `POST /api/documents/url` — ingest a public web page (backend only)
- `GET /api/documents/{id}/briefing` — retrieve or wait for a generated briefing
- `GET /api/documents/{id}`, `/pages`, `/interactions`, `/download-url`; `DELETE /api/documents/{id}` — document data and lifecycle
- `POST /api/chat` and `POST /api/chat/stream` — HTTP question-answering endpoints
- `WS /ws/session/{id}?page={page}` — real-time voice conversation

The mobile app currently uses the PDF upload and briefing REST endpoints and the voice-session WebSocket.

## Development checks

```sh
pnpm client:lint
pnpm --filter @voice-query/client exec tsc --noEmit
uv run --directory server ruff check .
```

For changes to audio streaming or turn-taking, read [`docs/architecture/voice-pipeline.md`](docs/architecture/voice-pipeline.md); it documents the WebSocket frames and important iOS audio-session behavior.

## Data handling

Imported PDFs are copied into the app's local documents directory, and document metadata, reading progress, and cached briefings are stored in SQLite. When a PDF is synced, the backend stores the PDF in Azure Blob Storage and extracted text and related records in Cosmos DB; Azure AI and Speech services process document content and audio. Configure these services for your own development environment and do not upload documents you are not authorized to process.
