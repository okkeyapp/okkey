import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRequire } from "node:module";

import {
  decodeQrTexts,
  downscaleQrImage,
  scanImageForTotp,
  type QrImage,
} from "./totpQrDecode.ts";

type QrModules = { size: number; get(row: number, col: number): number };
const require = createRequire(import.meta.url);
// `qrcode` is only used to build fixtures; it is a dev-time dependency of apps/web.
const QRCode = require("qrcode") as {
  create(text: string, options?: { errorCorrectionLevel?: string }): { modules: QrModules };
};

const SECRET = "JBSWY3DPEHPK3PXP";

type Placement = { text: string; x: number; y: number; scale: number; invert?: boolean };

/** Draw one or more QR codes on a white (or dark) RGBA canvas. */
function renderQrScene(
  width: number,
  height: number,
  placements: Placement[],
  background: "light" | "dark" = "light",
): QrImage {
  const data = new Uint8ClampedArray(width * height * 4);
  const bg = background === "light" ? 255 : 20;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bg;
    data[i + 1] = bg;
    data[i + 2] = bg;
    data[i + 3] = 255;
  }
  for (const placement of placements) {
    const { modules } = QRCode.create(placement.text, { errorCorrectionLevel: "M" });
    const quiet = 4;
    const total = modules.size + quiet * 2;
    for (let py = 0; py < total * placement.scale; py += 1) {
      for (let px = 0; px < total * placement.scale; px += 1) {
        const row = Math.floor(py / placement.scale) - quiet;
        const col = Math.floor(px / placement.scale) - quiet;
        const dark = row >= 0 && col >= 0 && row < modules.size && col < modules.size && modules.get(row, col) === 1;
        const normal = dark ? 0 : 255;
        const value = placement.invert ? 255 - normal : normal;
        const x = placement.x + px;
        const y = placement.y + py;
        if (x >= width || y >= height) continue;
        const o = (y * width + x) * 4;
        data[o] = value;
        data[o + 1] = value;
        data[o + 2] = value;
        data[o + 3] = 255;
      }
    }
  }
  return { data, width, height };
}

function singleQr(text: string, scale = 6): QrImage {
  return renderQrScene(700, 700, [{ text, x: 40, y: 40, scale }]);
}

describe("decodeQrTexts", () => {
  it("decodes a generated QR code", () => {
    const texts = decodeQrTexts(singleQr("hello world"));
    assert.deepEqual(texts, ["hello world"]);
  });

  it("finds every QR code in the image", () => {
    const image = renderQrScene(900, 450, [
      { text: "first", x: 20, y: 20, scale: 5 },
      { text: "second", x: 460, y: 20, scale: 5 },
    ]);
    assert.deepEqual(decodeQrTexts(image).sort(), ["first", "second"]);
  });

  it("returns nothing for an image without a QR code", () => {
    assert.deepEqual(decodeQrTexts(renderQrScene(300, 300, [])), []);
  });
});

describe("downscaleQrImage", () => {
  it("returns the same image for scale 1 and shrinks otherwise", () => {
    const image = singleQr("x");
    assert.equal(downscaleQrImage(image, 1), image);
    const half = downscaleQrImage(image, 0.5);
    assert.equal(half.width, 350);
    assert.equal(half.height, 350);
    assert.equal(half.data.length, 350 * 350 * 4);
  });
});

describe("scanImageForTotp", () => {
  it("returns defaults for a minimal otpauth TOTP URI", () => {
    const outcome = scanImageForTotp(singleQr(`otpauth://totp/Example:alice?secret=${SECRET}&issuer=Example`));
    assert.deepEqual(outcome, {
      ok: true,
      fieldValue: SECRET,
      periodSeconds: 30,
      digits: 6,
      algorithm: "SHA1",
    });
  });

  it("keeps custom period, digits and algorithm", () => {
    const outcome = scanImageForTotp(
      singleQr(`otpauth://totp/Corp:bob?secret=${SECRET}&period=60&digits=8&algorithm=SHA512`),
    );
    assert.deepEqual(outcome, {
      ok: true,
      fieldValue: SECRET,
      periodSeconds: 60,
      digits: 8,
      algorithm: "SHA512",
    });
  });

  it("reports not-totp for hotp, missing or invalid secrets and unrelated QR content", () => {
    for (const text of [
      `otpauth://hotp/x?secret=${SECRET}&counter=0`,
      "otpauth://totp/x?issuer=NoSecret",
      "otpauth://totp/x?secret=not-base32!",
      "https://example.com/login",
      "just some text",
    ]) {
      assert.deepEqual(scanImageForTotp(singleQr(text)), { ok: false, error: "not-totp" }, text);
    }
  });

  it("reports no-qr-code when the page has none", () => {
    assert.deepEqual(scanImageForTotp(renderQrScene(400, 400, [])), {
      ok: false,
      error: "no-qr-code",
    });
  });

  it("prefers a valid TOTP code when several QR codes are visible", () => {
    const image = renderQrScene(1000, 450, [
      { text: "https://example.com/app-store", x: 20, y: 20, scale: 5 },
      { text: `otpauth://totp/x?secret=${SECRET}&digits=7`, x: 500, y: 20, scale: 5 },
    ]);
    const outcome = scanImageForTotp(image);
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.fieldValue, SECRET);
      assert.equal(outcome.digits, 7);
    }
  });

  it("decodes an inverted (light on dark) code", () => {
    const image = renderQrScene(
      700,
      700,
      [{ text: `otpauth://totp/x?secret=${SECRET}`, x: 40, y: 40, scale: 6, invert: true }],
      "dark",
    );
    assert.equal(scanImageForTotp(image).ok, true);
  });

  it("decodes a large (hi-dpi) capture", () => {
    const image = renderQrScene(1600, 1600, [
      { text: `otpauth://totp/x?secret=${SECRET}&period=45`, x: 100, y: 100, scale: 16 },
    ]);
    const outcome = scanImageForTotp(image);
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.periodSeconds, 45);
    }
  });
});
