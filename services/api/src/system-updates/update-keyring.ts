/**
 * Update-package signing key sets for the Core and Enterprise channels.
 *
 * Both channels share one model:
 * - up to {@link MAX_TRUSTED_KEY_SLOTS} trusted Ed25519 keys at a time,
 *   configured through numbered env slots (slot 1 keeps the original env name);
 * - signed `trust` statements (key rollover): a trusted, non-revoked key adds a new key;
 * - signed `revoke` statements and a local env revocation list.
 *
 * Revocation is permanent for a key ID: a revoked key is never re-added by a
 * statement. Keys never expire; there is no TTL.
 */
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";

import {
  canonicalJson,
  KEY_STATEMENT_FORMAT,
  KEY_STATEMENT_FORMAT_VERSION,
  normalizePublicKey,
  publicKeyId,
  shortKeyId,
  type KeyStatement,
  type KeyStatementAction,
  type SignedKeyStatement,
  type UpdateKeyChannel,
} from "./package-format.ts";
import {
  CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV,
  DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY,
} from "./trusted-key.ts";

export const MAX_TRUSTED_KEY_SLOTS = 3;

export const ENTERPRISE_UPDATE_TRUSTED_PUBLIC_KEY_ENV = "OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY";

/** Env names for trusted key slots 1..3. Slot 1 is the original single-key variable. */
export const TRUSTED_KEY_SLOT_ENVS: Record<UpdateKeyChannel, readonly string[]> = {
  core: [
    CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV,
    `${CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV}_2`,
    `${CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV}_3`,
  ],
  enterprise: [
    ENTERPRISE_UPDATE_TRUSTED_PUBLIC_KEY_ENV,
    `${ENTERPRISE_UPDATE_TRUSTED_PUBLIC_KEY_ENV}_2`,
    `${ENTERPRISE_UPDATE_TRUSTED_PUBLIC_KEY_ENV}_3`,
  ],
};

/** Local revocation override: comma or whitespace separated key IDs (SHA-256 SPKI fingerprints). */
export const REVOKED_KEY_IDS_ENV: Record<UpdateKeyChannel, string> = {
  core: "OKKEY_UPDATE_REVOKED_KEY_IDS",
  enterprise: "OKKEY_UPDATE_ENTERPRISE_REVOKED_KEY_IDS",
};

export type TrustedKeySource = "builtin" | "config" | "rollover";

export type TrustedUpdateKey = {
  keyId: string;
  publicKeyPem: string;
  source: TrustedKeySource;
  /** Env variable for `config` keys; the signer key ID for `rollover` keys. */
  origin?: string;
};

export type RevokedUpdateKey = {
  keyId: string;
  /** Kept when known so a signature by the revoked key is reported as KEY_REVOKED. */
  publicKeyPem?: string;
  source: "config" | "statement";
  revokedBy?: string;
  reason?: string;
};

export type UpdateKeyring = {
  channel: UpdateKeyChannel;
  trusted: TrustedUpdateKey[];
  revoked: RevokedUpdateKey[];
  problems: string[];
  /** Non-fatal notes (for example a persisted key dropped because the slots are full). */
  notices: string[];
  unknownKeyHint: string;
};

export type ParsedPublicKey = { keyId: string; publicKeyPem: string };

/** Parse an Ed25519 SPKI key (PEM or compact base64). Throws Error with a short reason. */
export function parseTrustedPublicKey(raw: string): ParsedPublicKey {
  const normalized = normalizePublicKey(raw);
  if (!normalized) {
    throw new Error("public key is empty");
  }
  let key: KeyObject;
  try {
    key = createPublicKey(normalized);
  } catch {
    throw new Error("public key is not a valid SPKI public key");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error(`public key must be ed25519, got ${key.asymmetricKeyType ?? "unknown"}`);
  }
  return {
    keyId: publicKeyId(key),
    publicKeyPem: key.export({ type: "spki", format: "pem" }).toString(),
  };
}

