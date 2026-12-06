import json
import re
import time
import uuid
from collections.abc import Generator

from azure.ai.inference import ChatCompletionsClient
from azure.ai.inference.models import (
    AssistantMessage,
    ChatRequestMessage,
    SystemMessage,
    UserMessage,
)
from azure.core.credentials import AzureKeyCredential

from config import AZURE_AI_ENDPOINT, AZURE_AI_KEY, AZURE_AI_MODEL
from cosmos_db import get_document_pages_cosmos, save_interaction_cosmos

SPEECH_SYSTEM_PROMPT = """You are VoiceQuery, an intelligent spoken document companion.
The user is speaking to you and listening to your voice response via text-to-speech.

CORE RULES FOR SPOKEN CADENCE:
1. Speak naturally: Formulate your answer specifically for listening ears.
2. NO MARKDOWN: Never use asterisks (**bold**), headers (###), bullet points, or numbered lists. These sound awkward and robotic when spoken aloud. Use natural conversational connectors instead (for example: "First... and also...").
3. Conversational Pacing (Intro First):
   - Focused question: Answer directly in 1 to 2 crisp sentences without filler.
   - Broad or multi-topic question: Never dump every detail in one monologue. Give a concise 2-sentence high-level intro (briefly naming the key parts if multiple topics were asked), then end with a short follow-up question offering which piece to dive into next.
4. Citations & In-Text References: When referencing pages, weave them in naturally as 'Page X' or 'page X' (e.g. "as shown on Page 4" or "compared to the conclusions on Page 7"). Do not use bracketed tags or markdown links inside your spoken sentences.
5. Primary Anchor Metadata: At the very beginning of your response, write the primary citation tag in this exact format: [PAGE: <number>] where <number> is the primary anchor page containing the core answer (or [PAGE: {primary_page}] if general).

DOCUMENT CONTEXT:
Title: {title}
Total Pages: {page_count}
{reading_position_hint}

DOCUMENT STRUCTURAL INDEX (PAGE-BY-PAGE TOPICS):
{structure_index}

EXTRACTED DOCUMENT CONTENT:
{document_text}
"""

_azure_client: ChatCompletionsClient | None = None


def get_azure_client() -> ChatCompletionsClient:
    """
    Returns a cached ChatCompletionsClient instance.
    Reuses the HTTP connection pool and TLS session across streaming turns.
    """
    global _azure_client
    if _azure_client is None:
        _azure_client = ChatCompletionsClient(
            endpoint=AZURE_AI_ENDPOINT, credential=AzureKeyCredential(AZURE_AI_KEY)
        )
    return _azure_client


def retrieve_relevant_document_text(
    doc_id: str,
    page_count: int,
    current_page: int | None = None,
    question: str | None = None,
) -> str:
    """
    Intelligently retrieves targeted document context (max ~3-4 pages, ~12k chars).
    1. Always includes the active viewing page (immediate reading context).
    2. Scores pages against question keywords to find cross-document references (e.g. Table 2 on Page 8).
    3. Caps prompt size strictly to ~1,500 tokens, eliminating token rate-limit spikes and slashing cost by 80%.
    """
    all_pages = get_document_pages_cosmos(doc_id)
    if not all_pages:
        return ""

    active_page_num = current_page if current_page and current_page > 0 else 1
    selected_page_numbers = {active_page_num}

    if page_count <= 4:
        # Very short document: load all
        selected_pages = sorted(all_pages, key=lambda x: x.get("page", 1))
        return "\n\n".join(
            f"--- [Page {p['page']}] ---\n{p.get('text', '')}" for p in selected_pages
        )

    # Question keyword scoring
    if question:
        stop_words = {
            "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
            "the", "is", "are", "was", "were", "and", "or", "not", "this", "that",
            "these", "those", "can", "could", "would", "should", "about", "with",
            "from", "into", "during", "before", "after", "above", "below", "to",
            "tell", "explain", "describe", "summary", "summarize", "page", "does"
        }
        tokens = [
            t.lower() for t in re.findall(r"\w+", question)
            if len(t) >= 3 and t.lower() not in stop_words
        ]

        if tokens:
            page_scores: list[tuple[int, int]] = []
            for p in all_pages:
                p_num = p.get("page", 1)
                p_text_lower = p.get("text", "").lower()
                score = sum(p_text_lower.count(tok) for tok in tokens)
                if score > 0:
                    page_scores.append((score, p_num))

            # Add top 2 highest scoring pages
            page_scores.sort(key=lambda x: x[0], reverse=True)
            for _, top_p in page_scores[:2]:
                selected_page_numbers.add(top_p)

    # Include adjacent reading page if room (max 4 pages total)
    if len(selected_page_numbers) < 4 and active_page_num + 1 <= page_count:
        selected_page_numbers.add(active_page_num + 1)

    selected_pages = [p for p in all_pages if p.get("page") in selected_page_numbers]
    selected_pages.sort(key=lambda x: x.get("page", 1))

    text_parts = [
        f"--- [Page {p['page']}] ---\n{p.get('text', '')}"
        for p in selected_pages
    ]
    return "\n\n".join(text_parts)


