import type { TotpAlgorithm } from "@okkey/types";

import { createTotp, parseTotpParams, type ParsedTotpParams } from "./totpFromSecret.js";
import * as OTPAuth from "otpauth";

/** Why a decoded string could not be used as a TOTP enrollment URI. */
export type OtpauthTotpParseError =
  | "not-otpauth"
  | "not-totp"
  | "missing-secret"
  | "invalid-secret";

export type OtpauthTotpParseResult =
  | {
      ok: true;
      params: ParsedTotpParams;
      /** Value for the TOTP form field: a bare Base32 secret, or an otpauth URI for short secrets. */
      fieldValue: string;
    }
  | { ok: false; error: OtpauthTotpParseError };

/** Error codes surfaced to the user when scanning a QR code from the page fails. */
export type TotpQrScanErrorCode = "no-qr-code" | "not-totp" | "capture-failed";

export type TotpQrScanOutcome =
  | {
      ok: true;
      /** Value to put into the TOTP field (same shape as a pasted secret / otpauth URI). */
      fieldValue: string;
      periodSeconds: number;
      digits: number;
      algorithm: TotpAlgorithm;
    }
  | { ok: false; error: TotpQrScanErrorCode };

const BASE32_RE = /^[A-Z2-7]+$/;

/** Minimum bare-secret length that the form can preview as a live code (see `createTotp`). */
const MIN_BARE_SECRET_LENGTH = 16;

function normalizeBase32Secret(raw: string): string {
  return raw.replace(/\s+/g, "").replace(/=+$/g, "").toUpperCase();
}

/**
 * Parse text decoded from a QR code as an `otpauth://totp/...` URI.
 * Rejects HOTP, missing secrets, non-Base32 secrets and non-otpauth content.
 * Defaults match `parseTotpParams` (30 s, 6 digits, SHA1).
 */
export function parseOtpauthTotpUri(text: string): OtpauthTotpParseResult {
  const trimmed = text.trim();
  if (!/^otpauth:\/\//i.test(trimmed)) {
    return { ok: false, error: "not-otpauth" };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: "not-otpauth" };
  }
  if (url.hostname.toLowerCase() !== "totp") {
    return { ok: false, error: "not-totp" };
  }

  const secret = normalizeBase32Secret(url.searchParams.get("secret") ?? "");
  if (!secret) {
    return { ok: false, error: "missing-secret" };
  }
  if (!BASE32_RE.test(secret)) {
    return { ok: false, error: "invalid-secret" };
  }

  const parsed = parseTotpParams(trimmed);
  if (!parsed) {
    return { ok: false, error: "missing-secret" };
  }
  const params: ParsedTotpParams = { ...parsed, secretBase32: secret };

  let fieldValue = secret;
  if (secret.length < MIN_BARE_SECRET_LENGTH) {
    try {
      fieldValue = OTPAuth.URI.stringify(
        new OTPAuth.TOTP({
          label: "Okkey",
          secret: OTPAuth.Secret.fromBase32(secret),
          algorithm: params.algorithm,
          digits: params.digits,
          period: params.periodSeconds,
        }),
      );
    } catch {
      return { ok: false, error: "invalid-secret" };
    }
  }

  // The generator must accept the result, otherwise the field would be flagged invalid.
  const generator = createTotp(fieldValue, {
    periodSeconds: params.periodSeconds,
    digits: params.digits,
    algorithm: params.algorithm,
  });
  if (!generator) {
    return { ok: false, error: "invalid-secret" };
  }

  return { ok: true, params, fieldValue };
}

/** Convert a parsed otpauth result into the outcome consumed by the key form. */
export function totpQrScanOutcomeFromParse(result: OtpauthTotpParseResult): TotpQrScanOutcome {
  if (!result.ok) {
    return { ok: false, error: "not-totp" };
  }
  return {
    ok: true,
    fieldValue: result.fieldValue,
    periodSeconds: result.params.periodSeconds,
    digits: result.params.digits,
    algorithm: result.params.algorithm,
  };
}
