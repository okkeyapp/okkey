// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { keyFormSectionsToItemPlaintext } from "../items/keyFormToItemPlaintext.js";
import { KeyFormEditor, type KeyFormEditorSection } from "./KeyFormEditor.js";
import { englishKeyFormEditorMessages } from "./keyFormI18n.js";
import type { TotpQrScanOutcome } from "./otpauthTotpUri.js";

const SECRET = "JBSWY3DPEHPK3PXP";
const EXISTING_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function sectionsWithTotp(
  value: string,
  extra: Partial<KeyFormEditorSection["fields"][number]> = {},
): KeyFormEditorSection[] {
  return [
    {
      id: "credentials",
      variant: "primary",
      fields: [
        { id: "login", type: "text", label: "Username", value: "alice", deletable: false },
        {
          id: "one-time-password",
          type: "totp",
          label: "One-time password",
          value,
          deletable: true,
          editableLabel: true,
          ...extra,
        },
      ],
    },
  ];
}

beforeAll(() => {
  // Some Node versions expose a broken global `localStorage` that shadows jsdom's; use a stub.
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, String(value)),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
    },
  });
  // Radix primitives expect these browser APIs.
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
  (globalThis as Record<string, unknown>).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => cleanup());

function openTotpMenu(): void {
  const trigger = screen.getByRole("button", { name: "One-time password settings" });
  // jsdom has no PointerEvent, so open the Radix menu through its keyboard path.
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
}

function renderEditor(
  sections: KeyFormEditorSection[],
  onScan?: () => Promise<TotpQrScanOutcome>,
  onSectionsChange?: (next: KeyFormEditorSection[]) => void,
) {
  return render(
    <KeyFormEditor
      mode="edit"
      initialSections={sections}
      messages={englishKeyFormEditorMessages}
      onSectionsChange={onSectionsChange}
      onScanTotpQrFromPage={onScan}
    />,
  );
}

describe("KeyFormEditor scan TOTP QR from page", () => {
  it("does not render the action when the host does not provide a handler", async () => {
    renderEditor(sectionsWithTotp(""));
    openTotpMenu();
    await screen.findByText(englishKeyFormEditorMessages.enterNewTotpSecret);
    expect(screen.queryByText("Scan QR code from page")).toBeNull();
  });

  it("renders the action when a handler is provided", async () => {
    renderEditor(sectionsWithTotp(""), vi.fn());
    openTotpMenu();
    const item = await screen.findByRole("menuitem", { name: "Scan QR code from page" });
    expect(item.getAttribute("title")).toBe("Scan QR code from page");
  });

  it("fills secret and parameters on a successful scan and keeps them on save", async () => {
    const onScan = vi.fn(
      async (): Promise<TotpQrScanOutcome> => ({
        ok: true,
        fieldValue: SECRET,
        periodSeconds: 60,
        digits: 8,
        algorithm: "SHA256",
      }),
    );
    const changes: KeyFormEditorSection[][] = [];
    renderEditor(sectionsWithTotp(""), onScan, (next) => changes.push(next));
    openTotpMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Scan QR code from page" }));

    await waitFor(() => expect(onScan).toHaveBeenCalledTimes(1));
    await screen.findByText(englishKeyFormEditorMessages.scanTotpQrSuccess);

    const last = changes[changes.length - 1];
    const totp = last.flatMap((section) => section.fields).find((field) => field.type === "totp");
    expect(totp).toMatchObject({
      value: SECRET,
      totpPeriodSeconds: 60,
      totpDigits: 8,
      totpAlgorithm: "SHA256",
    });

    const item = keyFormSectionsToItemPlaintext({
      sections: last,
      itemId: "item-1",
      vaultId: "vault-1",
      title: "Example",
      categoryId: "login",
      nowMs: 1,
    });
    const saved = item.fields.find((field) => field.value.kind === "totp")?.value;
    expect(saved).toMatchObject({
      kind: "totp",
      secretBase32: SECRET,
      periodSeconds: 60,
      digits: 8,
      algorithm: "SHA256",
    });
  });

  it.each([
    ["no-qr-code", englishKeyFormEditorMessages.scanTotpQrNoCode],
    ["not-totp", englishKeyFormEditorMessages.scanTotpQrNotTotp],
    ["capture-failed", englishKeyFormEditorMessages.scanTotpQrCaptureFailed],
  ] as const)("shows an error for %s and leaves the existing field untouched", async (error, text) => {
    const onScan = vi.fn(async (): Promise<TotpQrScanOutcome> => ({ ok: false, error }));
    const changes: KeyFormEditorSection[][] = [];
    const initial = sectionsWithTotp(EXISTING_SECRET, {
      totpPeriodSeconds: 45,
      totpDigits: 7,
      totpAlgorithm: "SHA512",
    });
    renderEditor(
      initial,
      onScan,
      (next) => changes.push(next),
    );
    openTotpMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Scan QR code from page" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(text);
    // Value and TOTP parameters are exactly what they were before the failed scan.
    const latest = changes[changes.length - 1] ?? initial;
    const totp = latest.flatMap((section) => section.fields).find((field) => field.type === "totp");
    expect(totp).toMatchObject({
      value: EXISTING_SECRET,
      totpPeriodSeconds: 45,
      totpDigits: 7,
      totpAlgorithm: "SHA512",
    });
  });

  it("treats a rejected handler as a capture failure", async () => {
    const onScan = vi.fn(async (): Promise<TotpQrScanOutcome> => {
      throw new Error("boom");
    });
    renderEditor(sectionsWithTotp(EXISTING_SECRET), onScan);
    openTotpMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Scan QR code from page" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(englishKeyFormEditorMessages.scanTotpQrCaptureFailed);
  });
});
