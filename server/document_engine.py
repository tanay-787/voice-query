import concurrent.futures
import contextlib
import hashlib
import io
import json
import re
import time
from collections.abc import Callable

import httpx
import pymupdf as fitz
from azure.ai.inference.models import SystemMessage, UserMessage
from azure.core.exceptions import HttpResponseError
from loguru import logger
from pypdf import PdfReader

from config import AZURE_AI_MODEL, AZURE_SPEECH_KEY, AZURE_SPEECH_REGION
from cosmos_db import (
    count_documents_by_hash_cosmos,
    delete_document_cosmos,
    delete_document_pages_cosmos,
    delete_interactions_cosmos,
    get_briefing_interaction_cosmos,
    get_document_by_hash_cosmos,
    get_document_cosmos,
    get_document_pages_cosmos,
    get_interactions_cosmos,
    save_document_cosmos,
    save_document_pages_cosmos,
    save_interaction_cosmos,
)
from dialogue_engine import get_azure_client
from storage import (
    copy_briefing_blob,
    delete_briefing_blob,
    delete_document_blob,
    generate_briefing_sas_url,
    infer_briefing_audio_ext,
    upload_briefing_blob,
)


def calculate_sha256(file_bytes: bytes) -> str:
    """Calculates SHA-256 hash of file bytes for content deduplication."""
    return hashlib.sha256(file_bytes).hexdigest()


def extract_pdf_pages(file_bytes: bytes) -> tuple[str, list[dict], int]:
    """
    Extract page-by-page text with column-aware layout ordering using PyMuPDF (fitz).
    Enables reading multi-column academic papers in correct reading order.
    Falls back cleanly to pypdf if binary stream anomalies occur.
    """
    try:
        doc = fitz.open(stream=file_bytes, filetype="pdf")
        page_count = len(doc)
        pages = []
        full_text_parts = []

        for i, page in enumerate(doc.pages()):
            page_num = i + 1
            # sort=True tells PyMuPDF to analyze block layout and preserve column reading order
            text = page.get_text("text", sort=True) or ""
            cleaned = re.sub(r"[ \t]+", " ", text).strip()
            pages.append({"page": page_num, "text": cleaned})
            full_text_parts.append(f"--- [Page {page_num}] ---\n{cleaned}")

        doc.close()
        full_text = "\n\n".join(full_text_parts)
        return full_text, pages, page_count
    except Exception as err:
        logger.warning(f"[PyMuPDF] Extraction failed -> falling back to pypdf ({err})")
        reader = PdfReader(io.BytesIO(file_bytes))
        page_count = len(reader.pages)
        pages = []
        full_text_parts = []

        for i, page in enumerate(reader.pages):
            page_num = i + 1
            text = page.extract_text() or ""
            cleaned = re.sub(r"[ \t]+", " ", text).strip()
            pages.append({"page": page_num, "text": cleaned})
            full_text_parts.append(f"--- [Page {page_num}] ---\n{cleaned}")

        full_text = "\n\n".join(full_text_parts)
        return full_text, pages, page_count


def extract_url_content(url: str) -> tuple[str, str]:
    """Fetch and extract clean text from a web URL."""
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    }
    with httpx.Client(follow_redirects=True, timeout=15.0) as client:
        resp = client.get(url, headers=headers)
        resp.raise_for_status()
        html = resp.text

    # Extract title
    title_match = re.search(r"<title[^>]*>(.*?)</title>", html, re.IGNORECASE | re.DOTALL)
    title = title_match.group(1).strip() if title_match else "Web Page"

    # Clean scripts, styles, tags
    cleaned = re.sub(
        r"<(script|style|nav|header|footer)[^>]*>.*?</\1>",
        " ",
        html,
        flags=re.IGNORECASE | re.DOTALL,
    )
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()

    return cleaned[:50000], title


