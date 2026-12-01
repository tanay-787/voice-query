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
                    logger.info("[VoiceSession] Client requested interruption.")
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

    def __init__(self):
        super().__init__()
        self._is_turn_speaking = False
        self._is_turn_processing = False

    def mark_turn_processing(self):
        self._is_turn_processing = True

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)

        if isinstance(frame, TTSStartedFrame):
            if not self._is_turn_speaking:
                self._is_turn_speaking = True
                logger.info("[VoiceSession] Assistant turn started -> notifying mobile client.")
                await self.push_frame(
                    OutputTransportMessageFrame(message={"type": "BOT_STARTED_SPEAKING"}),
                    direction,
                )
        elif isinstance(frame, (LLMFullResponseEndFrame, EndFrame)) and (
            self._is_turn_speaking or self._is_turn_processing
        ):
            self._is_turn_speaking = False
            self._is_turn_processing = False
            logger.info("[VoiceSession] Assistant turn completed -> notifying mobile client.")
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
                f"[VoiceSession] Assistant turn cancelled/interrupted ({type(frame).__name__})."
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
        logger.warning(f"[VoiceSession] Document {doc_id} not found in Cosmos DB.")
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

    logger.info(f"[VoiceSession] Connected: doc_id={doc_id}, title='{title}', pages={page_count}")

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
    context = LLMContext(messages=[{"role": "system", "content": system_content}])
    context_aggregator = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(vad_analyzer=vad),
    )

    # Dynamic reading position sync from client (non-blocking)
    async def update_reading_page(new_page: int):
        nonlocal current_reading_page
        current_reading_page = max(1, min(new_page, page_count))
        logger.info(
            f"[VoiceSession] Reading position synced to Page {current_reading_page}/{page_count}"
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
        if (
            context.messages
            and isinstance(context.messages[0], dict)
            and context.messages[0].get("role") == "system"
        ):
            context.messages[0]["content"] = new_system_content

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
            max_tokens=180,
            temperature=0.3,
        ),
    )

    tts = AzureTTSService(
        api_key=config.AZURE_SPEECH_KEY,
        region=config.AZURE_SPEECH_REGION,
        sample_rate=16000,
        settings=AzureTTSService.Settings(voice="en-US-JennyNeural"),
    )

    # 5. Citation splitter with out-of-band JSON dispatch to client
    last_cited_page = current_reading_page

    async def on_citation_detected(page_num: int):
        nonlocal last_cited_page
        last_cited_page = page_num
        logger.info(
            f"[VoiceSession] Citation detected: Page {page_num} -> navigating client viewer."
        )

    citation_splitter = CitationSplitterProcessor(on_citation=on_citation_detected)

    # 6. Response aggregator for persistence to Cosmos DB
    response_aggregator = LLMFullResponseAggregator()

    @response_aggregator.event_handler("on_completion")
    async def on_completion(agg, completion: str, completed: bool):
        if not completed or not completion.strip():
            return
        logger.info(f"[VoiceSession] Turn completed. Persisting interaction for {doc_id}...")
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
        except Exception as err:
            logger.error(f"[VoiceSession] Failed to persist interaction: {err}")

    # 7. Conversational history pruner to keep context window lean and fast
    @context_aggregator.assistant().event_handler("on_assistant_turn_stopped")
    async def on_assistant_turn_stopped(agg, message):
        # Prune conversation history to prevent unbounded token accumulation.
        # Preserve system prompt at messages[0] and keep the last 6 messages (3 conversational turns).
        if len(context.messages) > 7:
            system_msg = context.messages[0]
            recent_msgs = context.messages[-6:]
            context.set_messages([system_msg, *recent_msgs])
            logger.info(
                f"[VoiceSession] Pruned context history: kept system prompt + last {len(recent_msgs)} messages."
            )

    # 8. Assemble Pipeline
    speech_notifier = SpeechBoundaryNotifier()

    @context_aggregator.user().event_handler("on_user_turn_message_added")
    async def on_user_turn_message_added(agg, message):
        speech_notifier.mark_turn_processing()
        logger.info("[VoiceSession] User turn committed -> notifying mobile client (BOT_PROCESSING).")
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
        params=PipelineParams(audio_in_sample_rate=16000, audio_out_sample_rate=16000),
    )

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)

    # 9. Clean transport disconnect listener to immediately stop runner and release resources
    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(trans, ws):
        logger.info(f"[VoiceSession] Client disconnected for doc_id={doc_id} -> stopping pipeline runner.")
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
        logger.info(f"[VoiceSession] Session runner cancelled for doc_id={doc_id}")
    except Exception as e:
        logger.error(f"[VoiceSession] Pipeline execution error: {e}")
    finally:
        logger.info(f"[VoiceSession] Session ended for doc_id={doc_id}")
        with contextlib.suppress(Exception):
            await runner.cancel(reason="session ended")
        if websocket.client_state == WebSocketState.CONNECTED:
            with contextlib.suppress(Exception):
                await websocket.close()
