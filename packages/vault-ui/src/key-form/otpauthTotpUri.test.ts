import { describe, expect, it } from "vitest";

import { parseOtpauthTotpUri, totpQrScanOutcomeFromParse } from "./otpauthTotpUri.js";
import {
  DEFAULT_TOTP_ALGORITHM,
  DEFAULT_TOTP_DIGITS,
  DEFAULT_TOTP_PERIOD_SECONDS,
  getTotpTokenState,
} from "./totpFromSecret.js";

const SECRET = "JBSWY3DPEHPK3PXP";

describe("parseOtpauthTotpUri", () => {
  it("applies the same defaults as parseTotpParams", () => {
    const result = parseOtpauthTotpUri(`otpauth://totp/Example:alice?secret=${SECRET}&issuer=Example`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.params).toEqual({
      secretBase32: SECRET,
      periodSeconds: DEFAULT_TOTP_PERIOD_SECONDS,
      digits: DEFAULT_TOTP_DIGITS,
      algorithm: DEFAULT_TOTP_ALGORITHM,
    });
    expect(result.fieldValue).toBe(SECRET);
  });

  it("reads custom period, digits and algorithm", () => {
    const result = parseOtpauthTotpUri(
      `otpauth://totp/Corp:bob?secret=${SECRET}&period=60&digits=8&algorithm=SHA256`,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.params.periodSeconds).toBe(60);
    expect(result.params.digits).toBe(8);
    expect(result.params.algorithm).toBe("SHA256");
    const state = getTotpTokenState(result.fieldValue, 1_700_000_000_000, {
      periodSeconds: result.params.periodSeconds,
      digits: result.params.digits,
      algorithm: result.params.algorithm,
    });
    expect(state?.token).toMatch(/^\d{8}$/);
    expect(state?.period).toBe(60);
  });

  it("accepts SHA512 and normalizes lowercase / padded / spaced secrets", () => {
    const result = parseOtpauthTotpUri(
      "otpauth://totp/x?secret=jbsw%20y3dp%20ehpk%203pxp&algorithm=sha512",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.params.secretBase32).toBe(SECRET);
    expect(result.params.algorithm).toBe("SHA512");
  });

  it("keeps short secrets usable by returning an otpauth URI as the field value", () => {
    const result = parseOtpauthTotpUri("otpauth://totp/x?secret=JBSWY3DP&digits=7");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.fieldValue.startsWith("otpauth://totp/")).toBe(true);
    expect(getTotpTokenState(result.fieldValue, Date.now(), { digits: 7 })?.token).toMatch(/^\d{7}$/);
  });

  it("rejects hotp URIs", () => {
    expect(parseOtpauthTotpUri(`otpauth://hotp/x?secret=${SECRET}&counter=1`)).toEqual({
      ok: false,
      error: "not-totp",
    });
  });

  it("rejects URIs without a secret", () => {
    expect(parseOtpauthTotpUri("otpauth://totp/x?issuer=Example")).toEqual({
      ok: false,
      error: "missing-secret",
    });
    expect(parseOtpauthTotpUri("otpauth://totp/x?secret=")).toEqual({
      ok: false,
      error: "missing-secret",
    });
  });

  it("rejects secrets that are not valid Base32", () => {
    expect(parseOtpauthTotpUri("otpauth://totp/x?secret=NOT-BASE32!!").ok).toBe(false);
    expect(parseOtpauthTotpUri("otpauth://totp/x?secret=ABC1890").ok).toBe(false);
    expect(parseOtpauthTotpUri("otpauth://totp/x?secret=NOT-BASE32!!")).toEqual({
      ok: false,
      error: "invalid-secret",
    });
  });

  it("rejects non-otpauth content", () => {
    for (const text of ["https://example.com/?secret=" + SECRET, SECRET, "", "hello world"]) {
      expect(parseOtpauthTotpUri(text)).toEqual({ ok: false, error: "not-otpauth" });
    }
  });
});

describe("totpQrScanOutcomeFromParse", () => {
  it("maps a successful parse to a form outcome", () => {
    const outcome = totpQrScanOutcomeFromParse(
      parseOtpauthTotpUri(`otpauth://totp/x?secret=${SECRET}&period=45&digits=7&algorithm=SHA512`),
    );
    expect(outcome).toEqual({
      ok: true,
      fieldValue: SECRET,
      periodSeconds: 45,
      digits: 7,
      algorithm: "SHA512",
    });
  });

  it("maps a failed parse to not-totp", () => {
    expect(totpQrScanOutcomeFromParse(parseOtpauthTotpUri("nope"))).toEqual({
      ok: false,
      error: "not-totp",
    });
  });
});
