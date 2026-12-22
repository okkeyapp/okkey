/**
 * Pure login / unlock / lock state machine for the desktop shell (TSK-85).
 *
 * Mirrors the security-relevant AuthVaultContext transitions used by apps/web:
 * - access token may exist while the vault is locked
 * - vaultKey / passwordShareC live in memory only while unlocked
 * - lock and logout wipe secret buffers
 *
 * Crypto stays in packages/crypto via the web Vault SDK; this module never
 * derives keys and never talks to the network itself.
 */

/**
 * @typedef {"logged_out" | "locked" | "unlocked"} VaultSessionPhase
 *
 * @typedef {{
 *   phase: VaultSessionPhase,
 *   accessToken: string | null,
 *   userId: string | null,
 *   vaultKey: Uint8Array | null,
 *   passwordShareC: Uint8Array | null,
 * }} VaultSessionState
 *
 * @typedef {{
 *   type: "login",
 *   accessToken: string,
 *   userId: string,
 * } | {
 *   type: "unlock",
 *   vaultKey: Uint8Array,
 *   passwordShareC: Uint8Array,
 * } | {
 *   type: "lock",
 * } | {
 *   type: "logout",
 * }} VaultSessionAction
 *
 * @typedef {{
 *   method?: string,
 *   url?: string,
 *   body?: unknown,
 *   headers?: Record<string, string>,
 * }} NetworkCallRecord
 */

/**
 * @returns {VaultSessionState}
 */
export function createVaultSessionState() {
  return {
    phase: "logged_out",
    accessToken: null,
    userId: null,
    vaultKey: null,
    passwordShareC: null,
  };
}

/**
 * Zeroize and drop a secret buffer (in-place when possible).
 * @param {Uint8Array | null | undefined} bytes
 */
export function wipeSecret(bytes) {
  if (!bytes) {
    return;
  }
  bytes.fill(0);
}

/**
 * @param {VaultSessionState} state
 * @param {VaultSessionAction} action
 * @returns {VaultSessionState}
 */
export function reduceVaultSession(state, action) {
  switch (action.type) {
    case "login": {
      if (!action.accessToken?.trim() || !action.userId?.trim()) {
        return state;
      }
      // Login never carries vault key material.
      wipeSecret(state.vaultKey);
      wipeSecret(state.passwordShareC);
      return {
        phase: "locked",
        accessToken: action.accessToken,
        userId: action.userId,
        vaultKey: null,
        passwordShareC: null,
      };
    }
    case "unlock": {
      if (state.phase === "logged_out" || !state.accessToken || !state.userId) {
        wipeSecret(action.vaultKey);
        wipeSecret(action.passwordShareC);
        return state;
      }
      if (!(action.vaultKey instanceof Uint8Array) || action.vaultKey.length === 0) {
        wipeSecret(action.passwordShareC);
        return state;
      }
      if (!(action.passwordShareC instanceof Uint8Array) || action.passwordShareC.length === 0) {
        wipeSecret(action.vaultKey);
        return state;
      }
      wipeSecret(state.vaultKey);
      wipeSecret(state.passwordShareC);
      return {
        ...state,
        phase: "unlocked",
        vaultKey: action.vaultKey,
        passwordShareC: action.passwordShareC,
      };
    }
    case "lock": {
      wipeSecret(state.vaultKey);
      wipeSecret(state.passwordShareC);
      if (state.phase === "logged_out") {
        return createVaultSessionState();
      }
      return {
        phase: "locked",
        accessToken: state.accessToken,
        userId: state.userId,
        vaultKey: null,
        passwordShareC: null,
      };
    }
    case "logout": {
      wipeSecret(state.vaultKey);
      wipeSecret(state.passwordShareC);
      return createVaultSessionState();
    }
    default:
      return state;
  }
}

/**
 * Build the network payloads the desktop/web client may send around unlock.
 * Master password and raw vault keys must never appear here.
 *
 * @param {VaultSessionState} state
 * @param {{ deviceFingerprint: string, attestation?: Record<string, unknown> }} input
 * @returns {NetworkCallRecord[]}
 */
export function networkCallsForUnlockedSession(state, input) {
  if (state.phase !== "unlocked" || !state.accessToken) {
    return [];
  }
  const calls = [
    {
      method: "GET",
      url: "/vault/unlock-bootstrap",
      headers: { Authorization: `Bearer ${state.accessToken}` },
      body: { device_fingerprint: input.deviceFingerprint },
    },
  ];
  if (input.attestation) {
    calls.push({
      method: "POST",
      url: "/account/vault-unlock",
      headers: { Authorization: `Bearer ${state.accessToken}` },
      body: { attestation: input.attestation },
    });
  }
  return calls;
}

/**
 * @param {NetworkCallRecord[]} calls
 * @param {{
 *   masterPassword?: string,
 *   vaultKey?: Uint8Array | null,
 *   passwordShareC?: Uint8Array | null,
 * }} secrets
 * @returns {string[]}
 */
export function findSecretsInNetworkCalls(calls, secrets) {
  const hits = [];
  const serialized = JSON.stringify(calls);
  if (secrets.masterPassword && serialized.includes(secrets.masterPassword)) {
    hits.push("masterPassword");
  }
  if (secrets.vaultKey && secrets.vaultKey.length > 0) {
    const asB64 = bytesToBase64(secrets.vaultKey);
    const asHex = bytesToHex(secrets.vaultKey);
    if (serialized.includes(asB64) || serialized.includes(asHex)) {
      hits.push("vaultKey");
    }
  }
  if (secrets.passwordShareC && secrets.passwordShareC.length > 0) {
    const asB64 = bytesToBase64(secrets.passwordShareC);
    const asHex = bytesToHex(secrets.passwordShareC);
    if (serialized.includes(asB64) || serialized.includes(asHex)) {
      hits.push("passwordShareC");
    }
  }
  return hits;
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