export function isKeyId(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function unknownKeyHint(channel: UpdateKeyChannel): string {
  const slots = TRUSTED_KEY_SLOT_ENVS[channel];
  const feed = channel === "core" ? "core update feed" : "enterprise update feed";
  return (
    `Apply an update from the ${feed} or an offline bundle that carries the signed key rollover, ` +
    `or add the new public key to a free slot (${slots.join(", ")}) and restart update-agent.`
  );
}

function emptyKeyring(channel: UpdateKeyChannel): UpdateKeyring {
  return {
    channel,
    trusted: [],
    revoked: [],
    problems: [],
    notices: [],
    unknownKeyHint: unknownKeyHint(channel),
  };
}

/**
 * Build a key set from explicit public keys (tests, legacy single-key callers).
 * Empty entries are skipped. More than {@link MAX_TRUSTED_KEY_SLOTS} keys or an
 * invalid key throws.
 */
export function keyringFromPublicKeys(
  channel: UpdateKeyChannel,
  publicKeys: readonly string[],
  revokedKeyIds: readonly string[] = [],
): UpdateKeyring {
  const keyring = emptyKeyring(channel);
  const present = publicKeys.filter((entry) => normalizePublicKey(entry) !== "");
  if (present.length > MAX_TRUSTED_KEY_SLOTS) {
    throw new Error(`at most ${MAX_TRUSTED_KEY_SLOTS} trusted ${channel} keys are allowed, got ${present.length}`);
  }
  for (const raw of present) {
    const parsed = parseTrustedPublicKey(raw);
    addTrusted(keyring, { ...parsed, source: "config" });
  }
  for (const raw of revokedKeyIds) {
    const keyId = raw.trim().toLowerCase();
    if (!isKeyId(keyId)) {
      throw new Error(`revoked key ID ${raw} is not a 64-character hex fingerprint`);
    }
    revoke(keyring, keyId, { source: "config" });
  }
  return keyring;
}

/**
 * Resolve the configured key set for a channel from env.
 *
 * Core slot 1 falls back to the built-in release key when empty, exactly as the
 * single-key setup did. Enterprise has no built-in key. Problems (an invalid key,
 * a slot above 3, a malformed revocation entry) are reported on the key set and
 * fail verification closed with a message that names the env variable.
 */
export function resolveConfiguredKeyring(
  channel: UpdateKeyChannel,
  env: NodeJS.ProcessEnv = process.env,
): UpdateKeyring {
  const keyring = emptyKeyring(channel);
  const slots = TRUSTED_KEY_SLOT_ENVS[channel];
  slots.forEach((name, index) => {
    const raw = env[name] ?? "";
    if (normalizePublicKey(raw) === "") {
      if (index === 0 && channel === "core") {
        const builtin = parseTrustedPublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY);
        addTrusted(keyring, { ...builtin, source: "builtin" });
      }
      return;
    }
    try {
      const parsed = parseTrustedPublicKey(raw);
      addTrusted(keyring, { ...parsed, source: "config", origin: name });
    } catch (error) {
      keyring.problems.push(`${name}: ${error instanceof Error ? error.message : "invalid public key"}`);
    }
  });
  const base = slots[0] ?? "";
  for (const name of Object.keys(env)) {
    const match = name.startsWith(`${base}_`) ? /^_(\d+)$/.exec(name.slice(base.length)) : null;
    if (!match || Number(match[1]) <= MAX_TRUSTED_KEY_SLOTS) {
      continue;
    }
    if (normalizePublicKey(env[name] ?? "") !== "") {
      keyring.problems.push(
        `${name}: at most ${MAX_TRUSTED_KEY_SLOTS} trusted key slots are supported per channel`,
      );
    }
  }
  const revokedName = REVOKED_KEY_IDS_ENV[channel];
  for (const entry of (env[revokedName] ?? "").split(/[\s,]+/)) {
    const keyId = entry.trim().toLowerCase();
    if (!keyId) {
      continue;
    }
    if (!isKeyId(keyId)) {
      keyring.problems.push(`${revokedName}: ${entry} is not a 64-character hex key ID`);
      continue;
    }
    revoke(keyring, keyId, { source: "config" });
  }
  return keyring;
}

function addTrusted(keyring: UpdateKeyring, key: TrustedUpdateKey): boolean {
  if (keyring.trusted.some((entry) => entry.keyId === key.keyId)) {
    return false;
  }
  if (keyring.revoked.some((entry) => entry.keyId === key.keyId)) {
    return false;
  }
  keyring.trusted.push(key);
  return true;
}

function revoke(
  keyring: UpdateKeyring,
  keyId: string,
  details: Omit<RevokedUpdateKey, "keyId">,
): boolean {
  const existing = keyring.revoked.find((entry) => entry.keyId === keyId);
  const index = keyring.trusted.findIndex((entry) => entry.keyId === keyId);
  const removed = index >= 0 ? keyring.trusted.splice(index, 1)[0] : undefined;
  if (existing) {
    existing.publicKeyPem ??= removed?.publicKeyPem ?? details.publicKeyPem;
    return false;
  }
  keyring.revoked.push({
    keyId,
    ...details,
    ...(removed?.publicKeyPem || details.publicKeyPem
      ? { publicKeyPem: removed?.publicKeyPem ?? details.publicKeyPem }
      : {}),
  });
  return true;
}