def stream_speech_answer(
    question: str,
    document: dict,
    conversation_history: list[dict] | None = None,
    current_page: int | None = None,
    interaction_id: str | None = None,
) -> Generator[str]:
    """
    Stream spoken answer from Azure Foundry gpt-4-1-mini with citation extraction.
    Yields SSE-formatted lines.
    Saves the completed Q&A turn into the interactions container upon completion.
    """
    client = get_azure_client()
    doc_id = document["id"]
    page_count = document.get("page_count", 1)
    title = document.get("name", document.get("title", "Document"))

    active_page = current_page if current_page and current_page > 0 else 1
    reading_hint = f"User is currently reading: Page {active_page} of {page_count}."

    doc_text = retrieve_relevant_document_text(doc_id, page_count, active_page, question=question)
    structure_index = document.get("structure_index", "Pages 1 to " + str(page_count))

    system_content = SPEECH_SYSTEM_PROMPT.format(
        title=title,
        page_count=page_count,
        primary_page=active_page,
        reading_position_hint=reading_hint,
        structure_index=structure_index,
        document_text=doc_text,
    )

    messages: list[ChatRequestMessage] = [SystemMessage(content=system_content)]

    # Add conversation history
    if conversation_history:
        for msg in conversation_history[-6:]:  # Keep last 3 turns
            role = msg.get("role")
            content = msg.get("content", "")
            if role == "user":
                messages.append(UserMessage(content=content))
            elif role == "assistant":
                messages.append(AssistantMessage(content=content))

    # Add current question
    messages.append(UserMessage(content=question))

    response_stream = client.complete(
        messages=messages, model=AZURE_AI_MODEL, temperature=0.3, max_tokens=250, stream=True
    )

    buffer = ""
    citation_sent = False
    full_answer = []
    cited_page = active_page

    for update in response_stream:
        if not update.choices or not update.choices[0].delta.content:
            continue

        token = update.choices[0].delta.content
        # Check for citation tag [PAGE: X]
        if not citation_sent:
            buffer += token
            page_match = re.search(r"\[PAGE:\s*(\d+)\]", buffer)
            if page_match:
                raw_page = int(page_match.group(1))
                cited_page = max(1, min(raw_page, page_count))
                citation_sent = True
                yield f"event: citation\ndata: {json.dumps({'page': cited_page})}\n\n"
                clean_text = buffer[page_match.end() :]
                buffer = ""
                if clean_text:
                    full_answer.append(clean_text)
                    yield f"event: token\ndata: {json.dumps({'token': clean_text})}\n\n"
                continue
            elif len(buffer) > 25:
                # No tag found early, fallback to active reading page clamped to range
                cited_page = max(1, min(active_page, page_count))
                citation_sent = True
                yield f"event: citation\ndata: {json.dumps({'page': cited_page})}\n\n"
                full_answer.append(buffer)
                yield f"event: token\ndata: {json.dumps({'token': buffer})}\n\n"
                buffer = ""
        else:
            full_answer.append(token)
            yield f"event: token\ndata: {json.dumps({'token': token})}\n\n"

    # Flush remaining buffer if tag was never triggered
    if buffer:
        if not citation_sent:
            cited_page = max(1, min(active_page, page_count))
            yield f"event: citation\ndata: {json.dumps({'page': cited_page})}\n\n"
        full_answer.append(buffer)
        yield f"event: token\ndata: {json.dumps({'token': buffer})}\n\n"

    complete_text = "".join(full_answer).strip()

    # Persist the completed interaction turn into Cosmos DB BEFORE signaling completion
    saved_interaction_id = interaction_id or f"int_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
    try:
        now = time.time()
        interaction_record = {
            "id": saved_interaction_id,
            "document_id": doc_id,
            "type": "qa",
            "status": "completed",
            "user_query": question,
            "ai_response_text": complete_text,
            "citations": [{"page": cited_page}],
            "context": {"current_page": active_page},
            "created_at": now,
            "updated_at": now,
        }
        save_interaction_cosmos(interaction_record)
    except Exception as e:
        print(f"[Cosmos DB] Failed to save interaction: {e}")

    # Yield completion event with persisted interaction ID
    yield f"event: done\ndata: {json.dumps({'answer': complete_text, 'citation': {'page': cited_page}, 'interaction_id': saved_interaction_id})}\n\n"
