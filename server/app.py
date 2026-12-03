import asyncio
import concurrent.futures
import contextlib
import copy
import hashlib
import json
import os
import re
import sys
import threading
import time
import traceback
import uuid
from typing import Annotated, Any

from loguru import logger

_RESET = "\033[0m"
_DIM = "\033[2m"
_GREEN = "\033[32m"
_CYAN = "\033[36m"
_BOLD = "\033[1m"
_YELLOW_BOLD = "\033[1;33m"
_RED_BOLD = "\033[1;31m"
_LOG_PARTS_RE = re.compile(r"^(\[[^\]]+\])\s+(.+?)(?:(\s+->\s+|:\s+)(.+))?$")


def _colorize_log(record: dict[str, Any]) -> str:
    msg = str(record["message"])
    level_no = record["level"].no

    if level_no >= 40:
        return f"{_RED_BOLD}{msg}{_RESET}"
    if level_no == 30:
        return f"{_YELLOW_BOLD}{msg}{_RESET}"
    if msg.startswith("ᓚ"):
        return f"{_CYAN}{msg}{_RESET}"

    match = _LOG_PARTS_RE.match(msg)
    if not match:
        return f"{_BOLD}{msg}{_RESET}"

    service, operation, sep, target = match.groups()
    line = f"{_GREEN}{service}{_RESET} {_CYAN}{operation}{_RESET}"
    if sep and target:
        if sep.startswith(":"):
            line += f"{_DIM}:{_RESET} {_BOLD}{target}{_RESET}"
        else:
            line += f" {_DIM}->{_RESET} {_BOLD}{target}{_RESET}"
    return line


def _log_format(record: dict[str, Any]) -> str:
    record["extra"]["line"] = _colorize_log(record)
    return "{extra[line]}\n"


def _log_filter(record: dict[str, Any]) -> bool:
    return "updated settings fields:" not in str(record["message"])


logger.remove()
logger.add(
    sys.stderr,
    format=_log_format,
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    filter=_log_filter,
    colorize=True,
)

from fastapi import (
    BackgroundTasks,
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from config import AZURE_AI_MODEL, DEBUG, PORT
from cosmos_db import (
    count_documents_by_hash_cosmos,
    get_briefing_interaction_cosmos,
    save_document_cosmos,
    save_interaction_cosmos,
)
from dialogue_engine import stream_speech_answer
from document_engine import (
    build_fallback_briefing,
    calculate_sha256,
    clone_document_content,
    delete_document,
    extract_pdf_pages,
    extract_url_content,
    generate_document_briefing,
    get_document,
    get_document_by_hash,
    get_document_interactions,
    get_document_pages,
    save_document_and_pages,
    synthesize_briefing_audio,
)
from storage import (
    delete_briefing_blob,
    delete_document_blob,
    find_briefing_blob_ext,
    generate_briefing_sas_url,
    generate_sas_url,
    get_document_blob_url,
    infer_briefing_audio_ext,
    upload_briefing_blob,
    upload_document_blob,
)
from voice_pipeline import run_voice_session

@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    global _main_loop
    _main_loop = asyncio.get_running_loop()
    yield


app = FastAPI(
    title="VoiceQuery Intelligence Backend",
    description="Spoken Document Intelligence API powered by Azure AI Foundry, Cosmos DB, and Blob Storage.",
    version="1.0.0",
    lifespan=lifespan,
)

# Enable standard CORS for mobile and web client access
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ==========================================
# Dual-Compatible Exception Handlers
# (Ensures both {"error": ...} and {"detail": ...} work)
# ==========================================


@app.exception_handler(HTTPException)
def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code, content={"error": exc.detail, "detail": exc.detail}
    )


@app.exception_handler(RequestValidationError)
def validation_exception_handler(request: Request, exc: RequestValidationError):
    error_msg = "; ".join([f"{err['loc'][-1]}: {err['msg']}" for err in exc.errors()])
    return JSONResponse(
        status_code=getattr(
            status,
            "HTTP_422_UNPROCESSABLE_CONTENT",
            getattr(status, "HTTP_422_UNPROCESSABLE_ENTITY", 422),
        ),
        content={"error": error_msg, "detail": exc.errors()},
    )


