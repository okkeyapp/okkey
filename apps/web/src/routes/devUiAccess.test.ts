import { describe, expect, it } from "vitest";

import { isDevUiGalleryEnabled } from "./devUiAccess";

describe("isDevUiGalleryEnabled", () => {
  it.each(["localhost", "127.0.0.1", "[::1]", "::1", "d3v.okkey.io", "D3V.Okkey.IO", "LOCALHOST"])(
    "allows %s in a production build",
    (hostname) => {
      expect(isDevUiGalleryEnabled({ hostname, isDev: false })).toBe(true);
    },
  );

  it.each([
    "demo.okkey.io",
    "okkey.zzzoryn.ru",
    "vault.example.com",
    "okkey.io",
    "d3v.okkey.io.evil.com",
    "notd3v.okkey.io",
    "xd3v.okkey.io",
    "evil-d3v.okkey.io",
    "",
  ])("rejects %j in a production build", (hostname) => {
    expect(isDevUiGalleryEnabled({ hostname, isDev: false })).toBe(false);
  });

  it("allows any host when running the dev server", () => {
    expect(isDevUiGalleryEnabled({ hostname: "demo.okkey.io", isDev: true })).toBe(true);
    expect(isDevUiGalleryEnabled({ hostname: "", isDev: true })).toBe(true);
  });
});
