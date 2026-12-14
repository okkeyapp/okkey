import {
  CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV,
  resolveTrustedCorePublicKey,
} from "../system-updates/trusted-key.ts";
import { createDockerCosignRunner, createPreferPathCosignRunner } from "./docker-cosign.ts";
import { createDockerApplyEngine, unixSocketTransport } from "./docker-engine.ts";
import { LICENSE_KEY_ENV } from "./license-registry-token.ts";
import { createUpdateAgentLogger } from "./log.ts";
import { startUpdateAgentServer } from "./server.ts";

const port = Number(process.env.OKKEY_UPDATE_AGENT_PORT ?? "8090");
const token = process.env.OKKEY_UPDATE_AGENT_TOKEN ?? "";
/** Non-empty OKKEY_UPDATE_TRUSTED_PUBLIC_KEY overrides the built-in default. */
const publicKeyPem = resolveTrustedCorePublicKey(
  process.env[CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV],
);
const enterprisePublicKeyPem = process.env.OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY ?? "";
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

const transport = unixSocketTransport(socketPath);
const runCosign = createPreferPathCosignRunner(createDockerCosignRunner(transport));

const server = startUpdateAgentServer({
  port,
  token,
  publicKeyPem,
  enterprisePublicKeyPem,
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
