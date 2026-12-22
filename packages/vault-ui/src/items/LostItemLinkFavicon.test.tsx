import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import LostItemLinkFavicon from "./LostItemLinkFavicon.js";

describe("LostItemLinkFavicon", () => {
  it("renders a neutral broken-link icon, never a monogram", () => {
    const html = renderToStaticMarkup(<LostItemLinkFavicon size={32} />);
    expect(html).toContain('data-testid="lost-item-link-favicon"');
    expect(html).toContain("<svg");
    // Login-style monograms are uppercase alphanumeric in a font-semibold span.
    expect(html).not.toMatch(/font-semibold[^>]*>\s*[A-Z0-9]{1,2}\s*</);
  });
});