# ==========================================
# Pydantic Request Models (V2 with Rust-backed trimming)
# ==========================================


class ChatContext(BaseModel):
    model_config = ConfigDict(extra="ignore")
    current_page: int = Field(default=1, ge=1, description="1-indexed current viewing page")


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    document_id: str | None = Field(default=None, description="Canonical document ID")
    doc_id: str | None = Field(default=None, description="Legacy doc ID alias")
    question: str | None = Field(default=None, description="Spoken or typed question")
    query: str | None = Field(default=None, description="Legacy query alias")
    conversation_history: list[dict[str, Any]] = Field(
        default_factory=list, description="Prior conversation turns"
    )
    context: ChatContext | None = Field(default=None, description="Reading context")
    interaction_id: str | None = Field(
        default=None, description="Client-generated interaction turn ID"
    )

    @property
    def resolved_doc_id(self) -> str | None:
        return self.document_id or self.doc_id

    @property
    def resolved_question(self) -> str:
        return self.question or self.query or ""


class UrlIngestRequest(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    url: str = Field(..., min_length=1, description="Public web page URL to ingest")
    id: str | None = Field(default=None, description="Client canonical document ID")
    client_doc_id: str | None = Field(
        default=None, description="Alternative client document ID parameter"
    )

    @property
    def resolved_id(self) -> str | None:
        return self.id or self.client_doc_id


# ==========================================
# Endpoints
# ==========================================


@app.get("/api/health")
def health():
    return {
        "status": "healthy",
        "service": "VoiceQuery Intelligence Backend (FastAPI)",
        "model": "gpt-4-1-mini",
        "provider": "Azure AI Foundry",
        "storage": "Azure Blob Storage (voicequerystorage)",
        "database": "Azure Cosmos DB (voicequery-db / voicequery)",
        "containers": ["documents", "document_pages", "interactions"],
    }


_briefing_events: dict[str, asyncio.Event] = {}
_main_loop: asyncio.AbstractEventLoop | None = None
_briefing_executor = concurrent.futures.ThreadPoolExecutor(max_workers=6)


def _signal_briefing_ready(doc_id: str):
    event = _briefing_events.get(doc_id)
    if event:
        if _main_loop and _main_loop.is_running():
            _main_loop.call_soon_threadsafe(event.set)
        else:
            event.set()


def async_enhance_document_briefing(
    doc_id: str,
    filename: str,
    full_text: str,
    pages: list[dict] | None = None,
    persisted_event: threading.Event | None = None,
    aborted_event: threading.Event | None = None,
):
    """
    Runs LLM streaming briefing extraction in parallel with PDF ingestion and overlaps
    Azure TTS synthesis + Blob upload as soon as 'spoken_briefing' finishes streaming.
    Waits on persisted_event before committing Cosmos DB so initial ingestion never overwrites it.
    """
    task_t0 = time.perf_counter()
    audio_future: concurrent.futures.Future[str | None] | None = None
    audio_started_lock = threading.Lock()
    audio_url: str | None = None

    def _synthesize_and_upload_audio(script: str) -> str | None:
        if aborted_event and aborted_event.is_set():
            return None
        try:
            tts_t0 = time.perf_counter()
            audio_bytes = synthesize_briefing_audio(script)
            tts_s = time.perf_counter() - tts_t0
            logger.info(
                f"[Azure TTS] Synthesized briefing ({tts_s:.2f}s) -> {len(audio_bytes) // 1024} KB"
            )
            if aborted_event and aborted_event.is_set():
                return None
            blob_t0 = time.perf_counter()
            upload_briefing_blob(doc_id, audio_bytes, ext="mp3")
            url = generate_briefing_sas_url(doc_id, ext="mp3")
            blob_s = time.perf_counter() - blob_t0
            logger.info(
                f"[Azure Blob] Uploaded briefing audio ({blob_s:.2f}s) -> {doc_id}"
            )
            return url
        except Exception as audio_err:
            logger.warning(f"[Azure TTS] Briefing synthesis failed: {audio_err}")
            return None

    def _on_spoken_ready(script: str):
        nonlocal audio_future
        with audio_started_lock:
            if audio_future is None and script and not (aborted_event and aborted_event.is_set()):
                logger.info(f"[Azure TTS] Early stream overlap started -> {doc_id}")
                audio_future = _briefing_executor.submit(_synthesize_and_upload_audio, script)

    try:
        logger.info(f"[OpenAI] Generating briefing ({AZURE_AI_MODEL}) -> {doc_id}")
        if not pages:
            pages = get_document_pages(doc_id)

        llm_t0 = time.perf_counter()
        briefing = generate_document_briefing(
            filename,
            full_text,
            pages=pages,
            on_spoken_ready=_on_spoken_ready,
        )
        llm_s = time.perf_counter() - llm_t0

        citations = []
        for item in briefing.get("key_takeaways", []):
            if isinstance(item, dict) and "page" in item:
                citations.append({"page": item["page"]})

        spoken_script = briefing.get("spoken_briefing", "")
        logger.info(
            f"[OpenAI] Briefing JSON ready ({llm_s:.2f}s) -> {len(spoken_script)} chars, {len(citations)} citations"
        )

        # Ensure audio started if fallback briefing bypassed stream callback
        if spoken_script:
            _on_spoken_ready(spoken_script)
        if audio_future is not None:
            audio_url = audio_future.result()

        # Guarantee initial save_document_and_pages finished before saving 'completed'
        if persisted_event is not None:
            persisted_event.wait(timeout=30.0)
        if aborted_event and aborted_event.is_set():
            logger.warning(f"[FastAPI] Briefing worker aborted after upload failure -> {doc_id}")
            return

        cosmos_t0 = time.perf_counter()
        now = time.time()
        enhanced_interaction = {
            "id": f"int_{doc_id}_briefing",
            "document_id": doc_id,
            "type": "briefing",
            "status": "completed",
            "user_query": None,
            "ai_response_text": spoken_script,
            "spoken_briefing": spoken_script,
            "audio_url": audio_url,
            "overview": briefing.get("overview", ""),
            "key_takeaways": briefing.get("key_takeaways", []),
            "definitions": briefing.get("definitions", []),
            "citations": citations,
            "created_at": now,
            "updated_at": now,
        }

        if briefing.get("title") and briefing["title"] != filename:
            def _update_title():
                doc = get_document(doc_id)
                if doc:
                    doc["name"] = briefing["title"]
                    doc["updated_at"] = now
                    save_document_cosmos(doc)

            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                f_int = pool.submit(save_interaction_cosmos, enhanced_interaction)
                f_doc = pool.submit(_update_title)
                f_int.result()
                f_doc.result()
        else:
            save_interaction_cosmos(enhanced_interaction)

        cosmos_s = time.perf_counter() - cosmos_t0
        logger.info(f"[Cosmos DB] Saved briefing ({cosmos_s:.2f}s) -> {doc_id}")
    except Exception as e:
        logger.error(f"[FastAPI] Briefing background task failed for {doc_id}: {e}")
    finally:
        if aborted_event and aborted_event.is_set():
            with contextlib.suppress(Exception):
                delete_briefing_blob(doc_id)
        else:
            total_s = time.perf_counter() - task_t0
            logger.info(f"[FastAPI] Briefing ready ({total_s:.2f}s) -> {doc_id}")
        _signal_briefing_ready(doc_id)


@app.get("/api/documents/{doc_id}/briefing")
async def get_document_briefing_endpoint(doc_id: str, wait: int = 0):
    """
    Retrieves the executive briefing for a document.
    If wait > 0 and the briefing is still generating, holds the request
    (long polling up to `wait` seconds) until generation finishes.
    """
    poll_t0 = time.perf_counter()

    async def _ensure_briefing_audio(briefing_item: dict) -> dict:
        if not briefing_item.get("spoken_briefing") and briefing_item.get("ai_response_text"):
            briefing_item["spoken_briefing"] = briefing_item["ai_response_text"]

        # audio_url is only persisted after upload_briefing_blob succeeds; refresh SAS locally
        # (0ms HMAC signing) and reserve the Azure Blob HEAD check strictly as a recovery fallback.
        existing_url = briefing_item.get("audio_url")
        if existing_url:
            ext = infer_briefing_audio_ext(existing_url)
            with contextlib.suppress(Exception):
                briefing_item["audio_url"] = generate_briefing_sas_url(doc_id, ext=ext)
            return briefing_item

        audio_ext = await asyncio.to_thread(find_briefing_blob_ext, doc_id)
        if not audio_ext and briefing_item.get("ai_response_text"):
            try:
                tts_t0 = time.perf_counter()
                audio_bytes = await asyncio.to_thread(
                    synthesize_briefing_audio, briefing_item["ai_response_text"]
                )
                await asyncio.to_thread(upload_briefing_blob, doc_id, audio_bytes, "mp3")
                logger.info(
                    f"[Azure TTS] On-demand briefing audio ({time.perf_counter() - tts_t0:.2f}s) -> {doc_id}"
                )
                audio_ext = "mp3"
            except Exception as synth_err:
                logger.warning(f"[Azure TTS] On-demand briefing synthesis failed for {doc_id}: {synth_err}")

        if audio_ext:
            with contextlib.suppress(Exception):
                briefing_item["audio_url"] = generate_briefing_sas_url(doc_id, ext=audio_ext)
        return briefing_item

    existing = await asyncio.to_thread(get_briefing_interaction_cosmos, doc_id)
    if existing and existing.get("status") == "completed":
        logger.info(
            f"[FastAPI] Briefing cache hit ({time.perf_counter() - poll_t0:.2f}s) -> {doc_id}"
        )
        return await _ensure_briefing_audio(existing)

    if wait > 0:
        wait_limit = min(wait, 30)
        logger.info(f"[FastAPI] Briefing long-poll waiting (up to {wait_limit}s) -> {doc_id}")
        event = _briefing_events.setdefault(doc_id, asyncio.Event())
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(event.wait(), timeout=wait_limit)

        briefing = await asyncio.to_thread(get_briefing_interaction_cosmos, doc_id)
        if briefing and briefing.get("status") == "completed":
            logger.info(
                f"[FastAPI] Briefing long-poll resolved ({time.perf_counter() - poll_t0:.2f}s) -> {doc_id}"
            )
            return await _ensure_briefing_audio(briefing)

    doc = await asyncio.to_thread(get_document, doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    logger.info(
        f"[FastAPI] Briefing still analyzing ({time.perf_counter() - poll_t0:.2f}s) -> {doc_id}"
    )
    return JSONResponse(
        status_code=status.HTTP_202_ACCEPTED,
        content={"status": "analyzing", "document_id": doc_id},
    )


@app.post("/api/documents/upload")
def upload_pdf(
    file: Annotated[UploadFile, File(description="PDF file to extract and ingest")],
    background_tasks: BackgroundTasks,
    id: Annotated[str | None, Form(description="Canonical document ID generated by client")] = None,
    client_doc_id: Annotated[
        str | None, Form(description="Alternative canonical document ID parameter")
    ] = None,
):
    """
    Synchronous route handler executed on FastAPI's thread pool.
    Prevents long-running PDF extraction, Azure AI calls, and Blob storage I/O
    from blocking the main asyncio event loop.
    """
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Only PDF files are supported"
        )

    # Client-generated canonical ID (e.g. doc_1728... or client_doc_id)
    canonical_id = id or client_doc_id or f"doc_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
    filename = file.filename or "document.pdf"

    upload_t0 = time.perf_counter()
    blob_uploaded_by_this_req = False
    file_hash = None

    try:
        file_bytes = file.file.read()
        if not file_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty"
            )
        logger.info(f"[FastAPI] Upload received ({len(file_bytes) // 1024} KB) -> {filename}")

        # 1. Compute SHA-256 checksum for instant deduplication
        file_hash = calculate_sha256(file_bytes)
        existing = get_document_by_hash(file_hash)
        if existing:
            if existing["id"] == canonical_id:
                # Same exact document session re-uploaded / retried
                existing_interactions = get_document_interactions(existing["id"])
                briefing = next(
                    (i for i in existing_interactions if i.get("type") == "briefing"), None
                )
                logger.info(
                    f"[Cosmos DB] Deduplicated PDF ({time.perf_counter() - upload_t0:.2f}s) -> {canonical_id}"
                )
                return {
                    "success": True,
                    "deduplicated": True,
                    "document": existing,
                    "briefing": briefing,
                }
            else:
                # Content duplicate! Fast-clone pages & briefing under client's canonical ID
                cloned = clone_document_content(
                    source_doc_id=existing["id"],
                    target_doc_id=canonical_id,
                    filename=file.filename,
                    file_hash=file_hash,
                    file_size=len(file_bytes),
                    source_doc=existing,
                )
                logger.info(
                    f"[Cosmos DB] Cloned duplicate PDF ({time.perf_counter() - upload_t0:.2f}s) -> {canonical_id}"
                )
                return {
                    "success": True,
                    "deduplicated": True,
                    "document": cloned["document"],
                    "briefing": cloned["briefing"],
                }

        # 2. Extract pages and text
        extract_t0 = time.perf_counter()
        full_text, pages, page_count = extract_pdf_pages(file_bytes)
        if not full_text.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Could not extract readable text from PDF",
            )
        logger.info(
            f"[PyMuPDF] Extracted {page_count}p ({len(full_text)} chars, {time.perf_counter() - extract_t0:.2f}s) -> {filename}"
        )

        # 3-6: Run PDF Blob upload, Cosmos persistence, AND OpenAI/TTS briefing concurrently
        # as soon as PyMuPDF finishes (eliminates waiting 3-4s before AI starts).
        predicted_blob_url = get_document_blob_url(file_hash)
        initial_briefing = build_fallback_briefing(filename, full_text)
        persisted_event = threading.Event()
        aborted_event = threading.Event()

        _briefing_executor.submit(
            async_enhance_document_briefing,
            canonical_id,
            filename,
            full_text,
            pages,
            persisted_event,
            aborted_event,
        )

        def _upload_pdf_task() -> str:
            t0 = time.perf_counter()
            url = upload_document_blob(
                file_hash, file_bytes, filename, skip_exists_check=True
            )
            logger.info(
                f"[Azure Blob] Uploaded PDF ({time.perf_counter() - t0:.2f}s) -> {filename}"
            )
            return url

        def _save_cosmos_task() -> dict:
            t0 = time.perf_counter()
            res = save_document_and_pages(
                doc_id=canonical_id,
                title=initial_briefing.get("title", filename),
                source_type="pdf",
                page_count=page_count,
                pages=pages,
                briefing=initial_briefing,
                file_hash=file_hash,
                blob_url=predicted_blob_url,
                file_size=len(file_bytes),
            )
            logger.info(
                f"[Cosmos DB] Saved {len(pages)} pages ({time.perf_counter() - t0:.2f}s) -> {canonical_id}"
            )
            return res

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ingest_pool:
            blob_future = ingest_pool.submit(_upload_pdf_task)
            cosmos_future = ingest_pool.submit(_save_cosmos_task)

            try:
                blob_future.result()
                blob_uploaded_by_this_req = True
            except Exception as storage_err:
                aborted_event.set()
                persisted_event.set()
                with contextlib.suppress(Exception):
                    cosmos_future.result()
                    delete_document(canonical_id)
                logger.error(f"[Azure Blob] Upload failed: {storage_err}")
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=f"Failed to upload document to storage: {storage_err!s}",
                )

            try:
                saved = cosmos_future.result()
            except Exception:
                aborted_event.set()
                persisted_event.set()
                raise

        persisted_event.set()
        logger.info(
            f"[FastAPI] Ingestion complete ({time.perf_counter() - upload_t0:.2f}s) -> {canonical_id}"
        )

        return {
            "success": True,
            "deduplicated": False,
            "document": saved["document"],
            "briefing": saved["briefing"],
        }

    except HTTPException:
        # Cleanup newly uploaded blob if subsequent processing failed and no other doc references it
        if (
            blob_uploaded_by_this_req
            and file_hash
            and count_documents_by_hash_cosmos(file_hash) == 0
        ):
            delete_document_blob(file_hash)
        raise
    except Exception as e:
        logger.error(f"[FastAPI] Upload failed for '{file.filename}': {e}")
        traceback.print_exc()
        if (
            blob_uploaded_by_this_req
            and file_hash
            and count_documents_by_hash_cosmos(file_hash) == 0
        ):
            delete_document_blob(file_hash)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to process PDF: {e!s}",
        )