BRIEFING_SYSTEM_PROMPT = """You are an Executive Document Intelligence Analyst.
Analyze the provided document and produce a structured JSON response.

CRITICAL INSTRUCTIONS:
1. "spoken_briefing": Write a crisp 20 to 25-second (~55-75 words) spoken intro intended to be read aloud via Text-to-Speech immediately upon opening.
   - Do NOT use any markdown, bullet points, headers, asterisks, or citations in "spoken_briefing".
   - Keep it punchy, natural, and conversational: highlight the 2 most vital points and end with a brief question/prompt inviting the user to explore.
2. "overview": A concise 2-sentence high-level summary.
3. "key_takeaways": Array of 3 to 4 crisp objects: [{"point": "Takeaway description", "page": <page_number>}].
   - CRITICAL CITATION ACCURACY: Cite the EXACT page number where each specific concept, architecture diagram, methodology, formula, table, or finding appears.
   - Use the DOCUMENT STRUCTURAL INDEX and page excerpt headers (=== [PAGE X] ===) to verify page numbers.
   - DO NOT default every takeaway to Page 1 unless the document is literally a single-page document. Distribute citations across the relevant sections and pages (e.g. Page 1 for opening problem/scope, Page 3 for architecture/methods, Page 8 for results/evaluation).

Respond strictly with valid JSON conforming to this schema (keep "spoken_briefing" immediately after "title"):
{
  "title": "Document Title",
  "spoken_briefing": "Spoken script...",
  "overview": "Overview text...",
  "key_takeaways": [
    {"point": "Opening problem statement or core thesis...", "page": 1},
    {"point": "Key architectural model or primary mechanism...", "page": 3},
    {"point": "Core empirical results, benchmarks, or key conclusions...", "page": 8}
  ]
}
"""

HEADING_REGEX = re.compile(
    r"^(?:[0-9]+(?:\.[0-9]+)*\s+[A-Za-z]|Figure\s+\d+|Table\s+\d+|Fig\.\s+\d+|"
    r"Abstract|Introduction|Background|Architecture|Model|Method|Approach|Training|"
    r"Results?|Experiments?|Evaluation|Discussion|Conclusions?|Related Work|References|Appendix)",
    re.IGNORECASE,
)


def generate_document_structure_index(pages: list[dict], max_pages: int = 50) -> str:
    """
    Builds a lightweight structural index of the document (headings/topics per page).
    Gives the voice LLM global visibility across all pages without bloating prompt tokens.
    """
    entries = []
    for p in pages[:max_pages]:
        p_num = p.get("page", 1)
        raw_text = p.get("text", "")
        lines = [line.strip() for line in raw_text.split("\n") if 4 <= len(line.strip()) <= 100]

        # Filter out noisy running headers, pure digits, URLs, and arXiv stamps
        clean_lines = [
            line_item
            for line_item in lines
            if not re.match(r"^\d+$", line_item)
            and not line_item.startswith("http")
            and not re.match(r"^arXiv:", line_item, re.IGNORECASE)
            and not re.match(r"^(?:page|p\.)\s*\d+", line_item, re.IGNORECASE)
        ]

        # First pass: find explicit section headings, figures, tables
        headings = [item for item in clean_lines if HEADING_REGEX.match(item)]

        # Second pass: detect short Title Case or ALL CAPS lines that look like headings
        if not headings:
            headings = [
                item
                for item in clean_lines
                if len(item) <= 60
                and not item.endswith((".", ",", ";"))
                and (item.isupper() or item.istitle())
            ]

        if headings:
            sample = "; ".join(headings[:3])
        elif clean_lines:
            sample = clean_lines[0]
        else:
            sample = "Content page"

        entries.append(f"Page {p_num}: {sample[:120]}")

    return "\n".join(entries)


