"""
Real-Time Voice Pipeline for VoiceQuery.

Orchestrates Pipecat's streaming pipeline:
- Ingests 16kHz Int16 Mono PCM audio over WebSocket (/ws/session/{doc_id}).
- Silero VAD + Azure Speech STT for voice transcription.
- OpenAILLMService (Azure AI Foundry endpoint) for document Q&A reasoning.
- CitationSplitter for live page citation detection and client navigation.
- Azure Speech TTS for audio synthesis back to the mobile client.
- VoiceQueryFrameSerializer multiplexes binary PCM frames and JSON control frames.

See docs/architecture/voice-pipeline.md for full specification.
"""

import asyncio
import contextlib
import json
import re
import time
import uuid
from collections.abc import Awaitable, Callable

from fastapi import WebSocket
from loguru import logger
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import (
    CancelFrame,
    EndFrame,
    ErrorFrame,
    Frame,
    InputTransportMessageFrame,
    InterruptionFrame,
    LLMFullResponseEndFrame,
    LLMUpdateSettingsFrame,
    OutputTransportMessageFrame,
    TTSStartedFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response import LLMFullResponseAggregator
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.azure.stt import AzureSTTService
from pipecat.services.azure.tts import AzureTTSService
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.transcriptions.language import Language
from pipecat.transports.websocket.fastapi import (
    FastAPIWebsocketOutputTransport,
    FastAPIWebsocketParams,
    FastAPIWebsocketTransport,
)
from pipecat.workers.runner import WorkerRunner
from starlette.websockets import WebSocketState

import config
from citation_splitter import CitationSplitterProcessor
from cosmos_db import get_document_cosmos, save_interaction_cosmos
from dialogue_engine import SPEECH_SYSTEM_PROMPT, retrieve_relevant_document_text
from serializer import VoiceQueryFrameSerializer


def _preview(text: str, limit: int = 90) -> str:
    """Collapse whitespace to a single line and truncate for clean terminal logs."""
    cleaned = " ".join(text.split())
    if len(cleaned) <= limit:
        return cleaned
    return f"{cleaned[: limit - 3].rstrip()}..."


class LineRateFastAPIWebsocketOutputTransport(FastAPIWebsocketOutputTransport):
    async def _write_audio_sleep(self):
        # Do not sleep to artificially pace audio playback.
        # Stream audio chunks at line-rate so the mobile client receives the speech buffer immediately.
        pass


class LineRateFastAPIWebsocketTransport(FastAPIWebsocketTransport):
    def __init__(self, websocket: WebSocket, params: FastAPIWebsocketParams, **kwargs):
        super().__init__(websocket, params, **kwargs)
        self._output = LineRateFastAPIWebsocketOutputTransport(
            self, self._client, self._params, name=self._output_name
        )


class ControlMessageProcessor(FrameProcessor):
    """
    Handles bidirectional control events from the mobile client:
    - SET_READING_POSITION: Dynamically updates active page context & RAG system prompt.
    - INTERRUPT: Instantly broadcasts InterruptionFrame to cancel active speech/generation.
    """

    def __init__(self, on_page_change: Callable[[int], Awaitable[None]]):
        super().__init__()
        self._on_page_change = on_page_change

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)

        if isinstance(frame, InputTransportMessageFrame):
            msg = frame.message
            if isinstance(msg, dict):
                msg_type = msg.get("type")
                if msg_type == "SET_READING_POSITION":
                    page = msg.get("page")
                    if isinstance(page, int) and page > 0:
                        await self._on_page_change(page)
                    return
                if msg_type == "INTERRUPT":
                    logger.info("[Pipecat] Turn control -> INTERRUPT")
                    await self.broadcast_interruption()
                    return

        await self.push_frame(frame, direction)