export function cloneKeyring(keyring: UpdateKeyring): UpdateKeyring {
  return {
    channel: keyring.channel,
    trusted: keyring.trusted.map((entry) => ({ ...entry })),
    revoked: keyring.revoked.map((entry) => ({ ...entry })),
    problems: [...keyring.problems],
    notices: [...keyring.notices],
    unknownKeyHint: keyring.unknownKeyHint,
  };
}

/** Persisted trust changes for one channel (written by the update agent). */
export type ChannelTrustState = {
  trusted: { keyId: string; publicKey: string; addedBy: string }[];
  revoked: { keyId: string; publicKey?: string; revokedBy?: string; reason?: string }[];
};

export function emptyChannelTrustState(): ChannelTrustState {
  return { trusted: [], revoked: [] };
}

/**
 * Overlay persisted trust changes on the configured key set.
 * Persisted revocations always apply. Persisted rollover keys fill free slots
 * after the configured keys; extra keys are skipped with a notice.
 */
export function keyringWithState(base: UpdateKeyring, state: ChannelTrustState): UpdateKeyring {
  const keyring = cloneKeyring(base);
  for (const entry of state.revoked) {
    revoke(keyring, entry.keyId, {
      source: "statement",
      ...(entry.publicKey ? { publicKeyPem: entry.publicKey } : {}),
      ...(entry.revokedBy ? { revokedBy: entry.revokedBy } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
    });
  }
  for (const entry of state.trusted) {
    if (keyring.trusted.some((key) => key.keyId === entry.keyId)) {
      continue;
    }
    if (keyring.revoked.some((key) => key.keyId === entry.keyId)) {
      continue;
    }
    let parsed: ParsedPublicKey;
    try {
      parsed = parseTrustedPublicKey(entry.publicKey);
    } catch {
      keyring.notices.push(`persisted key ${shortKeyId(entry.keyId)} is not a valid ed25519 key and was skipped`);
      continue;
    }
    if (parsed.keyId !== entry.keyId) {
      keyring.notices.push(`persisted key ${shortKeyId(entry.keyId)} does not match its key ID and was skipped`);
      continue;
    }
    if (keyring.trusted.length >= MAX_TRUSTED_KEY_SLOTS) {
      keyring.notices.push(
        `persisted key ${shortKeyId(entry.keyId)} was skipped because all ${MAX_TRUSTED_KEY_SLOTS} trusted key slots are in use`,
      );
      continue;
    }
    keyring.trusted.push({ ...parsed, source: "rollover", origin: entry.addedBy });
  }
  return keyring;
}

export type KeyStatementOutcome = {
  index: number;
  channel: UpdateKeyChannel;
  action: KeyStatementAction | "unknown";
  keyId: string;
  signerKeyId: string;
  status: "applied" | "unchanged" | "rejected";
  reason?: string;
};

export type KeyStatementResult = {
  keyring: UpdateKeyring;
  outcomes: KeyStatementOutcome[];
  /** Changes to persist on top of the previous channel state. */
  added: ChannelTrustState["trusted"];
  revoked: ChannelTrustState["revoked"];
};

type CheckedStatement = {
  index: number;
  statement: KeyStatement;
  signerKeyId: string;
  signature: Buffer;
  publicKey?: ParsedPublicKey;
};

/**
 * Apply signed key statements for one channel. Statements for the other
 * channel are ignored. Processing is deterministic:
 * revocations whose signer is trusted apply first, then one rollover at a time,
 * repeated until nothing changes. A revoked key never signs and is never re-added.
 * Statements that cannot be applied are reported as `rejected` and change nothing.
 */
export function applyKeyStatements(
  base: UpdateKeyring,
  statements: readonly SignedKeyStatement[],
): KeyStatementResult {
  const keyring = cloneKeyring(base);
  const outcomes: KeyStatementOutcome[] = [];
  const added: ChannelTrustState["trusted"] = [];
  const revokedOut: ChannelTrustState["revoked"] = [];
  const pending: CheckedStatement[] = [];

  statements.forEach((entry, index) => {
    const record = entry.statement as unknown as Record<string, unknown> | null;
    if (!record || typeof record !== "object" || record.channel !== keyring.channel) {
      return;
    }
    const checked = checkStatementShape(entry, index);
    if ("reason" in checked) {
      outcomes.push({
        index,
        channel: keyring.channel,
        action: record.action === "trust" || record.action === "revoke" ? record.action : "unknown",
        keyId: typeof record.keyId === "string" ? record.keyId : "",
        signerKeyId: entry.signerKeyId,
        status: "rejected",
        reason: checked.reason,
      });
      return;
    }
    pending.push(checked);
  });

  const settle = (item: CheckedStatement, status: KeyStatementOutcome["status"], reason?: string) => {
    outcomes.push({
      index: item.index,
      channel: keyring.channel,
      action: item.statement.action,
      keyId: item.statement.keyId,
      signerKeyId: item.signerKeyId,
      status,
      ...(reason ? { reason } : {}),
    });
    pending.splice(pending.indexOf(item), 1);
  };

  const signerFor = (item: CheckedStatement): TrustedUpdateKey | undefined =>
    keyring.trusted.find((key) => key.keyId === item.signerKeyId);

  const signatureValid = (item: CheckedStatement, signer: TrustedUpdateKey): boolean => {
    try {
      return verify(
        null,
        Buffer.from(canonicalJson(item.statement), "utf8"),
        createPublicKey(signer.publicKeyPem),
        item.signature,
      );
    } catch {
      return false;
    }
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const item of pending.filter((entry) => entry.statement.action === "revoke")) {
      const signer = signerFor(item);
      if (!signer) {
        continue;
      }
      if (!signatureValid(item, signer)) {
        settle(item, "rejected", `signature by ${shortKeyId(item.signerKeyId)} is invalid`);
        continue;
      }
      const reason = item.statement.reason;
      const applied = revoke(keyring, item.statement.keyId, {
        source: "statement",
        revokedBy: item.signerKeyId,
        ...(item.publicKey ? { publicKeyPem: item.publicKey.publicKeyPem } : {}),
        ...(reason ? { reason } : {}),
      });
      if (applied) {
        const stored = keyring.revoked.find((entry) => entry.keyId === item.statement.keyId);
        revokedOut.push({
          keyId: item.statement.keyId,
          ...(stored?.publicKeyPem ? { publicKey: stored.publicKeyPem } : {}),
          revokedBy: item.signerKeyId,
          ...(reason ? { reason } : {}),
        });
        changed = true;
      }
      settle(item, applied ? "applied" : "unchanged");
    }
    if (changed) {
      continue;
    }
    for (const item of pending.filter((entry) => entry.statement.action === "trust")) {
      const signer = signerFor(item);
      if (!signer) {
        continue;
      }
      if (!signatureValid(item, signer)) {
        settle(item, "rejected", `signature by ${shortKeyId(item.signerKeyId)} is invalid`);
        continue;
      }
      const target = item.publicKey;
      if (!target) {
        settle(item, "rejected", "trust statement has no public key");
        continue;
      }
      if (keyring.revoked.some((entry) => entry.keyId === target.keyId)) {
        settle(item, "rejected", `key ${shortKeyId(target.keyId)} is revoked and cannot be trusted again`);
        continue;
      }
      if (keyring.trusted.some((entry) => entry.keyId === target.keyId)) {
        settle(item, "unchanged");
        continue;
      }
      if (keyring.trusted.length >= MAX_TRUSTED_KEY_SLOTS) {
        settle(
          item,
          "rejected",
          `all ${MAX_TRUSTED_KEY_SLOTS} trusted key slots are in use; revoke a key before adding ${shortKeyId(target.keyId)}`,
        );
        continue;
      }
      keyring.trusted.push({ ...target, source: "rollover", origin: item.signerKeyId });
      added.push({ keyId: target.keyId, publicKey: target.publicKeyPem, addedBy: item.signerKeyId });
      settle(item, "applied");
      changed = true;
      break;
    }
  }

  for (const item of [...pending]) {
    const revoked = keyring.revoked.some((entry) => entry.keyId === item.signerKeyId);
    settle(
      item,
      "rejected",
      revoked
        ? `signer key ${shortKeyId(item.signerKeyId)} is revoked`
        : `signer key ${shortKeyId(item.signerKeyId)} is not trusted`,
    );
  }
  outcomes.sort((left, right) => left.index - right.index);
  return { keyring, outcomes, added, revoked: revokedOut };
}