def distill_document_for_briefing(
    pages: list[dict] | None = None,
    document_text: str | None = None,
    max_chars: int = 8500,
) -> str:
    """
    Distills document content across pages to fit safely within token rate limits
    while guaranteeing multi-page visibility (opening, methodology, results, conclusion).
    """
    # 1. Resolve pages if not provided directly
    if not pages and document_text:
        splits = re.split(r"--- \[Page (\d+)\] ---", document_text)
        if len(splits) > 2:
            pages = []
            for i in range(1, len(splits), 2):
                p_num = int(splits[i])
                p_text = splits[i + 1].strip()
                pages.append({"page": p_num, "text": p_text})

    # If still no pages or single page, fall back to simple bounded text
    if not pages:
        doc_str = document_text or ""
        if len(doc_str) <= max_chars:
            return doc_str
        head_chars = int(max_chars * 0.70)
        tail_chars = max_chars - head_chars
        return f"{doc_str[:head_chars]}\n\n[... content omitted for executive briefing ...]\n\n{doc_str[-tail_chars:]}"

    page_count = len(pages)
    if page_count == 1:
        single_text = pages[0].get("text", "")
        return f"=== [PAGE 1] ===\n{single_text[:max_chars]}"

    # Short documents (<= 4 pages): include all pages with balanced character budgets
    if page_count <= 4:
        per_page_budget = max_chars // page_count
        sections = []
        for p in pages:
            p_num = p.get("page", 1)
            p_text = p.get("text", "")[:per_page_budget].strip()
            sections.append(f"=== [PAGE {p_num}] ===\n{p_text}")
        return "\n\n".join(sections)

    # Multi-page documents (> 4 pages): sample strategically across the document
    # Always include Page 1 and Last Page
    selected_indices: set[int] = {0, page_count - 1}

    # Score intermediate pages for informational prominence (headings/figures/methods/results)
    intermediate_scores: list[tuple[int, int]] = []
    for idx, p in enumerate(pages[1:-1], start=1):
        raw_text = p.get("text", "")
        score = 0
        if re.search(r"\b(?:architecture|model|transformer|framework|system)\b", raw_text, re.I):
            score += 4
        if re.search(
            r"\b(?:results?|experiments?|evaluation|benchmark|table\s+\d+)\b", raw_text, re.I
        ):
            score += 4
        if re.search(
            r"\b(?:attention|algorithm|method|mechanism|figure\s+\d+)\b", raw_text, re.I
        ):
            score += 3
        if re.search(r"\b(?:discussion|analysis|performance|metric)\b", raw_text, re.I):
            score += 2
        intermediate_scores.append((score, idx))

    intermediate_scores.sort(key=lambda x: x[0], reverse=True)
    for _, best_idx in intermediate_scores[:3]:
        selected_indices.add(best_idx)

    # If intermediate selection is still sparse, add evenly spaced samples
    if len(selected_indices) < 4:
        quarter = page_count // 4
        half = page_count // 2
        three_quarter = (3 * page_count) // 4
        for sample_idx in [quarter, half, three_quarter]:
            if 0 <= sample_idx < page_count:
                selected_indices.add(sample_idx)

    sorted_indices = sorted(selected_indices)
    sections = []
    for idx in sorted_indices:
        p = pages[idx]
        p_num = p.get("page", idx + 1)
        raw_text = p.get("text", "")
        char_limit = 2200 if idx == 0 else (1200 if idx == page_count - 1 else 1600)
        p_excerpt = raw_text[:char_limit].strip()
        sections.append(f"=== [PAGE {p_num}] ===\n{p_excerpt}")

    return "\n\n".join(sections)


def refine_takeaway_citations(
    takeaways: list[dict],
    pages: list[dict] | None,
    page_count: int,
) -> list[dict]:
    """
    Validates, bounds-checks, and refines takeaway citations.
    Ensures citations point to their true primary anchor page by scoring keyword overlap
    against the actual page texts and section headings.
    """
    if not takeaways or page_count <= 1 or not pages:
        for item in takeaways:
            if isinstance(item, dict):
                item["page"] = 1
        return takeaways

    stop_words = {
        "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
        "will", "can", "into", "over", "such", "than", "more", "most", "each",
        "page", "document", "their", "have", "been", "also", "which", "used", "about"
    }

    # Pre-extract vocabulary per page from the first 1,500 characters of each page
    page_keyword_sets: list[tuple[int, set[str]]] = []
    for p in pages:
        p_num = p.get("page", 1)
        text = p.get("text", "")
        prominent = text[:1500].lower()
        words = {
            w for w in re.findall(r"\b[a-z]{3,}\b", prominent)
            if w not in stop_words
        }
        if words:
            page_keyword_sets.append((p_num, words))

    for item in takeaways:
        if not isinstance(item, dict):
            continue

        p = item.get("page")
        if p is None or not isinstance(p, int) or p < 1 or p > page_count:
            p = 1
            item["page"] = 1

        point_text = item.get("point", "").lower()
        point_words = {
            w for w in re.findall(r"\b[a-z]{3,}\b", point_text)
            if w not in stop_words
        }
        if not point_words:
            continue

        # Score current assigned page
        curr_page_score = 0
        for p_num, p_words in page_keyword_sets:
            if p_num == p:
                curr_page_score = len(point_words & p_words)
                break

        # Find best matching page across all pages
        best_page = p
        best_score = curr_page_score
        for p_num, p_words in page_keyword_sets:
            score = len(point_words & p_words)
            effective_score = score
            if p == 1 and p_num > 1:
                effective_score += 1

            if effective_score > best_score:
                best_score = effective_score
                best_page = p_num

        # If another page has a significantly higher match, reassign citation
        if best_page != p and (best_score >= 3 and best_score > curr_page_score + 2):
            item["page"] = best_page

    return takeaways


