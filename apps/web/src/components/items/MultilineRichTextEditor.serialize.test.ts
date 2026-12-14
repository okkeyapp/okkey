import { Editor } from "@tiptap/core";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import Underline from "@tiptap/extension-underline";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { afterEach, describe, expect, it } from "vitest";

import { encodeMarkdownBlankLines, EMPTY_PARAGRAPH_MARK } from "./multilineRichTextMarkdown";
import { serializeMultilineRichTextMarkdown } from "./multilineRichTextSerialize";

const REPRO_EXPECTED = "plain line one\n\n**bold part** *italic part*\n\n- list item";

function createEditor(content: string | Record<string, unknown>) {
  return new Editor({
    element: document.createElement("div"),
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, codeBlock: {} }),
      Underline,
      Highlight,
      Link.configure({ openOnClick: false, autolink: true, defaultProtocol: "https" }),
      Markdown.configure({
        html: false,
        tightLists: true,
        bulletListMarker: "-",
        linkify: false,
        breaks: false,
        transformPastedText: true,
        transformCopiedText: true,
      }),
    ],
    content: typeof content === "string" ? encodeMarkdownBlankLines(content) : content,
  });
}

const editors: Editor[] = [];

afterEach(() => {
  while (editors.length > 0) {
    editors.pop()?.destroy();
  }
});

describe("serializeMultilineRichTextMarkdown", () => {
  it("serializes the TSK-480 repro doc without leading/trailing padding", () => {
    const editor = createEditor({
      type: "doc",
      content: [
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "plain line one" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", marks: [{ type: "bold" }], text: "bold part" },
            { type: "text", text: " " },
            { type: "text", marks: [{ type: "italic" }], text: "italic part" },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "list item" }] }],
            },
          ],
        },
        { type: "paragraph" },
      ],
    });
    editors.push(editor);

    expect(serializeMultilineRichTextMarkdown(editor)).toBe(REPRO_EXPECTED);
  });

  it("keeps intentional internal blank lines across edit/save round-trips", () => {
    const withBlanks = "line one\n\n\nline two\n\n\n\nline three";
    let value = withBlanks;

    for (let i = 0; i < 3; i++) {
      const editor = createEditor(value);
      editors.push(editor);
      // TipTap often keeps a trailing empty paragraph after list/enter edits.
      editor.commands.setContent({
        type: "doc",
        content: [...(editor.getJSON().content ?? []), { type: "paragraph" }],
      });
      value = serializeMultilineRichTextMarkdown(editor);
    }

    expect(value).toBe(withBlanks);
    expect(value).not.toContain(EMPTY_PARAGRAPH_MARK);
  });

  it("does not accumulate trailing empty-paragraph markers on repeated save", () => {
    let value = REPRO_EXPECTED;

    for (let i = 0; i < 4; i++) {
      const editor = createEditor(value);
      editors.push(editor);
      editor.commands.setContent({
        type: "doc",
        content: [...(editor.getJSON().content ?? []), { type: "paragraph" }],
      });
      value = serializeMultilineRichTextMarkdown(editor);
    }

    expect(value).toBe(REPRO_EXPECTED);
    expect(value.endsWith("\n")).toBe(false);
    expect(value.startsWith(" ")).toBe(false);
    expect(value).not.toContain(EMPTY_PARAGRAPH_MARK);
  });
});
