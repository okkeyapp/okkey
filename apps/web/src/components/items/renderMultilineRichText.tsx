import type { KeyFormMultilineRichTextRenderProps } from "@okkey/vault-ui";

import { MultilineRichTextEditor } from "./MultilineRichTextEditor";

/** TipTap editor injected into KeyFormEditor for multiline-text (web only). */
export function renderMultilineRichText(props: KeyFormMultilineRichTextRenderProps) {
  return (
    <MultilineRichTextEditor
      value={props.value}
      onChange={props.onChange}
      placeholder={props.placeholder}
      autoFocus={props.autoFocus}
      editable={props.mode === "edit"}
      surface={props.sectionVariant === "additional" ? "additional" : "primary"}
    />
  );
}