@app.post("/api/documents/url")
def ingest_url(req: UrlIngestRequest):
    raw_url = req.url
    if not raw_url:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="URL is required")

    if not raw_url.startswith("http://") and not raw_url.startswith("https://"):
        url = f"https://{raw_url}"
    else:
        url = raw_url

    canonical_id = req.resolved_id or f"doc_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"

    try:
        full_text, title = extract_url_content(url)
        if not full_text.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Could not extract readable text from URL",
            )

        pages = [{"page": 1, "text": full_text}]
        file_hash = hashlib.sha256(full_text.encode("utf-8")).hexdigest()

        # Check deduplication
        existing = get_document_by_hash(file_hash)
        if existing:
            if existing["id"] == canonical_id:
                existing_interactions = get_document_interactions(existing["id"])
                briefing = next(
                    (i for i in existing_interactions if i.get("type") == "briefing"), None
                )
                return {
                    "success": True,
                    "deduplicated": True,
                    "document": existing,
                    "briefing": briefing,
                }
            else:
                cloned = clone_document_content(
                    source_doc_id=existing["id"],
                    target_doc_id=canonical_id,
                    filename=title,
                    file_hash=file_hash,
                    file_size=len(full_text.encode("utf-8")),
                )
                return {
                    "success": True,
                    "deduplicated": True,
                    "document": cloned["document"],
                    "briefing": cloned["briefing"],
                }

        # Generate proactive briefing
        briefing = generate_document_briefing(title, full_text, pages=pages)

        # Save to Cosmos DB
        saved = save_document_and_pages(
            doc_id=canonical_id,
            title=briefing.get("title", title),
            source_type="url",
            page_count=1,
            pages=pages,
            briefing=briefing,
            file_hash=file_hash,
        )

        return {
            "success": True,
            "deduplicated": False,
            "document": saved["document"],
            "briefing": saved["briefing"],
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to process URL: {e!s}",
        )


