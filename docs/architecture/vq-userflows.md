# VoiceQuery Architecture: 3 End-to-End User Flows

> **Showcase Visual Blueprint**  
> System breakdown for the `VoiceQuery` architecture visual carousel on `dev-portfolio`.  
> Anchored on 3 distinct **End-to-End User Flows** across a consistent **3-Container Hierarchy**.

---

## 1. Macro Architectural Foundation (The 3 Containers)

Every visual in the carousel maintains a fixed **3-Column Container Layout**. On each slide, the containers remain stationary while the specific data path and active components for that user flow light up.

```
┌──────────────────────────────┐     ┌──────────────────────────────┐     ┌──────────────────────────────┐
│       1. iOS CLIENT          │ ws: │      2. FASTAPI SERVER       │ SDK │     3. EXTERNAL SERVICES     │
│       (Mobile Runtime)       ├─────┤    (Central Orchestrator)    ├─────┤     (Cloud APIs & Storage)   │
│                              │REST │                              │HTTP │                              │
└──────────────────────────────┘     └──────────────────────────────┘     └──────────────────────────────┘
```

### The 3 Core Client Components (Container 1)
To keep the main container clean and readable, the client is strictly represented by its 3 core functional components:
1. **Audio Ingest (`Microphone`):** Hardware capture of user speech.
2. **Document Viewport (`PDF Reader`):** Interactive reading context and programmatic citation scrolling.
3. **Audio Player (`Loudspeaker Output`):** In-memory WAV packager and playback engine.

*(Note: The underlying hardware audio state machine—CoreAudio category flipping, echo suppression, and the 150ms cooldown gate—is detailed as a dedicated deep-dive subsystem visual).*

---

## 2. User Flow 01: User Speaks into the Document
*Real-Time Audio Ingest & Sub-200ms Fast Transcription*

### The Narrative
The user taps the microphone and speaks naturally to the document (*"What was the primary efficacy rate in trial 2?"*). Instead of recording an audio file and uploading it after speech ends, the client streams uncompressed raw audio chunks in real time, displaying live interim words on the screen as the user speaks.

### Flow Architecture

```
[ USER ] ──(Speaks)──► [ iOS Client: Microphone ]
                              │
                              │ ws:// Binary PCM Stream (16kHz Int16 Mono)
                              ▼
                       [ FastAPI: WebSocket Session Gateway ]
                              │
                              │ PushAudioInputStream
                              ▼
                       [ Azure Cloud: Speech Services (STT) ]
                              │
                              │ Live Hypotheses (JSON)
                              ▼
[ USER ] ◄──(Sees Text)── [ iOS Client: Viewport ]
```

### Subsystem Breakdown by Container

| Container | Active Component | Role & Technical Invariant |
|---|---|---|
| **1. iOS Client** | **Audio Ingest (Microphone)** | • `expo-audio` running in `AVAudioSession: .record` category & `.measurement` mode.<br>• Captures raw 16kHz Int16 Mono PCM frames directly from hardware ADC. |
| **Network Pipe** | **WebSocket Gateway (`/ws/audio`)** | • Bidirectional binary transport streaming uncompressed audio chunks with sub-200ms latency. |
| **2. FastAPI Server** | **Voice Pipeline (`voice_pipeline.py`)** | • Asynchronous gateway wrapping Azure Speech SDK.<br>• Feeds incoming PCM byte stream into a `PushAudioInputStream`. |
| **3. External Services** | **Azure Speech Services (STT)** | • Real-time Speech-to-Text engine.<br>• Emits `Recognizing` (interim partial words) and `Recognized` (final transcript) events. |
| **Return Path** | **Client Event Bus** | • Server pushes `{"type": "TRANSCRIPTION", "text": "..."}` back down the WebSocket to render live text above the mic. |

