import { afterEach, describe, expect, it, vi } from "vitest";

import { getRuntimeDeviceChannel, parseDeviceChannel } from "./okkeyRuntime";

describe("parseDeviceChannel", () => {
  it("accepts DeviceChannel labels and common aliases", () => {
    expect(parseDeviceChannel("Desktop")).toBe("Desktop");
    expect(parseDeviceChannel("desktop_app")).toBe("Desktop");
    expect(parseDeviceChannel("Extension")).toBe("Extension");
    expect(parseDeviceChannel("web")).toBe("Web");
    expect(parseDeviceChannel("")).toBeUndefined();
    expect(parseDeviceChannel("nope")).toBeUndefined();
  });
});

describe("getRuntimeDeviceChannel", () => {
  afterEach(() => {
    delete window.__OKKEY_RUNTIME__;
    vi.unstubAllEnvs();
  });

  it("reads Desktop from window.__OKKEY_RUNTIME__", () => {
    window.__OKKEY_RUNTIME__ = { channel: "Desktop", apiBaseUrl: "http://localhost:4000" };
    expect(getRuntimeDeviceChannel()).toBe("Desktop");
  });

  it("falls back to VITE_OKKEY_DEVICE_CHANNEL when runtime channel is absent", () => {
    delete window.__OKKEY_RUNTIME__;
    vi.stubEnv("VITE_OKKEY_DEVICE_CHANNEL", "Desktop");
    expect(getRuntimeDeviceChannel()).toBe("Desktop");
  });

  it("returns undefined for ordinary web sessions", () => {
    delete window.__OKKEY_RUNTIME__;
    vi.stubEnv("VITE_OKKEY_DEVICE_CHANNEL", "");
    expect(getRuntimeDeviceChannel()).toBeUndefined();
  });
});
