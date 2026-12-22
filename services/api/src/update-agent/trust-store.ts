import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { SystemUpdateError } from "../system-updates/errors.ts";
import { UPDATE_KEY_CHANNELS, type UpdateKeyChannel } from "../system-updates/package-format.ts";
import {
  emptyChannelTrustState,
  isKeyId,
  type ChannelTrustState,
  type KeyStatementResult,
} from "../system-updates/update-keyring.ts";

export const TRUST_STATE_FORMAT = "okkey-update-trust-state";
export const TRUST_STATE_FORMAT_VERSION = 1;
/** Overrides the default trust state path (`<install dir>/update-trust-state.json`). */
export const TRUST_STATE_FILE_ENV = "OKKEY_UPDATE_TRUST_STATE_FILE";
export const DEFAULT_TRUST_STATE_FILE_NAME = "update-trust-state.json";

export type TrustState = Record<UpdateKeyChannel, ChannelTrustState>;

export type TrustStore = {
  read(): TrustState;
  write(state: TrustState): void;
};

export function emptyTrustState(): TrustState {
  return { core: emptyChannelTrustState(), enterprise: emptyChannelTrustState() };
}

/** In-memory store. Trust changes survive across jobs of one agent process only. */
export function memoryTrustStore(initial: TrustState = emptyTrustState()): TrustStore {
  let current = cloneState(initial);
  return {
    read: () => cloneState(current),
    write(state) {
      current = cloneState(state);
    },
  };
}

/**
 * JSON file store. A missing file is an empty state. An unreadable or malformed
 * file fails closed: persisted revocations must not be silently dropped.
 */
export function fileTrustStore(filePath: string): TrustStore {
  return {
    read() {
      let text: string;
      try {
        text = readFileSync(filePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return emptyTrustState();
        }
        throw trustStateError(filePath, "could not be read");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        throw trustStateError(filePath, "is not valid JSON");
      }
      return parseTrustState(parsed, filePath);
    },
    write(state) {
      const document = {
        format: TRUST_STATE_FORMAT,
        formatVersion: TRUST_STATE_FORMAT_VERSION,
        channels: state,
      };
      const temp = `${filePath}.${process.pid}.tmp`;
      try {
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o644 });
        renameSync(temp, filePath);
      } catch {
        throw new SystemUpdateError(
          500,
          "TRUST_STATE_WRITE_FAILED",
          `The update signing key state could not be saved to ${filePath}. Nothing was applied`,
        );
      }
    },
  };
}

function trustStateError(filePath: string, detail: string): SystemUpdateError {
  return new SystemUpdateError(
    500,
    "TRUST_STATE_INVALID",
    `The update signing key state file ${filePath} ${detail}. Restore it from a backup or fix it, then retry. Nothing was applied`,
  );
}

export function parseTrustState(value: unknown, filePath = "update trust state"): TrustState {
  const record = asRecord(value);
  if (
    !record ||
    record.format !== TRUST_STATE_FORMAT ||
    record.formatVersion !== TRUST_STATE_FORMAT_VERSION
  ) {
    throw trustStateError(filePath, "has an unsupported format");
  }
  const channels = asRecord(record.channels) ?? {};
  const state = emptyTrustState();
  for (const channel of UPDATE_KEY_CHANNELS) {
    const entry = channels[channel];
    if (entry === undefined) {
      continue;
    }
    const channelRecord = asRecord(entry);
    if (!channelRecord || !Array.isArray(channelRecord.trusted ?? []) || !Array.isArray(channelRecord.revoked ?? [])) {
      throw trustStateError(filePath, `has an invalid ${channel} entry`);
    }
    for (const item of (channelRecord.trusted ?? []) as unknown[]) {
      const key = asRecord(item);
      const keyId = typeof key?.keyId === "string" ? key.keyId : "";
      if (!key || !isKeyId(keyId) || typeof key.publicKey !== "string" || typeof key.addedBy !== "string") {
        throw trustStateError(filePath, `has an invalid ${channel} trusted key`);
      }
      state[channel].trusted.push({ keyId, publicKey: key.publicKey, addedBy: key.addedBy });
    }
    for (const item of (channelRecord.revoked ?? []) as unknown[]) {
      const key = asRecord(item);
      const keyId = typeof key?.keyId === "string" ? key.keyId : "";
      if (!key || !isKeyId(keyId)) {
        throw trustStateError(filePath, `has an invalid ${channel} revoked key`);
      }
      state[channel].revoked.push({
        keyId,
        ...(typeof key.publicKey === "string" ? { publicKey: key.publicKey } : {}),
        ...(typeof key.revokedBy === "string" ? { revokedBy: key.revokedBy } : {}),
        ...(typeof key.reason === "string" ? { reason: key.reason } : {}),
      });
    }
  }
  return state;
}

/**
 * Merge the changes from one statement run into the persisted channel state.
 * Revocations are append-only. A newly revoked key is removed from the persisted trusted list.
 */
export function mergeChannelState(
  previous: ChannelTrustState,
  result: Pick<KeyStatementResult, "added" | "revoked">,
): { state: ChannelTrustState; changed: boolean } {
  const revokedIds = new Set(previous.revoked.map((entry) => entry.keyId));
  const revoked = [...previous.revoked];
  for (const entry of result.revoked) {
    if (!revokedIds.has(entry.keyId)) {
      revokedIds.add(entry.keyId);
      revoked.push(entry);
    }
  }
  const trusted = previous.trusted.filter((entry) => !revokedIds.has(entry.keyId));
  for (const entry of result.added) {
    if (!revokedIds.has(entry.keyId) && !trusted.some((key) => key.keyId === entry.keyId)) {
      trusted.push(entry);
    }
  }
  const changed =
    revoked.length !== previous.revoked.length ||
    trusted.length !== previous.trusted.length ||
    trusted.some((entry, index) => previous.trusted[index]?.keyId !== entry.keyId);
  return { state: { trusted, revoked }, changed };
}

function cloneState(state: TrustState): TrustState {
  return JSON.parse(JSON.stringify(state)) as TrustState;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}