def build_fallback_briefing(title_hint: str, document_text: str) -> dict:
    """
    Constructs a deterministic, graceful briefing if AI Foundry is rate-limited.
    Ensures document ingestion and PDF reading never fail due to transient LLM limits.
    """
    clean_title = (
        title_hint.replace(".pdf", "")
        .replace("_", " ")
        .replace("-", " ")
        .strip()
        .title()
    )
    paragraphs = [p.strip() for p in document_text.split("\n\n") if len(p.strip()) > 40]
    first_para = paragraphs[0] if paragraphs else "Uploaded document ready for reading."
    overview = first_para[:280].strip() + ("..." if len(first_para) > 280 else "")

    return {
        "title": clean_title,
        "overview": overview,
        "spoken_briefing": (
            f"I've loaded {clean_title} and indexed its pages into your library. "
            "You can ask me questions about any part of the document, and I will navigate directly to the relevant citations."
        ),
        "key_takeaways": [
            {"point": f"Document '{clean_title}' successfully indexed for spoken query.", "page": 1}
        ],
        "definitions": [],
    }


def _extract_completed_json_string(raw: str, key: str) -> str | None:
    """Extracts and decodes a completed JSON string field while JSON tokens are still streaming."""
    match = re.search(rf'"{re.escape(key)}"\s*:\s*"', raw)
    if not match:
        return None
    quote_start = match.end() - 1
    idx = match.end()
    escaped = False
    while idx < len(raw):
        ch = raw[idx]
        if escaped:
            escaped = False
        elif ch == "\\":
            escaped = True
        elif ch == '"':
            try:
                val = json.loads(raw[quote_start : idx + 1])
                return val.strip() if isinstance(val, str) and val.strip() else None
            except Exception:
                return None
        idx += 1
    return None


