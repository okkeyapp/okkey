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
 */
export function decodeMarkdownBlankLines(markdown: string): string {
  if (!markdown) {
    return markdown;
  }

  // Fully wrapped markers: "\n\n\u00a0\n\n" (+ repeats) → extra blank lines.
  let result = markdown.replace(/(?:\n\n(?:\u00a0|\u00A0))+\n\n/g, (match) => {
    const count = (match.match(/\u00a0|\u00A0/g) ?? []).length;
    return "\n".repeat(count + 2);
  });

  // Trailing markers without a following paragraph break (common TipTap empty para).
  result = result.replace(/(?:\n\n(?:\u00a0|\u00A0))+$/g, "");

  // Leading markers before the first real paragraph.
  result = result.replace(/^(?:(?:\u00a0|\u00A0)\n\n)+/g, "");
  result = result.replace(/^(?:\n\n(?:\u00a0|\u00A0))+/g, "");

  return result;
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
