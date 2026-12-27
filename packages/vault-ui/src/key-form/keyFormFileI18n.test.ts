import { describe, expect, it } from "vitest";

import { createKeyFormEditorMessages } from "./keyFormI18n.js";

describe("key form file attachment messages", () => {
  it("uses the localized open label for attachments", () => {
    expect(createKeyFormEditorMessages("en").file.open).toBe("Open");
    expect(createKeyFormEditorMessages("ru").file.open).toBe("Открыть");
  });
});
