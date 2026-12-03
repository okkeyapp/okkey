import { describe, expect, it } from "vitest";
import { normalizeFieldValue } from "@okkey/types";

describe("FieldValueNote.richTextEditor validation", () => {
  it("persists richTextEditor only when false", () => {
    const off = normalizeFieldValue("note", { kind: "note", note: "hi", richTextEditor: false });
    expect(off).toEqual({ kind: "note", note: "hi", richTextEditor: false });

    const on = normalizeFieldValue("note", { kind: "note", note: "hi", richTextEditor: true });
    expect(on).toEqual({ kind: "note", note: "hi" });

    const omitted = normalizeFieldValue("note", { kind: "note", note: "hi" });
    expect(omitted).toEqual({ kind: "note", note: "hi" });
  });

  it("keeps disableClickCopy alongside richTextEditor", () => {
    const value = normalizeFieldValue("note", {
      kind: "note",
      note: "x",
      disableClickCopy: true,
      richTextEditor: false,
    });
    expect(value).toEqual({
      kind: "note",
      note: "x",
      disableClickCopy: true,
      richTextEditor: false,
    });
  });

  it("persists disableClickCopy false when click-to-copy is enabled", () => {
    const value = normalizeFieldValue("note", {
      kind: "note",
      note: "x",
      disableClickCopy: false,
    });
    expect(value).toEqual({ kind: "note", note: "x", disableClickCopy: false });
  });
});
