import { describe, expect, it } from "vitest";

import { resolveOpenWebsiteUrl } from "./openWebsiteUrl.js";

describe("resolveOpenWebsiteUrl", () => {
  it("accepts http and https URLs", () => {
    expect(resolveOpenWebsiteUrl("https://example.com/path?q=1")).toBe("https://example.com/path?q=1");
    expect(resolveOpenWebsiteUrl("http://example.com")).toBe("http://example.com");
  });

  it("rejects non-http(s) schemes without throwing", () => {
    expect(resolveOpenWebsiteUrl("data:text/html,<h1>hi</h1>")).toBeNull();
    expect(resolveOpenWebsiteUrl("file:///etc/passwd")).toBeNull();
    expect(resolveOpenWebsiteUrl("javascript:alert(1)")).toBeNull();
    expect(resolveOpenWebsiteUrl("blob:https://example.com/uuid")).toBeNull();
    expect(resolveOpenWebsiteUrl("myapp://open")).toBeNull();
  });

  it("rejects malformed and empty values without throwing", () => {
    expect(resolveOpenWebsiteUrl("")).toBeNull();
    expect(resolveOpenWebsiteUrl("   ")).toBeNull();
    expect(resolveOpenWebsiteUrl("example.com")).toBeNull();
    expect(resolveOpenWebsiteUrl("https://")).toBeNull();
  });
});
