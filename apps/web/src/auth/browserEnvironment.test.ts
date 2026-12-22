import { afterEach, describe, expect, it } from "vitest";

import {
  clientAppVersion,
  formatClientLabelFromType,
  formatDeviceChannel,
  formatDeviceClientOs,
  formatDeviceTitle,
  parseBrowserEnvironment,
  parseClientBrowserEnvironment,
} from "./browserEnvironment";

describe("parseBrowserEnvironment", () => {
  it("builds Web Chrome title for Safari on macOS", () => {
    const env = parseBrowserEnvironment(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    );
    expect(env.clientType).toBe("safari");
    expect(env.deviceName).toBe("Web Safari");
    expect(env.platformOsLabel).toBe("Web · Safari · macOS");
    expect(env.hardwareLabel).toBe("macOS");
    expect(env.fingerprint).toBe("web_app-safari-macos-10.15.7");
  });

  it("detects Yandex Browser before Chrome", () => {
    const env = parseBrowserEnvironment(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 YaBrowser/24.1.0.0 Safari/537.36",
    );
    expect(env.clientType).toBe("yandex");
    expect(env.deviceName).toBe("Web Yandex");
    expect(env.fingerprint).toBe("web_app-yandex-macos-10.15.7");
  });

  it("detects Chrome on macOS", () => {
    const env = parseBrowserEnvironment(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );
    expect(env.clientType).toBe("chrome");
    expect(env.deviceName).toBe("Web Chrome");
    expect(env.fingerprint).toBe("web_app-chrome-macos-10.15.7");
  });

  it("detects Firefox with a distinct fingerprint from Chrome", () => {
    const env = parseBrowserEnvironment(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0",
    );
    expect(env.clientType).toBe("firefox");
    expect(env.deviceName).toBe("Web Firefox");
    expect(env.fingerprint).toBe("web_app-firefox-macos-10.15");
    expect(env.fingerprint).not.toBe(
      parseBrowserEnvironment(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      ).fingerprint,
    );
  });

  it("uses browser id on mobile web fingerprints", () => {
    const env = parseBrowserEnvironment(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    );
    expect(env.channel).toBe("Mobile");
    expect(env.clientType).toBe("safari");
    expect(env.deviceName).toBe("Mobile iOS");
    expect(env.fingerprint).toBe("mobile_app-safari-ios-17.0");
  });

  it("accepts an Extension channel override for fingerprint prefix", () => {
    const env = parseBrowserEnvironment(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      { channel: "Extension" },
    );
    expect(env.channel).toBe("Extension");
    expect(env.clientType).toBe("chrome");
    expect(env.deviceName).toBe("Extension Chrome");
    expect(env.platformOsLabel).toBe("Extension · Chrome · macOS");
    expect(env.fingerprint).toBe("extension-chrome-macos-10.15.7");
  });
});

describe("formatClientLabelFromType", () => {
  it("maps known client types", () => {
    expect(formatClientLabelFromType("safari")).toBe("Safari");
    expect(formatClientLabelFromType("yandex")).toBe("Yandex");
    expect(formatClientLabelFromType("web")).toBe("Web");
    expect(formatClientLabelFromType("desktop")).toBe("App");
    expect(formatClientLabelFromType("desktop_app")).toBe("App");
  });
});

describe("formatDeviceClientOs / formatDeviceTitle", () => {
  it("infers Web · Chrome · macOS from legacy UA device_name when fields are unknown", () => {
    const device = {
      device_name:
        "Web · Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      client_type: "web",
      os_name: "unknown",
      platform: "unknown",
    };
    expect(formatDeviceClientOs(device)).toBe("Web · Chrome · macOS");
    expect(formatDeviceTitle(device)).toBe("Web Chrome");
  });

  it("keeps Extension channel from fingerprint even when UA looks like Web", () => {
    const device = {
      device_name: "Extension Chrome",
      client_type: "chrome",
      os_name: "macOS",
      device_fingerprint: "extension-chrome-macos-10.15.7",
      user_agent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    };
    expect(formatDeviceChannel(device)).toBe("Extension");
    expect(formatDeviceTitle(device)).toBe("Extension Chrome");
    expect(formatDeviceClientOs(device)).toBe("Extension · Chrome · macOS");
  });

  it("keeps Extension channel from fingerprint when device was renamed", () => {
    const device = {
      device_name: "My laptop",
      client_type: "chrome",
      os_name: "Linux",
      device_fingerprint: "extension-chrome-linux-unknown",
      user_agent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    };
    expect(formatDeviceChannel(device)).toBe("Extension");
    expect(formatDeviceTitle(device)).toBe("My laptop");
    expect(formatDeviceClientOs(device)).toBe("Extension · Chrome · Linux");
  });

  it("maps desktop_app client_type to Desktop channel", () => {
    const device = {
      device_name: "Okkey Desktop",
      client_type: "desktop_app",
      os_name: "macOS",
      platform: "desktop",
    };
    expect(formatDeviceChannel(device)).toBe("Desktop");
    expect(formatClientLabelFromType("desktop_app")).toBe("App");
    expect(formatDeviceClientOs(device)).toBe("Desktop · App · macOS");
  });

  it("shortens stored legacy full title", () => {
    const device = {
      device_name: "Web macOS - Chrome",
      client_type: "chrome",
      os_name: "macOS",
    };
    expect(formatDeviceTitle(device)).toBe("Web Chrome");
    expect(formatDeviceClientOs(device)).toBe("Web · Chrome · macOS");
  });

  it("rebuilds title from legacy short device_name", () => {
    expect(
      formatDeviceTitle({
        device_name: "macOS",
        client_type: "chrome",
        os_name: "macOS",
        platform: "desktop",
      }),
    ).toBe("Web Chrome");
  });

  it("keeps user rename instead of auto title", () => {
    expect(
      formatDeviceTitle({
        device_name: "Alexander",
        client_type: "chrome",
        os_name: "macOS",
        user_agent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      }),
    ).toBe("Alexander");
  });

  it("builds Desktop / Mobile short titles", () => {
    expect(
      parseBrowserEnvironment("", { channel: "Desktop" }).deviceName,
    ).toMatch(/^Desktop /);
    expect(
      formatDeviceTitle({
        device_name: "Desktop Windows 11 - App",
        client_type: "desktop",
        os_name: "Windows 11",
        platform: "desktop",
      }),
    ).toBe("Desktop Windows 11");
  });
});

describe("parseClientBrowserEnvironment", () => {
  afterEach(() => {
    delete window.__OKKEY_RUNTIME__;
  });

  it("honors runtime Desktop channel for fingerprints and app_version", () => {
    window.__OKKEY_RUNTIME__ = { channel: "Desktop" };
    const env = parseClientBrowserEnvironment(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );
    expect(env.channel).toBe("Desktop");
    expect(env.fingerprint.startsWith("desktop_app-")).toBe(true);
    expect(clientAppVersion()).toBe("desktop");
  });
});