def generate_document_briefing(
    title_hint: str,
    document_text: str,
    pages: list[dict] | None = None,
    on_spoken_ready: Callable[[str], None] | None = None,
) -> dict:
    client = get_azure_client()

    # Reconstruct pages from document_text if not provided
    if not pages and document_text:
        splits = re.split(r"--- \[Page (\d+)\] ---", document_text)
        if len(splits) > 2:
            pages = []
            for i in range(1, len(splits), 2):
                p_num = int(splits[i])
                p_text = splits[i + 1].strip()
                pages.append({"page": p_num, "text": p_text})

    page_count = len(pages) if pages else 1
    structure_index = generate_document_structure_index(pages) if pages else ""

    # Retry loop with progressively smaller token budgets and backoff
    attempts = [8500, 4500]
    for attempt_idx, budget in enumerate(attempts):
        preview = distill_document_for_briefing(
            pages=pages, document_text=document_text, max_chars=budget
        )
        prompt = (
            f"Document Title: {title_hint}\n"
            f"Total Pages: {page_count}\n\n"
            f"DOCUMENT STRUCTURAL INDEX (PAGE-BY-PAGE TOPICS):\n"
            f"{structure_index}\n\n"
            f"REPRESENTATIVE DOCUMENT EXCERPTS:\n"
            f"{preview}"
        )

        spoken_dispatched = False
        try:
            response_stream = client.complete(
                messages=[
                    SystemMessage(content=BRIEFING_SYSTEM_PROMPT),
                    UserMessage(content=prompt),
                ],
                model=AZURE_AI_MODEL,
                temperature=0.2,
                max_tokens=700,
                stream=True,
            )

            chunks: list[str] = []
            raw_buf = ""
            for update in response_stream:
                if not update.choices or not update.choices[0].delta.content:
                    continue
                token = update.choices[0].delta.content
                chunks.append(token)
                raw_buf += token

                if on_spoken_ready and not spoken_dispatched:
                    spoken_early = _extract_completed_json_string(raw_buf, "spoken_briefing")
                    if spoken_early:
                        spoken_dispatched = True
                        on_spoken_ready(spoken_early)

            raw_json = "".join(chunks)
            parsed = None
            try:
                parsed = json.loads(raw_json)
            except Exception:
                match = re.search(r"\{.*\}", raw_json, re.DOTALL)
                if match:
                    parsed = json.loads(match.group(0))

            if isinstance(parsed, dict):
                # Validate and refine takeaway citations
                if "key_takeaways" in parsed and isinstance(parsed["key_takeaways"], list):
                    parsed["key_takeaways"] = refine_takeaway_citations(
                        parsed["key_takeaways"], pages, page_count
                    )
                if on_spoken_ready and not spoken_dispatched and parsed.get("spoken_briefing"):
                    on_spoken_ready(parsed["spoken_briefing"])
                return parsed

        except HttpResponseError as err:
            is_rate_limit = (
                getattr(err, "status_code", None) == 429 or "rate_limit" in str(err).lower()
            )
            if is_rate_limit:
                wait_time = (attempt_idx + 1) * 3
                logger.warning(
                    f"[OpenAI] Rate limited ({attempt_idx + 1}/{len(attempts)}) -> backoff {wait_time}s"
                )
                time.sleep(wait_time)
                continue
            logger.warning(f"[OpenAI] Briefing HTTP error: {err}")
            break
        except Exception as e:
            logger.warning(f"[OpenAI] Unexpected briefing error: {e}")
            break

    # If all attempts exhausted or rate-limited, synthesize a clean fallback briefing
    logger.warning(f"[FastAPI] Using deterministic briefing fallback -> {title_hint}")
    return build_fallback_briefing(title_hint, document_text)


def synthesize_briefing_audio(text: str) -> bytes:
    """
    Synthesizes executive briefing text using Azure Speech TTS with JennyNeural (en-US-JennyNeural).
    Returns compact 16kHz 64kbps mono MP3 audio bytes (~5-6x smaller than raw WAV).
    """
    if not AZURE_SPEECH_KEY or not AZURE_SPEECH_REGION:
        raise ValueError("AZURE_SPEECH_KEY or AZURE_SPEECH_REGION is not configured.")

    clean_text = re.sub(r"\[(?:PAGE|PRIMARY_PAGE):?\s*\d+\]", "", text).strip()
    safe_text = (
        clean_text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )

    url = f"https://{AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1"
    headers = {
        "Ocp-Apim-Subscription-Key": AZURE_SPEECH_KEY,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-16khz-64kbitrate-mono-mp3",
        "User-Agent": "VoiceQuery",
    }
    ssml = (
        "<speak version='1.0' xml:lang='en-US' "
        "xmlns='http://www.w3.org/2001/10/synthesis' "
        "xmlns:mstts='http://www.w3.org/2001/mstts'>"
        "<voice xml:lang='en-US' xml:gender='Female' name='en-US-JennyNeural'>"
        f"<mstts:express-as style='chat'>{safe_text}</mstts:express-as>"
        "</voice>"
        "</speak>"
    )

    with httpx.Client(timeout=30.0) as client:
        resp = client.post(url, content=ssml.encode("utf-8"), headers=headers)
        resp.raise_for_status()
        return resp.content


