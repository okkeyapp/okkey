import { afterEach, describe, expect, it, vi } from "vitest";

import { getApiBaseUrl, resolveApiBaseUrl } from "./apiBaseUrl";

describe("resolveApiBaseUrl", () => {
  it("accepts absolute http origins", () => {
    expect(resolveApiBaseUrl("https://api.example.com/")).toBe("https://api.example.com");
  });
});

describe("getApiBaseUrl runtime override", () => {
  afterEach(() => {
    delete window.__OKKEY_RUNTIME__;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("prefers window.__OKKEY_RUNTIME__.apiBaseUrl over Vite env", () => {
    window.__OKKEY_RUNTIME__ = { apiBaseUrl: "https://runtime.example.com" };
    expect(getApiBaseUrl()).toBe("https://runtime.example.com");
  });

  it("reads apiBaseUrl from a non-writable desktop-style __OKKEY_RUNTIME__", () => {
    Object.defineProperty(window, "__OKKEY_RUNTIME__", {
      value: { apiBaseUrl: "https://desktop.example.com" },
      writable: false,
      configurable: true,
      enumerable: true,
    });
    expect(getApiBaseUrl()).toBe("https://desktop.example.com");
  });

  it("treats explicit empty runtime apiBaseUrl as same-origin (does not fall through to Vite)", () => {
    window.__OKKEY_RUNTIME__ = { apiBaseUrl: "" };
    // Even if Vite env were localhost, runtime empty must win as same-origin.
    expect(getApiBaseUrl()).toBe("");
  });

  it("aligns localhost apiBaseUrl to page host 127.0.0.1", () => {
    vi.stubGlobal("location", {
      ...window.location,
      hostname: "127.0.0.1",
      host: "127.0.0.1:8080",
      origin: "http://127.0.0.1:8080",
      href: "http://127.0.0.1:8080/setup",
    });
    window.__OKKEY_RUNTIME__ = { apiBaseUrl: "http://localhost:4000" };
    expect(getApiBaseUrl()).toBe("http://127.0.0.1:4000");
  });

  it("keeps localhost apiBaseUrl when the page is also localhost", () => {
    vi.stubGlobal("location", {
      ...window.location,
      hostname: "localhost",
      host: "localhost:8080",
      origin: "http://localhost:8080",
      href: "http://localhost:8080/setup",
    });
    window.__OKKEY_RUNTIME__ = { apiBaseUrl: "http://localhost:4000" };
    expect(getApiBaseUrl()).toBe("http://localhost:4000");
  });
});
