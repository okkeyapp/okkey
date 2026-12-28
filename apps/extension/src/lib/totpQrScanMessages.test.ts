import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dataUrlToBlob } from "./totpQrCapture.ts";
import {
  TOTP_QR_SCAN_MSG,
  isTotpQrScanRequest,
  isTrustedTotpQrScanSender,
  normalizeTotpQrScanResponse,
  requestTotpQrScanFromPage,
} from "./totpQrScanMessages.ts";

const EXT_ID = "okkey-extension-id";

describe("isTotpQrScanRequest", () => {
  it("matches only the scan message type", () => {
    assert.equal(isTotpQrScanRequest({ type: TOTP_QR_SCAN_MSG }), true);
    assert.equal(isTotpQrScanRequest({ type: "other" }), false);
    assert.equal(isTotpQrScanRequest(null), false);
    assert.equal(isTotpQrScanRequest("okkey.totpQrScan.scanVisibleTab"), false);
  });
});

describe("isTrustedTotpQrScanSender", () => {
  const goodTab = { id: 7, windowId: 3, active: true };

  it("accepts our own script in an active tab", () => {
    assert.equal(isTrustedTotpQrScanSender({ id: EXT_ID, tab: goodTab }, EXT_ID), true);
  });

  it("rejects other extensions, missing tabs and background tabs", () => {
    assert.equal(isTrustedTotpQrScanSender({ id: "other", tab: goodTab }, EXT_ID), false);
    assert.equal(isTrustedTotpQrScanSender({ id: EXT_ID }, EXT_ID), false);
    assert.equal(isTrustedTotpQrScanSender({ tab: goodTab }, EXT_ID), false);
    assert.equal(
      isTrustedTotpQrScanSender({ id: EXT_ID, tab: { ...goodTab, active: false } }, EXT_ID),
      false,
    );
    assert.equal(
      isTrustedTotpQrScanSender({ id: EXT_ID, tab: { id: 7, active: true } }, EXT_ID),
      false,
    );
  });
});

describe("normalizeTotpQrScanResponse", () => {
  it("passes through a well-formed success and drops unknown fields", () => {
    const outcome = normalizeTotpQrScanResponse({
      ok: true,
      fieldValue: "JBSWY3DPEHPK3PXP",
      periodSeconds: 30,
      digits: 6,
      algorithm: "SHA1",
      screenshot: "data:image/png;base64,AAAA",
    });
    assert.deepEqual(outcome, {
      ok: true,
      fieldValue: "JBSWY3DPEHPK3PXP",
      periodSeconds: 30,
      digits: 6,
      algorithm: "SHA1",
    });
  });

  it("maps malformed or unknown responses to capture-failed", () => {
    for (const response of [undefined, null, "x", { ok: true }, { ok: true, fieldValue: "" }, { ok: false }]) {
      assert.deepEqual(normalizeTotpQrScanResponse(response), { ok: false, error: "capture-failed" });
    }
  });

  it("keeps known error codes", () => {
    assert.deepEqual(normalizeTotpQrScanResponse({ ok: false, error: "no-qr-code" }), {
      ok: false,
      error: "no-qr-code",
    });
    assert.deepEqual(normalizeTotpQrScanResponse({ ok: false, error: "not-totp" }), {
      ok: false,
      error: "not-totp",
    });
  });
});

describe("requestTotpQrScanFromPage", () => {
  it("resolves with capture-failed instead of throwing when messaging fails", async () => {
    const outcome = await requestTotpQrScanFromPage(async () => {
      throw new Error("Could not establish connection");
    });
    assert.deepEqual(outcome, { ok: false, error: "capture-failed" });
  });

  it("sends the scan request and returns the parsed outcome", async () => {
    const sent: unknown[] = [];
    const outcome = await requestTotpQrScanFromPage(async (message) => {
      sent.push(message);
      return { ok: false, error: "no-qr-code" };
    });
    assert.deepEqual(sent, [{ type: TOTP_QR_SCAN_MSG }]);
    assert.deepEqual(outcome, { ok: false, error: "no-qr-code" });
  });
});

describe("dataUrlToBlob", () => {
  it("decodes a base64 data URL locally", async () => {
    const blob = dataUrlToBlob("data:image/png;base64,aGVsbG8=");
    assert.equal(blob.type, "image/png");
    assert.equal(await blob.text(), "hello");
  });

  it("rejects non-base64 data", () => {
    assert.throws(() => dataUrlToBlob("https://example.com/a.png"));
  });
});