### Visual Layout Specs for Canvas (Slide 01)
* **Left Callout:** Actor pill: `User Speaks: "What is the primary dose in trial 2?"` $\to$ points into Microphone.
* **Container 1 (iOS Client):** Hero asset `Microphone.svg` + `waveform.svg` with label:
  * Title: `Microphone Stream (iOS)`
  * Spec: `16kHz Int16 Mono PCM • expo-audio`
  * State: `AVAudioSession: .record Category`
* **Connecting Line ($\longrightarrow$):** Solid Blue (`#0071e3`), 2px width: `ws:// Binary PCM Stream (16kHz)`.
* **Container 2 (FastAPI Server):** Central gateway node:
  * Title: `WebSocket Session Gateway`
  * Engine: `voice_pipeline.py`
  * Role: `Async PushAudioInputStream Buffer`
* **Connecting Line ($\longrightarrow$):** Solid Blue (`#0071e3`), 2px width: `Azure Speech SDK Stream`.
* **Container 3 (External Services):** Hero asset `speech-services.svg` with label:
  * Title: `Azure Speech Services (STT)`
  * Spec: `Real-Time Fast Transcription`
  * Output: `Interim Hypotheses & Final Transcripts`
* **Return Line ($\longleftarrow$):** Dashed Slate (`#64748b`), 2px width: `JSON Live Hypotheses (TRANSCRIPTION)`.

---

## 3. User Flow 02: User Explores with Active Viewport Grounding
*Viewport-Aware Dynamic RAG & Dialogue Reasoning*

### The Narrative
The user is reading Page 14 of a 50-page technical paper and asks: *"Explain the second table on this page."* Rather than performing blind semantic search across all 50 pages, the client continuously informs the backend of the reader's active viewport. The server dynamically biases chunk retrieval to the visible page, grounds the LLM prompt, and streams a reasoned response with verified citations.

### Flow Architecture

```
[ USER ] ──(Views P.14)──► [ iOS Client: Document Viewport ]
                                      │
                                      │ ws:// {"type": "PAGE_SYNC", "page": 14}
                                      ▼
                               [ FastAPI: Dialogue Engine ]
                                      │
                       ┌──────────────┴──────────────┐
                       │ Query Context Chunks        │ Stream Grounded Prompt
                       ▼                             ▼
              [ Azure Cosmos DB ]          [ Azure AI Foundry (LLM) ]
              (document_pages P.14)        (gpt-4-1-mini Reasoning)
```

### Subsystem Breakdown by Container

| Container | Active Component | Role & Technical Invariant |
|---|---|---|
| **1. iOS Client** | **Document Viewport (PDF Reader)** | • Tracks scroll telemetry and active visible page index (`currentPage`).<br>• Transmits viewport coordinates to maintain server synchronization. |
| **Network Pipe** | **Control WebSocket (`ws://`)** | • Emits lightweight JSON viewport synchronization frames. |
| **2. FastAPI Server** | **Dialogue Engine (`dialogue_engine.py`)** | • Extracts user query from final transcript.<br>• Injects active page context (`page: 14`) as high-priority anchor in RAG prompt. |
| **3. External Services** | **Azure Cosmos DB (`cosmos_db.py`)** | • Queries `document_pages` collection for page 14 chunks + global cosine-similarity chunks. |
| **3. External Services** | **Azure AI Foundry / OpenAI** | • Executes `gpt-4-1-mini` completion with strict system prompt.<br>• Yields streaming text tokens containing bracketed citation anchors (e.g. `[p.14]`). |

### Visual Layout Specs for Canvas (Slide 02)
* **Left Callout:** Actor pill: `User Reading: Viewing Page 14 (Table 2)` $\to$ points into Document Viewport.
* **Container 1 (iOS Client):** Hero asset `Pdf-file.svg` with label:
  * Title: `Document Viewport (PDF Reader)`
  * Spec: `Active Reading Anchor (Page 14)`
  * State: `Scroll Telemetry Sync`
