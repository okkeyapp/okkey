import {
  CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV,
  resolveTrustedCorePublicKey,
} from "../system-updates/trusted-key.ts";
import { describeKeyring, resolveConfiguredKeyring } from "../system-updates/update-keyring.ts";
import { createDockerCosignRunner, createPreferPathCosignRunner } from "./docker-cosign.ts";
import { createDockerApplyEngine, unixSocketTransport } from "./docker-engine.ts";
import { LICENSE_KEY_ENV } from "./license-registry-token.ts";
import { createUpdateAgentLogger } from "./log.ts";
import { startUpdateAgentServer } from "./server.ts";
import {
  DEFAULT_TRUST_STATE_FILE_NAME,
  fileTrustStore,
  TRUST_STATE_FILE_ENV,
} from "./trust-store.ts";

const port = Number(process.env.OKKEY_UPDATE_AGENT_PORT ?? "8090");
const token = process.env.OKKEY_UPDATE_AGENT_TOKEN ?? "";
/** Non-empty OKKEY_UPDATE_TRUSTED_PUBLIC_KEY overrides the built-in default. */
const publicKeyPem = resolveTrustedCorePublicKey(
  process.env[CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV],
);
const enterprisePublicKeyPem = process.env.OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY ?? "";
/** Up to 3 slots per channel plus the local revocation list. Slot 1 is the variable above. */
const coreKeyring = resolveConfiguredKeyring("core", process.env);
const enterpriseKeyring = resolveConfiguredKeyring("enterprise", process.env);
const coreVersion = process.env.OKKEY_VERSION ?? "";
const isolated = ["1", "true", "yes"].includes(
  (process.env.OKKEY_UPDATE_ISOLATED ?? "").trim().toLowerCase(),
);
const project = (process.env.OKKEY_COMPOSE_PROJECT ?? "okkey").trim() || "okkey";
const installDir = (process.env.OKKEY_INSTALL_DIR ?? "/okkey").replace(/\/$/, "");
const socketPath = process.env.DOCKER_SOCKET ?? "/var/run/docker.sock";

const licenseKey = (process.env[LICENSE_KEY_ENV] ?? "").trim();
const logger = createUpdateAgentLogger(undefined, [
  token,
  ...(licenseKey.length >= 6 ? [licenseKey] : []),
]);

const trustStatePath =
  (process.env[TRUST_STATE_FILE_ENV] ?? "").trim() || `${installDir}/${DEFAULT_TRUST_STATE_FILE_NAME}`;

for (const keyring of [coreKeyring, enterpriseKeyring]) {
  logger.log("trust_update", "update signing keys configured", { keys: describeKeyring(keyring) });
  for (const problem of keyring.problems) {
    logger.log(
      "trust_update",
      "update signing key configuration is invalid; packages on this channel are refused",
      { channel: keyring.channel, problem },
      "error",
    );
  }
}

const transport = unixSocketTransport(socketPath);
const runCosign = createPreferPathCosignRunner(createDockerCosignRunner(transport));

const server = startUpdateAgentServer({
  port,
  token,
  publicKeyPem,
  enterprisePublicKeyPem,
  coreKeyring,
  enterpriseKeyring,
  trustStore: fileTrustStore(trustStatePath),
  coreVersion,
  isolated,
  project,
  envFilePath: `${installDir}/.env`,
  engine: createDockerApplyEngine(transport, { logger }),
  runCosign,
  logger,
});

server.on("listening", () => {
  process.stdout.write(`okkey update agent listening on ${port}\n`);
});
