import type { DeviceChannel } from "@okkey/ui";

/**
 * Runtime config injected for Docker / desktop shells.
 * Desktop sets `channel: "Desktop"` so device fingerprints use `desktop_app-…`.
 */
export type OkkeyRuntimeConfig = {
  apiBaseUrl?: string;
  /** When set (e.g. desktop webview), overrides UA-based device channel. */
  channel?: DeviceChannel | string;
};

declare global {
  interface Window {
    __OKKEY_RUNTIME__?: OkkeyRuntimeConfig;
  }
}

const DEVICE_CHANNELS = new Set<DeviceChannel>(["Web", "Mobile", "Desktop", "Extension"]);

/**
 * Device channel from runtime inject or Vite env (desktop `tauri dev` / build).
 * Browser-only Vite sessions leave this undefined so fingerprints stay `web_app-…`.
 */
export function getRuntimeDeviceChannel(): DeviceChannel | undefined {
  if (typeof window !== "undefined") {
    const runtimeChannel = window.__OKKEY_RUNTIME__?.channel;
    const parsed = parseDeviceChannel(runtimeChannel);
    if (parsed) {
      return parsed;
    }
  }

  const fromEnv = import.meta.env.VITE_OKKEY_DEVICE_CHANNEL;
  return parseDeviceChannel(typeof fromEnv === "string" ? fromEnv : undefined);
}

export function parseDeviceChannel(value: unknown): DeviceChannel | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  // Accept exact DeviceChannel labels.
  if (DEVICE_CHANNELS.has(trimmed as DeviceChannel)) {
    return trimmed as DeviceChannel;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "desktop" || lower === "desktop_app") {
    return "Desktop";
  }
  if (lower === "extension") {
    return "Extension";
  }
  if (lower === "mobile" || lower === "mobile_app") {
    return "Mobile";
  }
  if (lower === "web" || lower === "web_app") {
    return "Web";
  }
  return undefined;
}