class SpeechBoundaryNotifier(FrameProcessor):
    """
    Tracks assistant turns across LLM processing and multi-sentence TTS synthesis.
    Emits BOT_STARTED_SPEAKING on the first TTS audio of a turn,
    and BOT_STOPPED_SPEAKING only when all sentences of the turn have finished
    (or if an in-flight processing turn aborts via ErrorFrame before speech begins).
    """

    def __init__(self, get_turn_start: Callable[[], float | None] | None = None):
        super().__init__()
        self._is_turn_speaking = False
        self._is_turn_processing = False
        self._get_turn_start = get_turn_start

    def mark_turn_processing(self):
        self._is_turn_processing = True

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)

        if isinstance(frame, TTSStartedFrame):
            if not self._is_turn_speaking:
                self._is_turn_speaking = True
                turn_start = self._get_turn_start() if self._get_turn_start else None
                ttfa_suffix = (
                    f" ({time.perf_counter() - turn_start:.2f}s)"
                    if turn_start is not None
                    else ""
                )
                logger.info(f"[Azure TTS] Jenny speaking{ttfa_suffix} -> BOT_STARTED_SPEAKING")
                await self.push_frame(
                    OutputTransportMessageFrame(message={"type": "BOT_STARTED_SPEAKING"}),
                    direction,
                )
        elif isinstance(frame, (LLMFullResponseEndFrame, EndFrame)) and (
            self._is_turn_speaking or self._is_turn_processing
        ):
            self._is_turn_speaking = False
            self._is_turn_processing = False
            logger.info("[Pipecat] Turn complete -> BOT_STOPPED_SPEAKING")
            await self.push_frame(
                OutputTransportMessageFrame(message={"type": "BOT_STOPPED_SPEAKING"}),
                direction,
            )
        elif isinstance(frame, (InterruptionFrame, CancelFrame, ErrorFrame)) and (
            self._is_turn_speaking or self._is_turn_processing
        ):
            was_processing_only = self._is_turn_processing and not self._is_turn_speaking
            self._is_turn_speaking = False
            self._is_turn_processing = False
            logger.info(
                f"[Pipecat] Turn interrupted -> {type(frame).__name__}"
            )
            if isinstance(frame, ErrorFrame) and was_processing_only:
                await self.push_frame(
                    OutputTransportMessageFrame(message={"type": "BOT_STOPPED_SPEAKING"}),
                    direction,
                )

        await self.push_frame(frame, direction)


