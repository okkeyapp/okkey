import { describe, expect, it } from "vitest";

import {
  EMPTY_PARAGRAPH_MARK,
  decodeMarkdownBlankLines,
  encodeMarkdownBlankLines,
  normalizeSerializedMarkdown,
} from "./multilineRichTextMarkdown";

/** Repro content from TSK-480 (after TipTap serialize with empty-para markers). */
const REPRO_PADDED =
  `${EMPTY_PARAGRAPH_MARK}\n\nplain line one\n\n**bold part** *italic part*\n\n- list item\n\n${EMPTY_PARAGRAPH_MARK}`;

const REPRO_EXPECTED = "plain line one\n\n**bold part** *italic part*\n\n- list item";

describe("multilineRichTextMarkdown", () => {
  it("strips the TSK-480 leading nbsp and trailing blank+nbsp padding", () => {
    expect(normalizeSerializedMarkdown(REPRO_PADDED)).toBe(REPRO_EXPECTED);
  });

  it("keeps intentional internal blank lines when decoding encode markers", () => {
    const withBlanks = "line one\n\n\nline two\n\n\n\nline three";
    const encoded = encodeMarkdownBlankLines(withBlanks);
    expect(encoded).toContain(EMPTY_PARAGRAPH_MARK);
    expect(decodeMarkdownBlankLines(encoded)).toBe(withBlanks);
    expect(normalizeSerializedMarkdown(encoded)).toBe(withBlanks);
  });

  it("does not accumulate padding across encode → normalize cycles", () => {
    let value = REPRO_EXPECTED;
    for (let i = 0; i < 5; i++) {
      // Simulate TipTap leaving a trailing empty paragraph that becomes nbsp on serialize.
      const dirty = `${encodeMarkdownBlankLines(value)}\n\n${EMPTY_PARAGRAPH_MARK}`;
      value = normalizeSerializedMarkdown(dirty);
    }
    expect(value).toBe(REPRO_EXPECTED);
  });

  it("normalizes already-padded stored values only on the serialize path", () => {
    const stored = ` ${EMPTY_PARAGRAPH_MARK}\n\n${REPRO_EXPECTED}\n\n \n`;
    expect(normalizeSerializedMarkdown(stored)).toBe(REPRO_EXPECTED);
  });

  it("returns empty string for whitespace-only / marker-only input", () => {
    expect(normalizeSerializedMarkdown("")).toBe("");
    expect(normalizeSerializedMarkdown(`\n\n${EMPTY_PARAGRAPH_MARK}\n\n`)).toBe("");
    expect(normalizeSerializedMarkdown(`   ${EMPTY_PARAGRAPH_MARK}  `)).toBe("");
  });

  it("preserves inline spacing inside lines", () => {
    const md = "alpha  beta\n\n**bold** *italic*";
    expect(normalizeSerializedMarkdown(md)).toBe(md);
  });
});
