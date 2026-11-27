export interface TextSegment {
  type: "text";
  content: string;
}

export interface CitationSegment {
  type: "citation";
  content: string;
  page: number;
}

export type AnswerSegment = TextSegment | CitationSegment;

export interface ParsedAnswer {
  segments: AnswerSegment[];
  citedPages: number[];
}

/**
 * Parses assistant response text to find natural page citations
 * like "Page 2" or "page 4", producing inline text segments and
 * a deduplicated list of cited pages.
 */
export function parseAnswerCitations(text: string): ParsedAnswer {
  if (!text) {
    return { segments: [], citedPages: [] };
  }

  const regex = /\b[Pp]ages?\s+(\d+)\b/g;
  let lastIndex = 0;
  const segments: AnswerSegment[] = [];
  const pagesSet = new Set<number>();
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        type: "text",
        content: text.slice(lastIndex, match.index),
      });
    }

    const pageNum = parseInt(match[1], 10);
    if (!isNaN(pageNum) && pageNum > 0) {
      pagesSet.add(pageNum);
      segments.push({
        type: "citation",
        content: match[0],
        page: pageNum,
      });
    } else {
      segments.push({
        type: "text",
        content: match[0],
      });
    }

    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    segments.push({
      type: "text",
      content: text.slice(lastIndex),
    });
  }

  return {
    segments,
    citedPages: Array.from(pagesSet).sort((a, b) => a - b),
  };
}