async def run_voice_session(websocket: WebSocket, doc_id: str, initial_page: int = 1):
    """
    Orchestrates the real-time bidirectional voice loop for VoiceQuery.
    Streams 16kHz audio from the mobile client, executes VAD, STT, LLM reasoning,
    citation tag splitting, and TTS synthesis with zero client-side WebRTC bloat.
    """
    await websocket.accept()

    # 1. Fetch document context from Cosmos DB (non-blocking threadpool read)
    doc = await asyncio.to_thread(get_document_cosmos, doc_id)
    if not doc:
        logger.warning(f"[Cosmos DB] Document {doc_id} not found")
        with contextlib.suppress(Exception):
            await websocket.send_text(
                json.dumps({"type": "ERROR", "message": f"Document {doc_id} not found"})
            )
            await websocket.close()
        return

    title = doc.get("title", doc.get("name", "Document"))
    page_count = doc.get("page_count", 1)
    current_reading_page = max(1, min(initial_page, page_count))
    structure_index = doc.get("structure_index", f"Pages 1 to {page_count}")

    logger.info(f'[Pipecat] Connected ({page_count}p, page {current_reading_page}): "{title}"')

    # 2. Build initial RAG context (non-blocking) & VAD analyzer
    doc_text = await asyncio.to_thread(
        retrieve_relevant_document_text, doc_id, page_count, current_reading_page
    )
    reading_hint = f"User is currently reading: Page {current_reading_page} of {page_count}."
    system_content = SPEECH_SYSTEM_PROMPT.format(
        title=title,
        page_count=page_count,
        primary_page=current_reading_page,
        reading_position_hint=reading_hint,
        structure_index=structure_index,
        document_text=doc_text,
    )

    vad = SileroVADAnalyzer()
    context = LLMContext(messages=[])
    context_aggregator = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(vad_analyzer=vad),
    )

    control_processor: ControlMessageProcessor

    # Dynamic reading position sync from client (non-blocking)
    async def update_reading_page(new_page: int):
        nonlocal current_reading_page
        clamped_page = max(1, min(new_page, page_count))
        if clamped_page == current_reading_page:
            return
        current_reading_page = clamped_page
        logger.info(
            f"[Pipecat] Context synced: Page {current_reading_page}/{page_count}"
        )
        new_doc_text = await asyncio.to_thread(
            retrieve_relevant_document_text, doc_id, page_count, current_reading_page
        )
        new_hint = f"User is currently reading: Page {current_reading_page} of {page_count}."
        new_system_content = SPEECH_SYSTEM_PROMPT.format(
            title=title,
            page_count=page_count,
            primary_page=current_reading_page,
            reading_position_hint=new_hint,
            structure_index=structure_index,
            document_text=new_doc_text,
        )
        await control_processor.push_frame(
            LLMUpdateSettingsFrame(
                delta=OpenAILLMService.Settings(system_instruction=new_system_content)
            ),
            FrameDirection.DOWNSTREAM,
        )

    control_processor = ControlMessageProcessor(on_page_change=update_reading_page)

    # 3. Setup WebSocket transport
    transport = LineRateFastAPIWebsocketTransport(
        websocket=websocket,
        params=FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_in_sample_rate=16000,
            audio_in_channels=1,
            audio_out_enabled=True,
            audio_out_sample_rate=16000,
            audio_out_channels=1,
            add_wav_header=False,
            serializer=VoiceQueryFrameSerializer(),
        ),
    )

    # 4. Initialize AI services
    stt = AzureSTTService(
        api_key=config.AZURE_SPEECH_KEY,
        region=config.AZURE_SPEECH_REGION,
        language=Language.EN_US,
    )

    llm = OpenAILLMService(
        api_key=config.AZURE_AI_KEY,
        base_url=config.AZURE_AI_ENDPOINT,
        settings=OpenAILLMService.Settings(
            model=config.AZURE_AI_MODEL,
            system_instruction=system_content,
            max_tokens=180,
            temperature=0.3,
        ),
    )

    tts = AzureTTSService(
        api_key=config.AZURE_SPEECH_KEY,
        region=config.AZURE_SPEECH_REGION,
        sample_rate=16000,
        settings=AzureTTSService.Settings(
            voice="en-US-JennyNeural",
            style="chat",
        ),
    )

    # 5. Citation splitter with out-of-band JSON dispatch to client
    last_cited_page = current_reading_page

    async def on_citation_detected(page_num: int):
        nonlocal last_cited_page
        last_cited_page = page_num
        logger.info(f"[Pipecat] Citation [page{page_num}] -> NAVIGATE_PAGE")

    citation_splitter = CitationSplitterProcessor(on_citation=on_citation_detected)

    # 6. Response aggregator for persistence to Cosmos DB
    response_aggregator = LLMFullResponseAggregator()

    @response_aggregator.event_handler("on_completion")
    async def on_completion(agg, completion: str, completed: bool):
        if not completed or not completion.strip():
            return
        try:
            # Fallback primary page detection from full completion
            page_match = re.search(
                r"\[(?:PAGE|PRIMARY_PAGE):?\s*(\d+)\]", completion, re.IGNORECASE
            )
            primary_page = int(page_match.group(1)) if page_match else last_cited_page

            # Strip leading [PAGE: <number>] tag if present in raw completion
            clean_text = re.sub(
                r"^\[(?:PAGE|PRIMARY_PAGE):?\s*\d+\]\s*", "", completion.strip(), flags=re.IGNORECASE
            )

            # Send assistant transcription to client for the Spoken Answer Card via Pipecat transport queue
            await transport.output().send_message(
                OutputTransportMessageFrame(
                    message={
                        "type": "TRANSCRIPTION",
                        "role": "assistant",
                        "text": clean_text,
                        "primary_page": primary_page,
                    }
                )
            )

            interaction_id = f"int_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
            now = time.time()
            record = {
                "id": interaction_id,
                "document_id": doc_id,
                "type": "qa",
                "status": "completed",
                "ai_response_text": clean_text,
                "citations": [{"page": primary_page}],
                "context": {"current_page": current_reading_page},
                "created_at": now,
                "updated_at": now,
            }
            # Persist interaction to Cosmos DB asynchronously without blocking event loop
            await asyncio.to_thread(save_interaction_cosmos, record)
            logger.info(f'[Cosmos DB] Saved [page{primary_page}]: "{_preview(clean_text, 56)}"')
        except Exception as err:
            logger.error(f"[Cosmos DB] Failed to persist interaction: {err}")

    # 7. Conversational history pruner to keep context window lean and fast
    @context_aggregator.assistant().event_handler("on_assistant_turn_stopped")
    async def on_assistant_turn_stopped(agg, message):
        # Prune conversation history to prevent unbounded token accumulation.
        # System prompt lives on LLMSettings, so keep only the last 6 messages (3 conversational turns).
        if len(context.messages) > 6:
            context.set_messages(list(context.messages[-6:]))
            logger.info("[Pipecat] Pruned context history (kept last 6 messages)")

    # 8. Assemble Pipeline
    turn_start_ts: float | None = None
    speech_notifier = SpeechBoundaryNotifier(get_turn_start=lambda: turn_start_ts)

    @context_aggregator.user().event_handler("on_user_turn_message_added")
    async def on_user_turn_message_added(agg, message):
        nonlocal turn_start_ts
        turn_start_ts = time.perf_counter()
        speech_notifier.mark_turn_processing()
        user_text = getattr(message, "content", "") or ""
        if user_text:
            logger.info(f'[Azure STT] Transcribed: "{_preview(user_text, 100)}"')
        logger.info(f"[OpenAI] Generating ({config.AZURE_AI_MODEL}) -> BOT_PROCESSING")
        await transport.output().send_message(
            OutputTransportMessageFrame(message={"type": "BOT_PROCESSING"})
        )

    pipeline = Pipeline(
        [
            transport.input(),
            control_processor,
            stt,
            context_aggregator.user(),
            llm,
            response_aggregator,
            citation_splitter,
            tts,
            speech_notifier,
            transport.output(),
            context_aggregator.assistant(),
        ]
    )

    worker = PipelineWorker(
        pipeline,
        enable_rtvi=False,
        params=PipelineParams(audio_in_sample_rate=16000, audio_out_sample_rate=16000),
    )

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)

    # 9. Clean transport disconnect listener to immediately stop runner and release resources
    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(trans, ws):
        logger.info("[Pipecat] Client disconnected -> STOP_PIPELINE")
        await runner.cancel(reason="client disconnected")

    # Send initial session ready event to client
    await websocket.send_text(
        json.dumps(
            {
                "type": "SESSION_READY",
                "doc_id": doc_id,
                "title": title,
                "page_count": page_count,
                "active_page": current_reading_page,
            }
        )
    )

    try:
        await runner.run()
    except asyncio.CancelledError:
        logger.info("[Pipecat] Session runner -> CANCELLED")
    except Exception as e:
        logger.error(f"[Pipecat] Pipeline execution error: {e}")
    finally:
        logger.info(f"[Pipecat] Session ended: {doc_id}")
        with contextlib.suppress(Exception):
            await runner.cancel(reason="session ended")
        if websocket.client_state == WebSocketState.CONNECTED:
            with contextlib.suppress(Exception):
                await websocket.close()
