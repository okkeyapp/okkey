import { describe, expect, it } from "vitest";

import { alignLoopbackApiBaseUrl, isLoopbackHostname } from "./loopbackHost";

describe("isLoopbackHostname", () => {
  it("accepts only localhost and 127.0.0.1", () => {
    expect(isLoopbackHostname("localhost")).toBe(true);
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("LOCALHOST")).toBe(true);
    expect(isLoopbackHostname("::1")).toBe(false);
    expect(isLoopbackHostname("example.com")).toBe(false);
    expect(isLoopbackHostname("localhost.example.com")).toBe(false);
    expect(isLoopbackHostname("192.168.0.1")).toBe(false);
  });
});

describe("alignLoopbackApiBaseUrl", () => {
  it("rewrites localhost API host to 127.0.0.1 when the page is 127.0.0.1", () => {
    expect(alignLoopbackApiBaseUrl("http://localhost:4000", "127.0.0.1")).toBe(
      "http://127.0.0.1:4000",
    );
  });

  it("rewrites 127.0.0.1 API host to localhost when the page is localhost", () => {
    expect(alignLoopbackApiBaseUrl("http://127.0.0.1:4000", "localhost")).toBe(
      "http://localhost:4000",
    );
  });

  it("keeps matching loopback hosts unchanged", () => {
    expect(alignLoopbackApiBaseUrl("http://localhost:4000", "localhost")).toBe(
      "http://localhost:4000",
    );
    expect(alignLoopbackApiBaseUrl("http://127.0.0.1:4000", "127.0.0.1")).toBe(
      "http://127.0.0.1:4000",
    );
  });

  it("does not rewrite non-loopback API or page hosts", () => {
    expect(alignLoopbackApiBaseUrl("http://localhost:4000", "example.com")).toBe(
      "http://localhost:4000",
    );
    expect(alignLoopbackApiBaseUrl("https://api.example.com", "127.0.0.1")).toBe(
      "https://api.example.com",
    );
    expect(alignLoopbackApiBaseUrl("http://192.168.1.5:4000", "127.0.0.1")).toBe(
      "http://192.168.1.5:4000",
    );
  });

  it("preserves path and does not touch empty same-origin bases", () => {
    expect(alignLoopbackApiBaseUrl("http://localhost:4000/api", "127.0.0.1")).toBe(
      "http://127.0.0.1:4000/api",
    );
    expect(alignLoopbackApiBaseUrl("", "127.0.0.1")).toBe("");
  });
});
