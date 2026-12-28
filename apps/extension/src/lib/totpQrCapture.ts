import type { TotpQrScanOutcome } from "@okkey/vault-ui/key-form/otpauthTotpUri";

import { scanImageForTotp, type QrImage } from "./totpQrDecode.ts";

/** Decode a `data:image/...;base64,` URL into a Blob without any network access. */
export function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s.exec(dataUrl);
  if (!match) {
    throw new Error("Unsupported capture format");
  }
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: match[1] });
}

async function dataUrlToQrImage(dataUrl: string): Promise<QrImage> {
  const bitmap = await createImageBitmap(dataUrlToBlob(dataUrl));
  try {
    const { width, height } = bitmap;
    // Service workers (Chromium) have OffscreenCanvas; Firefox event pages have a DOM canvas.
    const canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(width, height)
        : Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d", { willReadFrequently: true }) as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (!context) {
      throw new Error("Canvas unavailable");
    }
    context.drawImage(bitmap, 0, 0);
    const imageData = context.getImageData(0, 0, width, height);
    return { data: imageData.data, width, height };
  } finally {
    bitmap.close();
  }
}

/**
 * Capture the visible area of the active tab in `windowId` and look for a TOTP QR code.
 * Everything stays inside the extension: the screenshot is never stored, logged or sent anywhere.
 */
export async function scanVisibleTabForTotpQr(windowId: number): Promise<TotpQrScanOutcome> {
  let image: QrImage;
  try {
    const dataUrl = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
    image = await dataUrlToQrImage(dataUrl);
  } catch {
    // Restricted pages (browser internals, extension stores) reject the capture.
    return { ok: false, error: "capture-failed" };
  }
  try {
    return scanImageForTotp(image);
  } catch {
    return { ok: false, error: "capture-failed" };
  }
}