* **Connecting Line ($\longrightarrow$):** Solid Blue (`#0071e3`), 2px width: `ws:// Viewport Context Sync (Page 14)`.
* **Container 2 (FastAPI Server):** Reasoning hub:
  * Title: `Dialogue Engine & RAG Controller`
  * Engine: `dialogue_engine.py`
  * Role: `Dynamic Context Injection & Prompt Construction`
* **Connections to Container 3:**
  * To DB ($\longleftrightarrow$): Solid Slate line: `Cosmos DB: Fetch Page 14 Chunks`.
  * To LLM ($\longrightarrow$): Solid Blue line: `Grounded Prompt (Query + P.14 Chunks)`.
* **Container 3 (External Services):** Two clustered nodes:
  * Node A (`cosmos_db`): `Azure Cosmos DB (document_pages)`
  * Node B (`cognitive-services.svg`): `Azure AI Foundry (gpt-4-1-mini)`
    * Label: `Streaming Token Generation with [p.X] Citations`

---

## 4. User Flow 03: User Listens to Answer & Verifies Proof
*In-Stream Citation Splitting, Speech Synthesis & CoreAudio Playback*

### The Narrative
As the LLM generates tokens, the user hears a natural, clean spoken voice while watching the PDF document smoothly auto-scroll to the cited evidence. To eliminate awkward robot speech, the backend intercepts tokens mid-flight, splitting clean prose to speech synthesis while sending page navigation signals to the phone. The phone packages the audio in memory and safely flips its audio hardware without acoustic feedback.

### Flow Architecture

```
[ Azure AI Foundry (LLM) ]
          │
          │ Raw Token Stream with [p.14] markers
          ▼
[ FastAPI: Citation Splitter ] ──(In-Stream Regex: r'\[p\.(\d+)\]')
          │                                           │
          │ Branch A: Clean Spoken Text               │ Branch B: NAVIGATE_PAGE (p.14)
          ▼                                           ▼
[ Azure Speech Services (TTS) ]              [ iOS Client: Document Viewport ]
          │                                  (Auto-scrolls to Page 14 Proof)
          │ Raw PCM Chunks
          ▼
[ iOS Client: Audio Player ]
(RIFF Packager ──► .playback ──► Speaker ──► 150ms Cooldown Gate)
          │
          ▼
[ USER LISTENS & VERIFIES PROOF ]
```

### Subsystem Breakdown by Container

| Container | Active Component | Role & Technical Invariant |
|---|---|---|
| **2. FastAPI Server** | **Citation Splitter (`citation_splitter.py`)** | • In-stream regex state machine (`r'\[p\.(\d+)\]'`).<br>• Splits token stream into two independent channels:<br>&nbsp;&nbsp;1. **Voice Channel:** Strips brackets and emits clean prose.<br>&nbsp;&nbsp;2. **UI Control Channel:** Emits `{"type": "NAVIGATE_PAGE", "page": 14}`. |
| **3. External Services** | **Azure Speech Services (TTS)** | • Neural Text-to-Speech synthesis.<br>• Converts clean text into streaming raw Int16 PCM audio frames. |
| **Network Pipe** | **Multiplexed WebSocket** | • Downstream channel simultaneously carries binary PCM audio chunks and JSON navigation events. |
| **1. iOS Client** | **Document Viewport (PDF Reader)** | • Intercepts `NAVIGATE_PAGE` event and smoothly scrolls viewer to page 14.<br>• Renders visual citation chip on the UI. |
| **1. iOS Client** | **Audio Player (`PcmAudioPlayer`)** | • **In-Memory Packager:** Buffers incoming PCM chunks and prepends dynamic 44-byte RIFF/WAV header.<br>• **Category Flip:** Activates `AVAudioSession: .playback` (`playsInSilentMode: true`).<br>• **Loudspeaker Playback:** Feeds assembled WAV to native `AVPlayer`.<br>• **150ms Cooldown Gate:** Enforces silence after playback to prevent acoustic feedback before re-enabling mic. |

### Visual Layout Specs for Canvas (Slide 03)
* **Container 2 (FastAPI Server):** Entry node:
  * Title: `In-Stream Citation Splitter`
  * Engine: `citation_splitter.py (Regex State Machine)`
  * Action: `Forks Raw Token Stream into 2 Paths`
