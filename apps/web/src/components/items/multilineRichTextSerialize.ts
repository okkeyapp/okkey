import type { Editor, JSONContent } from "@tiptap/core";

import {
  EMPTY_PARAGRAPH_MARK,
  isEmptyParagraphText,
  normalizeSerializedMarkdown,
} from "./multilineRichTextMarkdown";

type MarkdownStorage = {
  getMarkdown?: () => string;
  serializer?: { serialize: (content: unknown) => string };
};

function patchEmptyParagraphsInJson(node: JSONContent): JSONContent {
  if (node.type === "paragraph") {
    const text = (node.content ?? []).map((child) => (child.text ?? "")).join("");
    if (!node.content || node.content.length === 0 || isEmptyParagraphText(text)) {
      return {
        type: "paragraph",
        content: [{ type: "text", text: EMPTY_PARAGRAPH_MARK }],
      };
    }
  }
  if (!node.content) {
    return node;
  }
  return {
    ...node,
    content: node.content.map(patchEmptyParagraphsInJson),
  };
}

/** Serialize editor JSON to stored markdown (empty-para markers decoded + ends trimmed). */
export function serializeMultilineRichTextMarkdown(editor: Editor): string {
  const storage = editor.storage as { markdown?: MarkdownStorage };
  const patched = patchEmptyParagraphsInJson(editor.getJSON());
  try {
    const doc = editor.schema.nodeFromJSON(patched);
    if (storage.markdown?.serializer?.serialize) {
      return normalizeSerializedMarkdown(storage.markdown.serializer.serialize(doc));
    }
  } catch {
    // Fall through to default getMarkdown.
  }
  return normalizeSerializedMarkdown(storage.markdown?.getMarkdown?.() ?? editor.getText());
}
