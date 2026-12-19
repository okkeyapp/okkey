/**
 * Ephemeral master password held only in process memory across the end of a
 * master-password login (including 2FA) so a trusted device can unlock without
 * a second prompt.
 *
 * Never write this value to localStorage, sessionStorage, IndexedDB, cookies,
 * URL, or logs.
 */
import { wipeBytes } from "@okkey/crypto";

let pendingUtf8: Uint8Array | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function retainPendingLoginMasterPassword(masterPassword: string): void {
  if (pendingUtf8) {
    wipeBytes(pendingUtf8);
  }
  pendingUtf8 = new TextEncoder().encode(masterPassword);
  notify();
}

export function clearPendingLoginMasterPassword(): void {
  if (!pendingUtf8) {
    return;
  }
  wipeBytes(pendingUtf8);
  pendingUtf8 = null;
  notify();
}

export function hasPendingLoginMasterPassword(): boolean {
  return pendingUtf8 !== null && pendingUtf8.length > 0;
}

/**
 * Returns the retained password and clears the in-memory buffer.
 * Caller must treat the string as sensitive and drop references promptly.
 */
export function takePendingLoginMasterPassword(): string | null {
  if (!pendingUtf8) {
    return null;
  }
  const text = new TextDecoder().decode(pendingUtf8);
  wipeBytes(pendingUtf8);
  pendingUtf8 = null;
  notify();
  return text;
}

export function subscribePendingLoginMasterPassword(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test-only reset. */
export function resetPendingLoginMasterPasswordForTests(): void {
  clearPendingLoginMasterPassword();
}
