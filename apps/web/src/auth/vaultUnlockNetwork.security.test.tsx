/**
 * Unlock / lock network hygiene: master password and raw vault key material
 * must never appear in outbound HTTP bodies (desktop + web share this path).
 */
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthVaultProvider, useAuthVault } from "./AuthVaultContext";
import { LocaleProvider } from "../locale/LocaleContext";
import { SESSION_STORAGE_KEY } from "./storageKeys";

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function Probe({
  onReady,
}: {
  onReady: (api: ReturnType<typeof useAuthVault>) => void;
}) {
  const api = useAuthVault();
  onReady(api);
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

describe("vault unlock network calls omit secrets", () => {
  let latest: ReturnType<typeof useAuthVault> | null = null;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    latest = null;
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        access_token: "test-token",
        user_id: "1156820912149601",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    );
    fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ error: "NOT_FOUND", message: "not found", requestId: "t" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderProvider() {
    return render(
      <MemoryRouter>
        <LocaleProvider>
          <AuthVaultProvider>
            <Probe
              onReady={(api) => {
                latest = api;
              }}
            />
          </AuthVaultProvider>
        </LocaleProvider>
      </MemoryRouter>,
    );
  }

  it("does not put vault key or password share into fetch bodies around unlock/lock", async () => {
    renderProvider();
    await waitFor(() => expect(latest).not.toBeNull());

    const vaultKey = crypto.getRandomValues(new Uint8Array(32));
    const shareC = crypto.getRandomValues(new Uint8Array(32));
    const vaultKeyB64 = bytesToBase64(vaultKey);
    const shareCB64 = bytesToBase64(shareC);
    const masterPassword = "never-send-this-master-password";

    await act(async () => {
      latest!.applyUnlockedSecrets(vaultKey, shareC);
    });
    await waitFor(() => expect(latest!.vaultUnlocked).toBe(true));

    await act(async () => {
      latest!.lockVault();
    });
    await waitFor(() => {
      expect(latest!.vaultUnlocked).toBe(false);
      expect(latest!.vaultKey).toBeNull();
    });

    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      const body = typeof init?.body === "string" ? init.body : "";
      const url = String(call[0] ?? "");
      expect(body.includes(masterPassword)).toBe(false);
      expect(body.includes(vaultKeyB64)).toBe(false);
      expect(body.includes(shareCB64)).toBe(false);
      expect(url.includes(vaultKeyB64)).toBe(false);
      expect(body.toLowerCase().includes("master_password")).toBe(false);
      expect(body.toLowerCase().includes("vault_key")).toBe(false);
      expect(body.toLowerCase().includes("password_share_c")).toBe(false);
    }
  });
});