function checkStatementShape(
  entry: SignedKeyStatement,
  index: number,
): CheckedStatement | { reason: string } {
  const statement = entry.statement as unknown as Record<string, unknown>;
  if (statement.format !== KEY_STATEMENT_FORMAT) {
    return { reason: "statement format is not supported" };
  }
  if (statement.formatVersion !== KEY_STATEMENT_FORMAT_VERSION) {
    return { reason: "statement format version is not supported" };
  }
  if (statement.action !== "trust" && statement.action !== "revoke") {
    return { reason: "statement action must be trust or revoke" };
  }
  const keyId = typeof statement.keyId === "string" ? statement.keyId : "";
  if (!isKeyId(keyId)) {
    return { reason: "statement keyId must be a lowercase 64-character hex fingerprint" };
  }
  if (typeof statement.issuedAt !== "string" || Number.isNaN(Date.parse(statement.issuedAt))) {
    return { reason: "statement issuedAt must be an ISO timestamp" };
  }
  if (statement.reason !== undefined && (typeof statement.reason !== "string" || statement.reason.length > 200)) {
    return { reason: "statement reason must be a string of at most 200 characters" };
  }
  if (!isKeyId(entry.signerKeyId)) {
    return { reason: "signerKeyId must be a 64-character hex fingerprint" };
  }
  let publicKey: ParsedPublicKey | undefined;
  if (statement.publicKey !== undefined) {
    if (typeof statement.publicKey !== "string") {
      return { reason: "statement publicKey must be a string" };
    }
    try {
      publicKey = parseTrustedPublicKey(statement.publicKey);
    } catch (error) {
      return { reason: error instanceof Error ? error.message : "statement publicKey is invalid" };
    }
    if (publicKey.keyId !== keyId) {
      return { reason: "statement publicKey does not match keyId" };
    }
  } else if (statement.action === "trust") {
    return { reason: "trust statement requires publicKey" };
  }
  const signature = Buffer.from(entry.signature, "base64");
  if (signature.length === 0) {
    return { reason: "statement signature is empty" };
  }
  return {
    index,
    statement: entry.statement,
    signerKeyId: entry.signerKeyId,
    signature,
    ...(publicKey ? { publicKey } : {}),
  };
}

