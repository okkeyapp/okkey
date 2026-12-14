/** Invisible placeholder so empty paragraphs survive markdown round-trips. */
export const EMPTY_PARAGRAPH_MARK = "\u00a0";

export function isEmptyParagraphText(text: string): boolean {
  return text.length === 0 || text === EMPTY_PARAGRAPH_MARK || text === "\u00A0";
}

/**
 * Turn runs of blank lines into nbsp-only paragraphs so markdown parsers
 * do not collapse consecutive empty blocks.
 */
export function encodeMarkdownBlankLines(markdown: string): string {
  if (!markdown) {
    return markdown;
  }
  return markdown.replace(/\n{2,}/g, (match) => {
    const emptyCount = match.length - 2;
    if (emptyCount <= 0) {
      return "\n\n";
    }
    const empties = Array.from({ length: emptyCount }, () => EMPTY_PARAGRAPH_MARK).join("\n\n");
    return `\n\n${empties}\n\n`;
  });
}

/**
 * Inverse of {@link encodeMarkdownBlankLines}: restore plain blank lines from
 * nbsp-only paragraph markers produced while editing / serializing.
 *
 * Implemented without nested regex quantifiers (avoids ReDoS / CodeQL alerts).
 */
export function decodeMarkdownBlankLines(markdown: string): string {
  if (!markdown) {
    return markdown;
  }

  const parts = markdown.split("\n\n");
  let start = 0;
  let end = parts.length;

  while (start < end && isEmptyParagraphText(parts[start] ?? "")) {
    start += 1;
  }
  while (end > start && isEmptyParagraphText(parts[end - 1] ?? "")) {
    end -= 1;
  }

  if (start >= end) {
    return "";
  }

  let out = parts[start] ?? "";
  let index = start + 1;
  while (index < end) {
    const part = parts[index] ?? "";
    if (isEmptyParagraphText(part)) {
      let markers = 0;
      while (index < end && isEmptyParagraphText(parts[index] ?? "")) {
        markers += 1;
        index += 1;
      }
      // K marker / blank parts between content → K extra newlines beyond `\n\n`.
      out += "\n".repeat(markers + 2);
      if (index < end) {
        out += parts[index] ?? "";
        index += 1;
      }
      continue;
    }
    out += `\n\n${part}`;
    index += 1;
  }

  return out;
}

/**
 * Clean markdown emitted by the rich editor: decode empty-paragraph sentinels
 * and drop leading/trailing whitespace (including nbsp and blank lines).
 * Intentional internal blank lines are preserved.
 */
export function normalizeSerializedMarkdown(markdown: string): string {
  if (!markdown) {
    return markdown;
  }
  return decodeMarkdownBlankLines(markdown).replace(/^\s+|\s+$/g, "");
}