@app.get("/api/documents/{doc_id}")
def fetch_document(doc_id: str):
    doc = get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return doc


@app.get("/api/documents/{doc_id}/interactions")
def fetch_document_interactions(doc_id: str):
    doc = get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    interactions = get_document_interactions(doc_id)
    return {"document_id": doc_id, "interactions": interactions}


@app.get("/api/documents/{doc_id}/pages")
def fetch_document_pages(
    doc_id: str,
    start_page: Annotated[
        int | None, Query(ge=1, description="Start page number (1-based)")
    ] = None,
    end_page: Annotated[int | None, Query(ge=1, description="End page number (1-based)")] = None,
):
    doc = get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    pages = get_document_pages(doc_id, start_page, end_page)
    return {"document_id": doc_id, "count": len(pages), "pages": pages}


@app.get("/api/documents/{doc_id}/download-url")
def get_download_url(doc_id: str):
    doc = get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    # Verify downloadable PDF exists in Blob Storage
    if not doc.get("blob_url") or doc.get("source_type") != "pdf":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No downloadable PDF file exists for this document",
        )

    try:
        blob_identifier = doc.get("file_hash") or doc_id
        sas_url = generate_sas_url(blob_identifier, expiry_hours=24)
        return {"download_url": sas_url}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Could not generate SAS download URL: {e!s}",
        )