/**
 * Sign a key statement with an Ed25519 PKCS#8 private key.
 * For `trust`, pass the new public key. For `revoke`, pass a key ID or a public key.
 */
export function signKeyStatement(input: {
  channel: UpdateKeyChannel;
  action: KeyStatementAction;
  signerPrivateKeyPem: string;
  publicKey?: string;
  keyId?: string;
  issuedAt?: string;
  reason?: string;
}): SignedKeyStatement {
  const signer = createPrivateKey(input.signerPrivateKeyPem);
  if (signer.asymmetricKeyType !== "ed25519") {
    throw new Error("signing key must be an ed25519 private key");
  }
  const target = input.publicKey ? parseTrustedPublicKey(input.publicKey) : undefined;
  const keyId = target?.keyId ?? (input.keyId ?? "").trim().toLowerCase();
  if (!isKeyId(keyId)) {
    throw new Error("a public key or a 64-character hex key ID is required");
  }
  if (input.keyId && target && input.keyId.trim().toLowerCase() !== target.keyId) {
    throw new Error("keyId does not match the public key");
  }
  if (input.action === "trust" && !target) {
    throw new Error("a trust statement requires the new public key");
  }
  const reason = input.reason?.trim();
  if (reason && reason.length > 200) {
    throw new Error("reason must be at most 200 characters");
  }
  const statement: KeyStatement = {
    format: KEY_STATEMENT_FORMAT,
    formatVersion: KEY_STATEMENT_FORMAT_VERSION,
    channel: input.channel,
    action: input.action,
    keyId,
    ...(target ? { publicKey: target.publicKeyPem } : {}),
    issuedAt: input.issuedAt ?? new Date().toISOString(),
    ...(reason ? { reason } : {}),
  };
  const signature = sign(null, Buffer.from(canonicalJson(statement), "utf8"), signer);
  return {
    statement,
    signerKeyId: publicKeyId(createPublicKey(signer)),
    signature: signature.toString("base64"),
  };
}

/** One-line summary for logs and admin output. */
export function describeKeyring(keyring: UpdateKeyring): string {
  const trusted = keyring.trusted.map((key) => `${shortKeyId(key.keyId)} (${key.source})`).join(", ") || "none";
  const revoked = keyring.revoked.map((key) => shortKeyId(key.keyId)).join(", ") || "none";
  return `${keyring.channel}: trusted ${trusted}; revoked ${revoked}`;
}

/** Admin-facing text for statements that were not applied. Empty when every statement applied. */
export function describeRejectedStatements(outcomes: readonly KeyStatementOutcome[]): string {
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
  if (rejected.length === 0) {
    return "";
  }
  return rejected
    .map(
      (outcome) =>
        `${outcome.channel} ${outcome.action} statement for ${shortKeyId(outcome.keyId) || "an unknown key"} was rejected: ${outcome.reason ?? "unknown reason"}`,
    )
    .join("; ");
}
