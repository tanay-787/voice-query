import re
from collections.abc import Awaitable, Callable

from pipecat.frames.frames import (
    CancelFrame,
    EndFrame,
    Frame,
    InterruptionFrame,
    LLMFullResponseEndFrame,
    SystemFrame,
    TextFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor


class CitationEventFrame(SystemFrame):
    """Out-of-band control frame carrying visual citation metadata to the client.

    Subclasses SystemFrame so downstream processors (such as TTSService) do not
    queue it behind synthesized audio frames.
    """

    def __init__(self, page: int, quote: str | None = None, primary: bool = True):
        super().__init__()
        self.page = page
        self.quote = quote
        self.primary = primary

    def __str__(self):
        return f"CitationEventFrame(page={self.page}, primary={self.primary}, quote={self.quote})"


class CitationSplitterProcessor(FrameProcessor):
    """
    Frame processor that sits between LLM and TTS.

    1. Buffers initial tokens to reliably catch [PAGE: <number>] even when split across
       streaming tokens or preceded by whitespace/newlines.
    2. When found:
       - Emits CitationEventFrame (SystemFrame) downstream so transport sends NAVIGATE_PAGE.
       - Invokes on_citation callback so the server can notify the client immediately.
       - Strips [PAGE: <number>] from downstream TextFrames so TTS never reads it.
    3. If buffer exceeds header search length without a match, flushes downstream as speech text.
    """

    def __init__(self, on_citation: Callable[[int], Awaitable[None]] | None = None):
        super().__init__()
        self._on_citation = on_citation
        self._buffer = ""
        self._citation_detected = False
        self._pattern = re.compile(r"\[(?:PAGE|PRIMARY_PAGE):?\s*(\d+)\]", re.IGNORECASE)

    def reset(self):
        self._buffer = ""
        self._citation_detected = False

    async def _flush_clean_text(self, text: str, direction: FrameDirection):
        if text:
            await self.push_frame(TextFrame(text), direction)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)

        if isinstance(frame, TextFrame):
            # If citation already handled for this turn, pass text straight through
            if self._citation_detected:
                await self.push_frame(frame, direction)
                return

            self._buffer += frame.text
            match = self._pattern.search(self._buffer)

            if match:
                # Found the citation!
                page_num = int(match.group(1))
                self._citation_detected = True

                # Dispatch CitationEventFrame downstream immediately
                await self.push_frame(CitationEventFrame(page=page_num, primary=True), direction)
                if self._on_citation:
                    await self._on_citation(page_num)

                # Extract and push any text that appeared after the tag
                after_tag = self._buffer[match.end() :]
                self._buffer = ""
                await self._flush_clean_text(after_tag, direction)
                return

            # If the buffer is still only whitespace or empty, wait for more tokens
            if not self._buffer.strip():
                return

            # Check if buffer has exceeded maximum header length without a match
            stripped = self._buffer.lstrip()
            if stripped.startswith("["):
                # If starting with bracket, wait up to 45 chars for closing bracket
                if len(stripped) > 45:
                    self._citation_detected = True
                    flush_text = self._buffer
                    self._buffer = ""
                    await self._flush_clean_text(flush_text, direction)
            else:
                # Does not start with bracket; wait up to 80 chars or a newline before giving up
                if len(self._buffer) >= 80 or "\n" in self._buffer:
                    self._citation_detected = True
                    flush_text = self._buffer
                    self._buffer = ""
                    await self._flush_clean_text(flush_text, direction)
            return

        elif isinstance(frame, (LLMFullResponseEndFrame, EndFrame)):
            # Flush whatever is left in buffer on turn completion
            if self._buffer:
                match = self._pattern.search(self._buffer)
                if match and not self._citation_detected:
                    page_num = int(match.group(1))
                    self._citation_detected = True
                    await self.push_frame(
                        CitationEventFrame(page=page_num, primary=True), direction
                    )
                    if self._on_citation:
                        await self._on_citation(page_num)
                clean_text = self._pattern.sub("", self._buffer).strip()
                self._buffer = ""
                await self._flush_clean_text(clean_text, direction)
            self.reset()
            await self.push_frame(frame, direction)
            return

        elif isinstance(frame, (InterruptionFrame, CancelFrame)):
            self.reset()
            await self.push_frame(frame, direction)
            return

        # Forward all other frames (Audio, Metrics, System frames, etc.)
        await self.push_frame(frame, direction)