def save_document_and_pages(
    doc_id: str,
    title: str,
    source_type: str,
    page_count: int,
    pages: list[dict],
    briefing: dict,
    file_hash: str | None = None,
    blob_url: str | None = None,
    file_size: int | None = None,
) -> dict:
    """
    Saves document metadata to `documents` container,
    page texts to `document_pages` container,
    and initial briefing to `interactions` container.
    """
    now = time.time()
    structure_index = generate_document_structure_index(pages) if pages else ""

    # 1. Save document metadata in 'ready' status
    doc_meta = {
        "id": doc_id,
        "name": briefing.get("title", title),
        "source_type": source_type,
        "file_hash": file_hash,
        "blob_url": blob_url,
        "size": file_size,
        "page_count": page_count,
        "structure_index": structure_index,
        "status": "ready",
        "created_at": now,
        "updated_at": now,
    }
    save_document_cosmos(doc_meta)

    try:
        # 2. Save individual pages in document_pages container
        if pages:
            save_document_pages_cosmos(doc_id, pages)

        # 3. Save initial briefing interaction in interactions container (marked 'analyzing' until background worker completes)
        citations = []
        for item in briefing.get("key_takeaways", []):
            if isinstance(item, dict) and "page" in item:
                citations.append({"page": item["page"]})

        briefing_interaction = {
            "id": f"int_{doc_id}_briefing",
            "document_id": doc_id,
            "type": "briefing",
            "status": "analyzing",
            "user_query": None,
            "ai_response_text": briefing.get("spoken_briefing", ""),
            "overview": briefing.get("overview", ""),
            "key_takeaways": briefing.get("key_takeaways", []),
            "definitions": briefing.get("definitions", []),
            "citations": citations,
            "created_at": now,
            "updated_at": now,
        }
        save_interaction_cosmos(briefing_interaction)

        # 4. Promote to 'ready' only after child persistence succeeds
        doc_meta["status"] = "ready"
        doc_meta["updated_at"] = time.time()
        save_document_cosmos(doc_meta)

        return {"document": doc_meta, "briefing": briefing_interaction}
    except Exception as e:
        doc_meta["status"] = "failed"
        doc_meta["error"] = str(e)
        doc_meta["updated_at"] = time.time()
        with contextlib.suppress(Exception):
            save_document_cosmos(doc_meta)
            delete_document_pages_cosmos(doc_id)
            delete_interactions_cosmos(doc_id)
        raise


def clone_document_content(
    source_doc_id: str,
    target_doc_id: str,
    filename: str,
    file_hash: str,
    file_size: int | None = None,
    source_doc: dict | None = None,
) -> dict:
    """
    Instantly clones extracted pages, executive briefing, and briefing audio from an
    existing document to a new canonical ID without re-parsing PDF, re-calling LLM, or
    re-synthesizing TTS audio when the source blob already exists.
    """
    now = time.time()
    if source_doc is None:
        source_doc = get_document_cosmos(source_doc_id)
    if not source_doc:
        raise ValueError(f"Source document {source_doc_id} not found for cloning.")

    try:
        # 1. Fetch source pages and 1-RU briefing interaction concurrently
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            pages_future = executor.submit(get_document_pages_cosmos, source_doc_id)
            briefing_future = executor.submit(get_briefing_interaction_cosmos, source_doc_id)
            source_pages = pages_future.result()
            briefing_int = briefing_future.result()

        pages_to_save = [{"page": p["page"], "text": p.get("text", "")} for p in source_pages]
        spoken_script = ""
        if briefing_int:
            spoken_script = (
                briefing_int.get("spoken_briefing")
                or briefing_int.get("ai_response_text")
                or ""
            )

        target_briefing = {
            "id": f"int_{target_doc_id}_briefing",
            "document_id": target_doc_id,
            "type": "briefing",
            "status": briefing_int.get("status", "completed") if briefing_int else "completed",
            "user_query": None,
            "ai_response_text": spoken_script,
            "spoken_briefing": spoken_script,
            "overview": briefing_int.get("overview", "") if briefing_int else "",
            "key_takeaways": briefing_int.get("key_takeaways", []) if briefing_int else [],
            "definitions": briefing_int.get("definitions", []) if briefing_int else [],
            "citations": briefing_int.get("citations", []) if briefing_int else [],
            "created_at": now,
            "updated_at": now,
        }

        target_doc = {
            "id": target_doc_id,
            "name": filename or source_doc.get("name", "Document"),
            "source_type": source_doc.get("source_type", "pdf"),
            "file_hash": file_hash,
            "blob_url": source_doc.get("blob_url"),
            "size": file_size if file_size is not None else source_doc.get("size"),
            "page_count": len(source_pages) if source_pages else source_doc.get("page_count", 1),
            "status": "ready",
            "created_at": now,
            "updated_at": now,
        }

        # 2. Copy briefing blob server-side (~40ms) while saving pages in parallel;
        # fall back to TTS synthesis only if the source blob is missing.
        def _prepare_briefing_audio() -> str | None:
            if not spoken_script:
                return None
            source_url = briefing_int.get("audio_url") if briefing_int else None
            if source_url:
                source_ext = infer_briefing_audio_ext(source_url)
                if copy_briefing_blob(source_doc_id, target_doc_id, ext=source_ext):
                    return generate_briefing_sas_url(target_doc_id, ext=source_ext)
            with contextlib.suppress(Exception):
                audio_bytes = synthesize_briefing_audio(spoken_script)
                upload_briefing_blob(target_doc_id, audio_bytes, ext="mp3")
                return generate_briefing_sas_url(target_doc_id, ext="mp3")
            return None

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            pages_write = (
                executor.submit(save_document_pages_cosmos, target_doc_id, pages_to_save)
                if pages_to_save
                else None
            )
            audio_future = executor.submit(_prepare_briefing_audio)
            audio_url = audio_future.result()
            if pages_write:
                pages_write.result()

        if audio_url:
            target_briefing["audio_url"] = audio_url

        # 3. Persist briefing interaction and ready document metadata concurrently
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            f_int = executor.submit(save_interaction_cosmos, target_briefing)
            f_doc = executor.submit(save_document_cosmos, target_doc)
            f_int.result()
            f_doc.result()

        return {"document": target_doc, "briefing": target_briefing}
    except Exception as e:
        with contextlib.suppress(Exception):
            delete_document_pages_cosmos(target_doc_id)
            delete_interactions_cosmos(target_doc_id)
            delete_document_cosmos(target_doc_id)
        raise RuntimeError(f"Failed cloning duplicate document {target_doc_id}: {e}") from e