* **Fork Path A ($\longrightarrow$ Container 3):**
  * Line: Solid Blue (`#0071e3`) $\to$ `Clean Text Stream (No Brackets)`.
  * Node: `Azure Speech Services (TTS)` (`speech-services.svg`).
  * From TTS ($\longrightarrow$ Container 1 Audio Player): `Raw Int16 PCM Chunks`.
* **Fork Path B ($\longleftarrow$ Container 1 Document Viewport):**
  * Line: Dashed Green (`#10b981`) $\to$ `JSON: {"type": "NAVIGATE_PAGE", "page": 14}`.
  * Node: `Document Viewport (PDF Reader)` (`Pdf-file.svg`) with label `Auto-Scrolls to Cited Proof`.
* **Container 1 (iOS Client Audio Player):** Hero asset `Speaker 3D Box` with label:
  * Title: `Loudspeaker Playback (iOS)`
  * Engine: `PcmAudioPlayer (In-Memory WAV Packager)`
  * System State: `AVAudioSession: .playback Category`
* **Echo Protection Loop:** Dashed Amber arrow from Speaker looping back to Microphone:
  * Label: `150ms Cooldown Gate (Prevents Echo Feedback)`

---

## 5. Dedicated Subsystem Visual: Native CoreAudio Half-Duplex State Machine
*(Spin-off deep dive for the technical mobile architecture)*

For engineering deep dives, this dedicated visual explains how VoiceQuery navigates iOS audio hardware limitations:

```
┌────────────────────────────────────────────────────────────────────────┐
│               COREAUDIO HARDWARE LIFECYCLE & TEARDOWN                  │
│                                                                        │
│   [ Microphone Stream ] ──► [ AVAudioSession: .record Category ]       │
│            ▲                                  │                        │
│            │ (150ms Cooldown)                 ▼                        │
│            │                    [ Half-Duplex Echo Gate ]              │
│            │                 (BOT_STARTED_SPEAKING mutes mic)          │
│            │                                  │                        │
│            │                                  ▼                        │
│   [ Loudspeaker Playback ] ◄── [ PcmAudioPlayer WAV Packager ]         │
│   (AVAudioSession: .playback)  (Prepend 44-byte RIFF Header in RAM)    │
└────────────────────────────────────────────────────────────────────────┘
```

### Key Engineering Invariants Explained
1. **Category Conflict:** iOS cannot simultaneously run low-latency measurement recording and loudspeaker playback without severe attenuation or hardware exceptions.
2. **In-Memory Packaging:** Rather than streaming audio to temporary disk files, `PcmAudioPlayer` dynamically synthesizes a standard 44-byte RIFF/WAV header in RAM and feeds it directly to native `AVPlayer`.
3. **150ms Cooldown Buffer:** iOS throws `AVAudioSessionErrorCodeCannotInterruptOthers` if the mic engine is re-armed before the speaker's hardware audio unit has finished detaching. A deterministic 150ms cooldown window guarantees zero hardware crash and zero acoustic echo feedback.

---

### Summary Matrix of Carousel Assets & Flows

| Flow / Slide | Primary Actor Action | Client Component | Server Engine | Cloud Service | Core Engineering Takeaway |
|---|---|---|---|---|---|
| **01: Ingest & STT** | User speaks to phone | Microphone Ingest | `voice_pipeline.py` | Azure Speech (STT) | Sub-200ms uncompressed PCM WebSocket streaming |
| **02: Viewport RAG** | User queries active page | Document Viewport | `dialogue_engine.py` | Cosmos DB + GPT-4o-mini | Viewport-aware dynamic RAG retrieval |
| **03: Citation & Audio** | User listens & verifies proof | Audio Player (Speaker) | `citation_splitter.py` | Azure Speech (TTS) | In-stream citation parsing & CoreAudio cooldown gate |
