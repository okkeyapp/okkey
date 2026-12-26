/**
 * Docker Engine access for the update-agent e2e suites.
 *
 * The update agent talks to the Docker Engine API over a Unix socket only
 * (DOCKER_SOCKET, default /var/run/docker.sock); it does not read DOCKER_HOST.
 * When the job runs against a remote daemon (DOCKER_HOST=tcp://host:port, for
 * example a Docker-in-Docker service) and no socket is mounted into the job,
 * expose a local Unix socket that forwards to that daemon, using the same TLS
 * client certificates as the docker CLI (DOCKER_TLS_VERIFY / DOCKER_CERT_PATH).
 */
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";

export const DEFAULT_DOCKER_SOCKET = "/var/run/docker.sock";

export type DockerSocketBridge = {
  socketPath: string;
  bridged: boolean;
  close: () => Promise<void>;
};

function isSocket(filePath: string): boolean {
  try {
    return statSync(filePath).isSocket();
  } catch {
    return false;
  }
}

function truthy(value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

function parseTcpDockerHost(dockerHost: string): { host: string; port: number } | null {
  const match = /^tcp:\/\/(\[[^\]]+\]|[^/:]+)(?::(\d+))?\/?$/.exec(dockerHost.trim());
  if (!match) {
    return null;
  }
  const host = match[1].replace(/^\[|\]$/g, "");
  const port = match[2] ? Number(match[2]) : 2375;
  return { host, port };
}

function tlsOptions(target: { host: string; port: number }): tls.ConnectionOptions | null {
  const certPath = (process.env.DOCKER_CERT_PATH ?? "").trim();
  const verify = truthy(process.env.DOCKER_TLS_VERIFY);
  if (!verify && !certPath) {
    return null;
  }
  const options: tls.ConnectionOptions = {
    servername: net.isIP(target.host) ? undefined : target.host,
    rejectUnauthorized: verify,
  };
  if (certPath) {
    const read = (name: string): Buffer | undefined => {
      const file = path.join(certPath, name);
      return existsSync(file) ? readFileSync(file) : undefined;
    };
    const ca = read("ca.pem");
    const cert = read("cert.pem");
    const key = read("key.pem");
    if (verify && !ca) {
      throw new Error(`DOCKER_TLS_VERIFY is set but ${path.join(certPath, "ca.pem")} is missing`);
    }
    if (ca) options.ca = ca;
    if (cert) options.cert = cert;
    if (key) options.key = key;
  }
  return options;
}

/**
 * Host name on which ports published by the Docker daemon are reachable from
 * this process. Honors OKKEY_E2E_REGISTRY_PROBE_HOST, otherwise derives the
 * daemon host from DOCKER_HOST=tcp://<host>:<port>, otherwise 127.0.0.1.
 */
export function registryProbeHost(): string {
  const explicit = (process.env.OKKEY_E2E_REGISTRY_PROBE_HOST ?? "").trim();
  if (explicit) {
    return explicit;
  }
  const tcp = parseTcpDockerHost(process.env.DOCKER_HOST ?? "");
  return tcp ? tcp.host : "127.0.0.1";
}

/**
 * Make sure the update agent can reach the Docker Engine through a Unix socket.
 * Sets DOCKER_SOCKET in this process environment when a bridge is created.
 */
export async function ensureDockerSocket(): Promise<DockerSocketBridge> {
  const configured = (process.env.DOCKER_SOCKET ?? "").trim();
  const preferred = configured || DEFAULT_DOCKER_SOCKET;
  if (isSocket(preferred)) {
    return { socketPath: preferred, bridged: false, close: async () => {} };
  }

  const dockerHost = (process.env.DOCKER_HOST ?? "").trim();
  if (dockerHost.startsWith("unix://")) {
    const socketPath = dockerHost.slice("unix://".length);
    if (isSocket(socketPath)) {
      process.env.DOCKER_SOCKET = socketPath;
      return { socketPath, bridged: false, close: async () => {} };
    }
  }

  const target = parseTcpDockerHost(dockerHost);
  if (!target) {
    throw new Error(
      `Docker socket ${preferred} is not available and DOCKER_HOST (${dockerHost || "unset"}) is not a tcp:// endpoint; cannot run the update-agent e2e`,
    );
  }

  const secure = tlsOptions(target);
  const socketPath = path.join(tmpdir(), `okkey-e2e-docker-${process.pid}.sock`);
  rmSync(socketPath, { force: true });

  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream: net.Socket = secure
      ? tls.connect({ ...secure, host: target.host, port: target.port })
      : net.connect({ host: target.host, port: target.port });
    if (upstream instanceof tls.TLSSocket) {
    }
    sockets.add(client);
    sockets.add(upstream);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    // Half-close instead of destroy: the Engine API may close one direction
    // (for example after a request without keep-alive) while the response is
    // still being written the other way.
    client.on("error", drop);
    client.on("close", () => {
      sockets.delete(client);
      sockets.delete(upstream);
    });
    upstream.on("close", () => {
      sockets.delete(client);
      sockets.delete(upstream);
    });
    client.pipe(upstream);
    upstream.pipe(client);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });

  process.env.DOCKER_SOCKET = socketPath;
  return {
    socketPath,
    bridged: true,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(socketPath, { force: true });
    },
  };
}