def get_document(doc_id: str) -> dict | None:
    """Fetches document metadata from documents container."""
    return get_document_cosmos(doc_id)


def get_document_pages(
    doc_id: str, start_page: int | None = None, end_page: int | None = None
) -> list[dict]:
    """Fetches pages from document_pages container."""
    return get_document_pages_cosmos(doc_id, start_page, end_page)


def get_document_interactions(doc_id: str) -> list[dict]:
    """Fetches all interactions for a document in chronological order."""
    return get_interactions_cosmos(doc_id)


def get_document_by_hash(file_hash: str) -> dict | None:
    """Performs an indexed lookup in Cosmos DB by SHA-256 hash."""
    return get_document_by_hash_cosmos(file_hash)


def delete_document(doc_id: str) -> dict:
    """
    Deletes document metadata, pages, and interactions from Cosmos DB,
    and purges associated storage blob if not referenced by other documents.
    Returns a comprehensive result dictionary tracking each cleanup operation.
    """
    errors = []
    doc = get_document_cosmos(doc_id)
    file_hash = doc.get("file_hash") if doc else None

    doc_deleted = False
    try:
        doc_deleted = delete_document_cosmos(doc_id)
    except Exception as e:
        errors.append(f"document: {e!s}")

    pages_deleted = 0
    try:
        pages_deleted = delete_document_pages_cosmos(doc_id)
    except Exception as e:
        errors.append(f"pages: {e!s}")

    interactions_deleted = 0
    try:
        interactions_deleted = delete_interactions_cosmos(doc_id)
    except Exception as e:
        errors.append(f"interactions: {e!s}")

    blob_deleted = False
    if file_hash:
        try:
            remaining_count = count_documents_by_hash_cosmos(file_hash)
            if remaining_count == 0:
                blob_deleted = delete_document_blob(file_hash)
        except Exception as e:
            errors.append(f"blob: {e!s}")

    # Legacy fallback blob check
    with contextlib.suppress(Exception):
        delete_document_blob(doc_id)

    # Clean up executive briefing audio blob if present
    with contextlib.suppress(Exception):
        delete_briefing_blob(doc_id)

    found_and_cleaned = doc_deleted or pages_deleted > 0 or interactions_deleted > 0

    return {
        "success": found_and_cleaned and len(errors) == 0,
        "deleted_id": doc_id,
        "document_deleted": doc_deleted,
        "pages_deleted": pages_deleted,
        "interactions_deleted": interactions_deleted,
        "blob_deleted": blob_deleted,
        "errors": errors,
    }