@app.delete("/api/documents/{doc_id}")
def remove_document(doc_id: str):
    result = delete_document(doc_id)
    if (
        not result["document_deleted"]
        and result["pages_deleted"] == 0
        and result["interactions_deleted"] == 0
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    if not result["success"]:
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "error": "Partial deletion occurred. Please retry.",
                "detail": "Partial deletion occurred. Please retry.",
                "details": result,
            },
        )

    return {"success": True, "deleted_id": doc_id, "details": result}


@app.post("/api/chat")
def chat_sync(req: ChatRequest):
    doc_id = req.resolved_doc_id
    question = req.resolved_question
    conversation_history = req.conversation_history
    current_page = req.context.current_page if req.context else 1
    interaction_id = req.interaction_id

    if not doc_id or not question:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="document_id and question are required"
        )

    doc = get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    page = current_page or 1
    answer = ""
    for event in stream_speech_answer(
        question=question,
        document=doc,
        conversation_history=conversation_history,
        current_page=current_page,
        interaction_id=interaction_id,
    ):
        lines = event.strip().split("\n")
        if len(lines) >= 2:
            event_name = lines[0].replace("event: ", "").strip()
            data_str = lines[1].replace("data: ", "").strip()
            if event_name == "citation":
                with contextlib.suppress(json.JSONDecodeError, KeyError, TypeError, ValueError):
                    citation_data = json.loads(data_str)
                    if isinstance(citation_data, dict):
                        page = citation_data.get("page", page)
            elif event_name == "done":
                with contextlib.suppress(json.JSONDecodeError, KeyError, TypeError, ValueError):
                    done_data = json.loads(data_str)
                    answer = done_data.get("answer", "")
                    page = done_data.get("citation", {}).get("page", page)

    return {"answer": answer, "citation": {"page": page}}


