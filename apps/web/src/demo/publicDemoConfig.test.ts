import { beforeEach, describe, expect, it, vi } from "vitest";

const { getMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
}));

vi.mock("../api/client", () => ({
  createPublicApiClient: () => ({
    get: getMock,
  }),
}));

import {
  loadPublicDemoConfig,
  parsePublicDemoResponse,
  resetPublicDemoConfigCache,
} from "./publicDemoConfig";

describe("parsePublicDemoResponse", () => {
  it("accepts enabled demo credentials and ignores extra fields", () => {
    expect(
      parsePublicDemoResponse({
        enabled: true,
        email: " demo@example.com ",
        masterPassword: "demo-secret",
        requestId: "req-1",
      }),
    ).toEqual({ email: "demo@example.com", masterPassword: "demo-secret" });
  });

  it("rejects disabled, incomplete, or invalid payloads", () => {
    expect(parsePublicDemoResponse(null)).toBeNull();
    expect(parsePublicDemoResponse({ enabled: false, email: "a@b.c", masterPassword: "x" })).toBeNull();
    expect(parsePublicDemoResponse({ enabled: true, email: "", masterPassword: "x" })).toBeNull();
    expect(parsePublicDemoResponse({ enabled: true, email: "a@b.c", masterPassword: "" })).toBeNull();
    expect(parsePublicDemoResponse({ enabled: true, email: "a@b.c" })).toBeNull();
  });
});

describe("loadPublicDemoConfig", () => {
  beforeEach(() => {
    resetPublicDemoConfigCache();
    getMock.mockReset();
  });

  it("caches an enabled demo response across calls", async () => {
    getMock.mockResolvedValue({
      enabled: true,
      email: "demo@example.com",
      masterPassword: "demo-pass",
    });

    const first = await loadPublicDemoConfig();
    const second = await loadPublicDemoConfig();

    expect(first).toEqual({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    expect(second).toEqual(first);
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenCalledWith("/public/demo");
  });

  it("treats probe failures as disabled without throwing", async () => {
    getMock.mockRejectedValue(new Error("404"));

    await expect(loadPublicDemoConfig()).resolves.toEqual({ status: "disabled" });
    await expect(loadPublicDemoConfig()).resolves.toEqual({ status: "disabled" });
    expect(getMock).toHaveBeenCalledTimes(1);
  });
});
