import type { TotpQrScanOutcome } from "@okkey/vault-ui/key-form/otpauthTotpUri";
import { parseOtpauthTotpUri, totpQrScanOutcomeFromParse } from "@okkey/vault-ui/key-form/otpauthTotpUri";
import jsQR from "jsqr";

/** RGBA pixels, same layout as the browser `ImageData`. */
export type QrImage = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

/** Safety cap when several QR codes (or noise) are present on one screenshot. */
const MAX_CODES_PER_PASS = 8;

/**
 * Passes tried in order. Screenshots are captured at device resolution, so a full-size pass
 * comes first; downscaled retries help with very large or moire-affected codes.
 */
const SCAN_SCALES = [1, 0.5, 0.25] as const;

/** Minimum side length (px) worth handing to the decoder after downscaling. */
const MIN_SCALED_SIDE = 64;

/** Regions smaller than this are not split further. */
const MIN_REGION_SIDE = 200;

/** Average-pool the image by `scale` (0 < scale < 1). Pure, runs in workers and in tests. */
export function downscaleQrImage(image: QrImage, scale: number): QrImage {
  if (scale >= 1) {
    return image;
  }
  const width = Math.max(1, Math.floor(image.width * scale));
  const height = Math.max(1, Math.floor(image.height * scale));
  const out = new Uint8ClampedArray(width * height * 4);
  const stepX = image.width / width;
  const stepY = image.height / height;

  for (let y = 0; y < height; y += 1) {
    const y0 = Math.floor(y * stepY);
    const y1 = Math.min(image.height, Math.max(y0 + 1, Math.floor((y + 1) * stepY)));
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.floor(x * stepX);
      const x1 = Math.min(image.width, Math.max(x0 + 1, Math.floor((x + 1) * stepX)));
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const i = (sy * image.width + sx) * 4;
          r += image.data[i];
          g += image.data[i + 1];
          b += image.data[i + 2];
          count += 1;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = r / count;
      out[o + 1] = g / count;
      out[o + 2] = b / count;
      out[o + 3] = 255;
    }
  }
  return { data: out, width, height };
}

/** Copy a sub-rectangle of the image. */
export function cropQrImage(image: QrImage, x: number, y: number, width: number, height: number): QrImage {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * image.width + x) * 4;
    out.set(image.data.subarray(start, start + width * 4), row * width * 4);
  }
  return { data: out, width, height };
}

/**
 * The whole image first, then overlapping halves and quadrants. jsQR struggles when several codes
 * of different sizes share one image (finder patterns get mixed up); smaller regions isolate them.
 */
export function qrScanRegions(image: QrImage): QrImage[] {
  const regions: QrImage[] = [image];
  const halfW = Math.ceil(image.width * 0.55);
  const halfH = Math.ceil(image.height * 0.55);
  const offW = image.width - halfW;
  const offH = image.height - halfH;
  if (halfW < MIN_REGION_SIDE || halfH < MIN_REGION_SIDE) {
    return regions;
  }
  for (const y of [0, offH]) {
    for (const x of [0, offW]) {
      regions.push(cropQrImage(image, x, y, halfW, halfH));
    }
  }
  regions.push(cropQrImage(image, 0, 0, halfW, image.height));
  regions.push(cropQrImage(image, offW, 0, halfW, image.height));
  regions.push(cropQrImage(image, 0, 0, image.width, halfH));
  regions.push(cropQrImage(image, 0, offH, image.width, halfH));
  return regions;
}

/**
 * Decode every QR code jsQR can find in one image. jsQR returns a single code per call, so each
 * decoded code is painted white before the next attempt.
 */
export function decodeQrTexts(image: QrImage): string[] {
  const working = new Uint8ClampedArray(image.data);
  const texts: string[] = [];

  for (let i = 0; i < MAX_CODES_PER_PASS; i += 1) {
    const code = jsQR(working, image.width, image.height, { inversionAttempts: "attemptBoth" });
    if (!code) {
      break;
    }
    texts.push(code.data);

    const { topLeftCorner, topRightCorner, bottomLeftCorner, bottomRightCorner } = code.location;
    const xs = [topLeftCorner.x, topRightCorner.x, bottomLeftCorner.x, bottomRightCorner.x];
    const ys = [topLeftCorner.y, topRightCorner.y, bottomLeftCorner.y, bottomRightCorner.y];
    const margin = 2;
    const minX = Math.max(0, Math.floor(Math.min(...xs)) - margin);
    const maxX = Math.min(image.width - 1, Math.ceil(Math.max(...xs)) + margin);
    const minY = Math.max(0, Math.floor(Math.min(...ys)) - margin);
    const maxY = Math.min(image.height - 1, Math.ceil(Math.max(...ys)) + margin);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const o = (y * image.width + x) * 4;
        working[o] = 255;
        working[o + 1] = 255;
        working[o + 2] = 255;
        working[o + 3] = 255;
      }
    }
  }
  return texts;
}

/**
 * Find a valid `otpauth://totp/...` QR code in an image. A valid TOTP code wins over any other
 * QR codes that are visible. Never logs or returns the decoded text of rejected codes.
 */
export function scanImageForTotp(image: QrImage): TotpQrScanOutcome {
  let sawQrCode = false;

  for (const scale of SCAN_SCALES) {
    if (scale < 1 && Math.min(image.width, image.height) * scale < MIN_SCALED_SIDE) {
      break;
    }
    const pass = downscaleQrImage(image, scale);
    for (const region of qrScanRegions(pass)) {
      for (const text of decodeQrTexts(region)) {
        sawQrCode = true;
        const parsed = parseOtpauthTotpUri(text);
        if (parsed.ok) {
          return totpQrScanOutcomeFromParse(parsed);
        }
      }
    }
  }

  return { ok: false, error: sawQrCode ? "not-totp" : "no-qr-code" };
}