@app.post("/api/chat/stream")
def chat_stream(req: ChatRequest):
    doc_id = req.resolved_doc_id
    question = req.resolved_question
    conversation_history = req.conversation_history
    current_page = req.context.current_page if req.context else 1
    interaction_id = req.interaction_id

    if not doc_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="document_id is required"
        )

    if not question:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="question is required")

    doc = get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    return StreamingResponse(
        stream_speech_answer(
            question=question,
            document=doc,
            conversation_history=conversation_history,
            current_page=current_page,
            interaction_id=interaction_id,
        ),
        media_type="text/event-stream",
        headers={
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


@app.websocket("/ws/session/{doc_id}")
async def voice_session_endpoint(websocket: WebSocket, doc_id: str, page: int = 1):
    """
    Real-time bidirectional Pipecat voice session endpoint.
    Streams 16kHz PCM audio, extracts citations, and synchronizes document viewer.
    """
    try:
        await run_voice_session(websocket, doc_id, initial_page=page)
    except WebSocketDisconnect:
        logger.info(f"[FastAPI] WebSocket disconnected: {doc_id}")
    except Exception as e:
        logger.error(f"[FastAPI] WebSocket error (doc_id={doc_id}): {e}")


if __name__ == "__main__":
    import uvicorn
    import uvicorn.config

    log_config = copy.deepcopy(uvicorn.config.LOGGING_CONFIG)
    log_config["formatters"]["default"]["fmt"] = "%(message)s"
    log_config["formatters"]["default"]["use_colors"] = True
    log_config["formatters"]["access"]["fmt"] = '%(client_addr)s - "%(request_line)s" %(status_code)s'
    log_config["formatters"]["access"]["use_colors"] = True
    reload_enabled = DEBUG and os.getenv("RELOAD", "true").lower() != "false"

    uvicorn.run("app:app", host="0.0.0.0", port=PORT, reload=reload_enabled, log_config=log_config)
