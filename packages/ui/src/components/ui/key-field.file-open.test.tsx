import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { serializeKeyFieldFileValue } from "../../lib/key-field-file.js";
import { KeyField } from "./key-field.js";

const fileValue = serializeKeyFieldFileValue({
  attachmentId: "att-1",
  name: "passport.pdf",
  mimeType: "application/pdf",
  sizeBytes: 2048,
});

describe("KeyField file open label", () => {
  it("renders the provided localized open label for an attached file", () => {
    const html = renderToStaticMarkup(
      <KeyField
        label="File"
        value={fileValue}
        mode="view"
        fileValue
        isHoverLocked
        fileOpenLabel="Открыть"
      />,
    );

    expect(html).toContain("Открыть");
    expect(html).not.toContain(">Open<");
  });
});
