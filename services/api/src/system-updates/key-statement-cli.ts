/**
 * Create and inspect signed update-key statements (rollover and revocation).
 *
 * The signing key is read from OKKEY_UPDATE_KEY_STATEMENT_SIGNING_KEY (Ed25519
 * PKCS#8 PEM) and is never accepted on the command line. It must be a key that
 * installations already trust on the same channel.
 *
 *   # Trust a new key (rollover), signed by the current key
 *   OKKEY_UPDATE_KEY_STATEMENT_SIGNING_KEY="$(cat current-key.pem)" \
 *   node --experimental-strip-types services/api/src/system-updates/key-statement-cli.ts \
 *     trust --channel core --public-key new-key.pub.pem --out key-statements.json
 *
 *   # Revoke a key by ID (or --public-key)
 *   OKKEY_UPDATE_KEY_STATEMENT_SIGNING_KEY="$(cat new-key.pem)" \
 *   node --experimental-strip-types services/api/src/system-updates/key-statement-cli.ts \
 *     revoke --channel core --key-id <64-hex> --reason "retired" --out key-statements.json
 *
 *   # Print a key ID
 *   node --experimental-strip-types services/api/src/system-updates/key-statement-cli.ts \
 *     fingerprint --public-key new-key.pub.pem
 *
 *   # Dry-run statements against a key set (defaults to the env-configured set)
 *   node --experimental-strip-types services/api/src/system-updates/key-statement-cli.ts \
 *     inspect --channel core --statements key-statements.json [--trusted-public-key k.pem]...
 *
 * `--out` appends to a JSON array file (created when missing). Without `--out`
 * the statement is printed. Publish the file with build-core-release-package.ts
 * `--key-statements`, in an enterprise feed's `keyStatements`, or in an offline
 * bundle with scripts/build-offline-bundle.mjs `--key-statements`.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseSignedKeyStatements,
  type SignedKeyStatement,
  type UpdateKeyChannel,
} from "./package-format.ts";
import {
  applyKeyStatements,
  describeKeyring,
  keyringFromPublicKeys,
  parseTrustedPublicKey,
  resolveConfiguredKeyring,
  signKeyStatement,
} from "./update-keyring.ts";

export const KEY_STATEMENT_SIGNING_KEY_ENV = "OKKEY_UPDATE_KEY_STATEMENT_SIGNING_KEY";

export function readStatementSigningKey(env: NodeJS.ProcessEnv = process.env): string {
  const pem = (env[KEY_STATEMENT_SIGNING_KEY_ENV] ?? "").trim().replace(/\\n/g, "\n");
  if (!pem.includes("BEGIN PRIVATE KEY")) {
    throw new Error(`${KEY_STATEMENT_SIGNING_KEY_ENV} must be an ed25519 PKCS#8 PEM private key`);
  }
  return pem;
}

/** Append statements to a JSON array file, creating it when missing. */
export function appendKeyStatements(filePath: string, statements: readonly SignedKeyStatement[]): SignedKeyStatement[] {
  const existing = existsSync(filePath) ? readStatements(filePath) : [];
  const next = [...existing, ...statements];
  parseSignedKeyStatements(next, "FEED_INVALID");
  writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function readStatements(filePath: string): SignedKeyStatement[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    throw new Error(`${filePath} is not a JSON key statements file`);
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? (parsed as { keyStatements?: unknown }).keyStatements
      : undefined;
  return parseSignedKeyStatements(list ?? [], "FEED_INVALID") ?? [];
}

function argValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

function argValues(argv: readonly string[], name: string): string[] {
  const values: string[] = [];
  argv.forEach((entry, index) => {
    if (entry === name) {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${name} requires a value`);
      }
      values.push(value);
    }
  });
  return values;
}

function channelArg(argv: readonly string[]): UpdateKeyChannel {
  const channel = argValue(argv, "--channel");
  if (channel !== "core" && channel !== "enterprise") {
    throw new Error("--channel must be core or enterprise");
  }
  return channel;
}

export function runKeyStatementCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  write: (text: string) => void = (text) => process.stdout.write(text),
): void {
  const command = argv[0];
  const rest = argv.slice(1);
  if (command === "fingerprint") {
    const file = argValue(rest, "--public-key");
    if (!file) {
      throw new Error("--public-key is required");
    }
    write(`${parseTrustedPublicKey(readFileSync(file, "utf8")).keyId}\n`);
    return;
  }
  if (command === "trust" || command === "revoke") {
    const channel = channelArg(rest);
    const publicKeyFile = argValue(rest, "--public-key");
    const keyId = argValue(rest, "--key-id");
    if (command === "trust" && !publicKeyFile) {
      throw new Error("trust requires --public-key");
    }
    if (command === "revoke" && !publicKeyFile && !keyId) {
      throw new Error("revoke requires --key-id or --public-key");
    }
    const statement = signKeyStatement({
      channel,
      action: command,
      signerPrivateKeyPem: readStatementSigningKey(env),
      ...(publicKeyFile ? { publicKey: readFileSync(publicKeyFile, "utf8") } : {}),
      ...(keyId ? { keyId } : {}),
      ...(argValue(rest, "--issued-at") ? { issuedAt: argValue(rest, "--issued-at") } : {}),
      ...(argValue(rest, "--reason") ? { reason: argValue(rest, "--reason") } : {}),
    });
    const out = argValue(rest, "--out");
    if (out) {
      const all = appendKeyStatements(path.resolve(out), [statement]);
      write(`Wrote ${command} statement for ${statement.statement.keyId} to ${out} (${all.length} total)\n`);
      return;
    }
    write(`${JSON.stringify(statement, null, 2)}\n`);
    return;
  }
  if (command === "inspect") {
    const channel = channelArg(rest);
    const file = argValue(rest, "--statements");
    if (!file) {
      throw new Error("--statements is required");
    }
    const trustedFiles = argValues(rest, "--trusted-public-key");
    const base =
      trustedFiles.length > 0
        ? keyringFromPublicKeys(
            channel,
            trustedFiles.map((entry) => readFileSync(entry, "utf8")),
            argValues(rest, "--revoked-key-id"),
          )
        : resolveConfiguredKeyring(channel, env);
    const result = applyKeyStatements(base, readStatements(file));
    write(
      `${JSON.stringify(
        {
          before: describeKeyring(base),
          after: describeKeyring(result.keyring),
          problems: result.keyring.problems,
          outcomes: result.outcomes,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  throw new Error("Usage: key-statement-cli.ts <trust|revoke|fingerprint|inspect> [options]");
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invoked && invoked === fileURLToPath(import.meta.url)) {
  try {
    runKeyStatementCli(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : "key statement command failed";
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}
