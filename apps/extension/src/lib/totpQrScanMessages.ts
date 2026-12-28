import type { TotpQrScanOutcome } from "@okkey/vault-ui/key-form/otpauthTotpUri";

/** Runtime message: content script (save prompt) -> background, scan the visible tab for a TOTP QR code. */
export const TOTP_QR_SCAN_MSG = "okkey.totpQrScan.scanVisibleTab";

export type TotpQrScanRequest = { type: typeof TOTP_QR_SCAN_MSG };

/** Only the parsed outcome crosses the message boundary; screenshots never leave the background. */
export type TotpQrScanResponse = TotpQrScanOutcome;

export function isTotpQrScanRequest(message: unknown): message is TotpQrScanRequest {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === TOTP_QR_SCAN_MSG
  );
}

export type TotpQrScanSenderLike = {
  id?: string;
  tab?: { id?: number; windowId?: number; active?: boolean };
};

/**
 * Accept the request only from this extension's own scripts running in the active tab of a
 * window; that tab is the one `captureVisibleTab` will capture.
 */
export function isTrustedTotpQrScanSender(
  sender: TotpQrScanSenderLike,
  extensionId: string,
): sender is TotpQrScanSenderLike & { tab: { id: number; windowId: number; active: true } } {
  return (
    sender.id === extensionId &&
    typeof sender.tab?.id === "number" &&
    typeof sender.tab.windowId === "number" &&
    sender.tab.active === true
  );
}

/** Content-script side: ask the background to capture + decode; always resolves. */
export async function requestTotpQrScanFromPage(
  sendMessage: (message: TotpQrScanRequest) => Promise<unknown>,
): Promise<TotpQrScanOutcome> {
  try {
    const response = await sendMessage({ type: TOTP_QR_SCAN_MSG });
    return normalizeTotpQrScanResponse(response);
  } catch {
    return { ok: false, error: "capture-failed" };
  }
}

export function normalizeTotpQrScanResponse(response: unknown): TotpQrScanOutcome {
  if (typeof response !== "object" || response === null) {
    return { ok: false, error: "capture-failed" };
  }
  const value = response as Partial<Record<string, unknown>>;
  if (value.ok === true) {
    if (
      typeof value.fieldValue === "string" &&
      value.fieldValue.length > 0 &&
      typeof value.periodSeconds === "number" &&
      typeof value.digits === "number" &&
      (value.algorithm === "SHA1" || value.algorithm === "SHA256" || value.algorithm === "SHA512")
    ) {
      return {
        ok: true,
        fieldValue: value.fieldValue,
        periodSeconds: value.periodSeconds,
        digits: value.digits,
        algorithm: value.algorithm,
      };
    }
    return { ok: false, error: "capture-failed" };
  }
  if (value.error === "no-qr-code" || value.error === "not-totp" || value.error === "capture-failed") {
    return { ok: false, error: value.error };
  }
  return { ok: false, error: "capture-failed" };
}
