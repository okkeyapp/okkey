#!/usr/bin/env node
/**
 * TSK-511 / TSK-514: web SPA nginx must revalidate index.html / SPA routes,
 * long-cache hashed /assets/* and short-cache icons on successful responses
 * only, and must not attach long-lived Cache-Control to 404s for those paths.
 * Shared headers include must be wired so nested add_header does not drop
 * security headers.
 *
 * Usage:
 *   node scripts/check-web-nginx-cache-headers.mjs
 *   node scripts/check-web-nginx-cache-headers.mjs --with-nginx
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireNginx = process.argv.includes("--with-nginx");

function fail(message) {
  console.error(`check-web-nginx-cache-headers: ${message}`);
  process.exitCode = 1;
}

function read(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), "utf8");
}

function assertIncludes(haystack, needle, label) {
  if (!haystack.includes(needle)) {
    fail(`${label}: missing ${JSON.stringify(needle)}`);
  }
}

function assertMatch(haystack, regex, label) {
  if (!regex.test(haystack)) {
    fail(`${label}: pattern ${regex} not found`);
  }
}

function assertNotMatch(haystack, regex, label) {
  if (regex.test(haystack)) {
    fail(`${label}: forbidden pattern ${regex} found`);
  }
}

function cacheControlLooksLongLived(value) {
  if (!value) return false;
  const normalized = String(value).toLowerCase();
  if (normalized.includes("immutable")) return true;
  const maxAge = normalized.match(/max-age\s*=\s*(\d+)/);
  if (!maxAge) return false;
  // Anything at or above one day is treated as a long cache for error responses.
  return Number(maxAge[1]) >= 86400;
}

// --- Static source checks ---
const nginxConf = read("apps/web/docker/nginx.conf");
const headersInc = read("apps/web/docker/okkey-headers.inc");
const dockerfile = read("apps/web/Dockerfile");

assertIncludes(
  dockerfile,
  "COPY apps/web/docker/okkey-headers.inc /etc/nginx/okkey-headers.inc",
  "apps/web/Dockerfile",
);
assertNotMatch(
  dockerfile,
  /COPY\s+apps\/web\/docker\/okkey-headers\.inc\s+\/etc\/nginx\/conf\.d\/\S+\.conf/,
  "apps/web/Dockerfile must not install the headers include as conf.d/*.conf",
);

assertIncludes(nginxConf, "include /etc/nginx/okkey-headers.inc;", "nginx.conf");
assertIncludes(nginxConf, "location ^~ /assets/", "nginx.conf");

// Long-lived Cache-Control must be success-only (no `always`) for assets/icons.
assertMatch(
  nginxConf,
  /location\s+\^\~\s+\/assets\/\s*\{[^}]*add_header\s+Cache-Control\s+"public,\s*max-age=31536000,\s*immutable";/s,
  "nginx.conf /assets/ success Cache-Control",
);
assertNotMatch(
  nginxConf,
  /location\s+\^\~\s+\/assets\/\s*\{[^}]*add_header\s+Cache-Control\s+"public,\s*max-age=31536000,\s*immutable"\s+always;/s,
  "nginx.conf /assets/ must not use always on immutable Cache-Control",
);
assertMatch(
  nginxConf,
  /location\s+~\*\s+\\\.\(png\|jpg\|jpeg\|gif\|svg\|ico\|woff2\?\)\$\s*\{[^}]*add_header\s+Cache-Control\s+"public,\s*max-age=86400";/s,
  "nginx.conf icons success Cache-Control",
);
assertNotMatch(
  nginxConf,
  /location\s+~\*\s+\\\.\(png\|jpg\|jpeg\|gif\|svg\|ico\|woff2\?\)\$\s*\{[^}]*add_header\s+Cache-Control\s+"public,\s*max-age=86400"\s+always;/s,
  "nginx.conf icons must not use always on Cache-Control",
);

// SPA / revalidate paths keep no-cache|no-store with always (TSK-511).
assertMatch(
  nginxConf,
  /location\s+\/\s*\{[^}]*add_header\s+Cache-Control\s+"no-cache"\s+always;[^}]*try_files\s+\$uri\s+\$uri\/\s+\/index\.html;/s,
  "nginx.conf SPA location /",
);
assertMatch(
  nginxConf,
  /location\s+=\s+\/config\.js\s*\{[^}]*add_header\s+Cache-Control\s+"no-store"\s+always;/s,
  "nginx.conf /config.js",
);
assertMatch(
  nginxConf,
  /location\s+~\*\s+\\.webmanifest\$\s*\{[^}]*add_header\s+Cache-Control\s+"no-cache"\s+always;/s,
  "nginx.conf webmanifest",
);
assertMatch(
  nginxConf,
  /location\s+~\*\s+\/\(\?:sw\|service-worker\)\\.js\$\s*\{[^}]*add_header\s+Cache-Control\s+"no-cache"\s+always;/s,
  "nginx.conf service worker",
);

// Every location that calls add_header must also include the shared snippet
// (nginx does not inherit add_header from parent scopes into nested locations).
const locationBlocks = [...nginxConf.matchAll(/location\s+[^{]+\{([\s\S]*?)\n  \}/g)];
if (locationBlocks.length < 4) {
  fail(`nginx.conf: expected multiple location blocks, found ${locationBlocks.length}`);
}
for (const match of locationBlocks) {
  const body = match[1];
  if (!/add_header\b/.test(body)) continue;
  if (!body.includes("include /etc/nginx/okkey-headers.inc;")) {
    fail("nginx.conf: location with add_header is missing okkey-headers.inc include");
  }
}

if (!headersInc.includes("Nested `location` blocks")) {
  fail("okkey-headers.inc: missing footgun documentation for nested add_header");
}
if (!headersInc.includes("long-lived Cache-Control")) {
  fail("okkey-headers.inc: missing guidance against long-lived Cache-Control with always");
}

if (process.exitCode) {
  process.exit(process.exitCode);
}

console.log("check-web-nginx-cache-headers: static checks ok");

function whichNginx() {
  const result = spawnSync("sh", ["-c", "command -v nginx"], { encoding: "utf8" });
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

function fetchHeaders(url) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: "HEAD" }, (res) => {
      resolve({ statusCode: res.statusCode ?? 0, headers: res.headers });
      res.resume();
    });
    req.on("error", reject);
    req.end();
  });
}

function waitForPort(port, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/", method: "HEAD", timeout: 500 },
        (res) => {
          res.resume();
          resolve();
        },
      );
      req.on("error", () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`nginx did not accept connections on :${port}`));
          return;
        }
        setTimeout(tryOnce, 50);
      });
      req.on("timeout", () => {
        req.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`nginx did not accept connections on :${port}`));
          return;
        }
        setTimeout(tryOnce, 50);
      });
      req.end();
    };
    tryOnce();
  });
}

async function runNginxSmoke() {
  const nginxBin = whichNginx();
  if (!nginxBin) {
    if (requireNginx) {
      fail("nginx binary not found (required by --with-nginx)");
    } else {
      console.log("check-web-nginx-cache-headers: skipped nginx smoke (nginx not installed)");
    }
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "okkey-web-nginx-"));
  // Root-run CI containers create the temp dir as 0700; nginx workers drop to `nobody`.
  fs.chmodSync(tmp, 0o755);
  const htmlDir = path.join(tmp, "html");
  const confDir = path.join(tmp, "conf");
  const logDir = path.join(tmp, "logs");
  const runDir = path.join(tmp, "run");
  fs.mkdirSync(htmlDir);
  fs.mkdirSync(path.join(htmlDir, "assets"));
  fs.mkdirSync(confDir);
  fs.mkdirSync(logDir);
  fs.mkdirSync(runDir);

  fs.writeFileSync(path.join(htmlDir, "index.html"), "<!doctype html><title>okkey</title>\n");
  fs.writeFileSync(path.join(htmlDir, "config.js"), "window.__OKKEY_RUNTIME__={apiBaseUrl:''};\n");
  fs.writeFileSync(path.join(htmlDir, "assets", "app.js"), "console.log(1);\n");
  fs.writeFileSync(path.join(htmlDir, "site.webmanifest"), '{"name":"Okkey"}\n');
  fs.writeFileSync(path.join(htmlDir, "favicon.ico"), "ico");
  fs.writeFileSync(path.join(htmlDir, "sw.js"), "// sw\n");
  fs.copyFileSync(
    path.join(repoRoot, "apps/web/docker/okkey-headers.inc"),
    path.join(confDir, "okkey-headers.inc"),
  );

  const port = 18080 + Math.floor(Math.random() * 1000);
  const rewrittenServer = nginxConf
    .replaceAll("/etc/nginx/okkey-headers.inc", path.join(confDir, "okkey-headers.inc"))
    .replace(/listen\s+80;/, `listen 127.0.0.1:${port};`)
    .replace(/root\s+\/usr\/share\/nginx\/html;/, `root ${htmlDir};`);
  const tempPaths = [
    ["client_body_temp_path", "body"],
    ["proxy_temp_path", "proxy"],
    ["fastcgi_temp_path", "fastcgi"],
    ["uwsgi_temp_path", "uwsgi"],
    ["scgi_temp_path", "scgi"],
  ]
    .map(([directive, name]) => {
      const dir = path.join(tmp, "nginx-temp", name);
      fs.mkdirSync(dir, { recursive: true });
      return `${directive} ${dir};`;
    })
    .join("\n  ");
  const standalone = `
worker_processes 1;
error_log ${path.join(logDir, "error.log")};
pid ${path.join(runDir, "nginx.pid")};
events { worker_connections 64; }
http {
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  access_log ${path.join(logDir, "access.log")};
  sendfile on;
  ${tempPaths}
  ${rewrittenServer}
}
`;
  const confPath = path.join(confDir, "nginx.conf");
  fs.writeFileSync(confPath, standalone);

  const child = spawn(nginxBin, ["-c", confPath, "-g", "daemon off;"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  try {
    await waitForPort(port, 5000);

    const expectations = [
      { path: "/", cache: "no-cache" },
      { path: "/workspace/items", cache: "no-cache" },
      { path: "/index.html", cache: "no-cache" },
      { path: "/assets/app.js", cache: "public, max-age=31536000, immutable" },
      { path: "/config.js", cache: "no-store" },
      { path: "/site.webmanifest", cache: "no-cache" },
      { path: "/sw.js", cache: "no-cache" },
      { path: "/favicon.ico", cache: "public, max-age=86400" },
    ];

    for (const item of expectations) {
      const { statusCode, headers } = await fetchHeaders(`http://127.0.0.1:${port}${item.path}`);
      if (statusCode !== 200) {
        fail(`${item.path}: expected HTTP 200, got ${statusCode}`);
        continue;
      }
      const cacheControl = headers["cache-control"];
      if (cacheControl !== item.cache) {
        fail(
          `${item.path}: Cache-Control expected ${JSON.stringify(item.cache)}, got ${JSON.stringify(cacheControl)}`,
        );
      }
    }

    const missingAsset = await fetchHeaders(`http://127.0.0.1:${port}/assets/index-NOPE.js`);
    if (missingAsset.statusCode !== 404) {
      fail(`/assets/index-NOPE.js: expected HTTP 404, got ${missingAsset.statusCode}`);
    } else if (cacheControlLooksLongLived(missingAsset.headers["cache-control"])) {
      fail(
        `/assets/index-NOPE.js: 404 must not use immutable/long max-age Cache-Control, got ${JSON.stringify(missingAsset.headers["cache-control"])}`,
      );
    }

    const missingIcon = await fetchHeaders(`http://127.0.0.1:${port}/missing-icon.ico`);
    if (missingIcon.statusCode !== 404) {
      fail(`/missing-icon.ico: expected HTTP 404, got ${missingIcon.statusCode}`);
    } else if (cacheControlLooksLongLived(missingIcon.headers["cache-control"])) {
      fail(
        `/missing-icon.ico: 404 must not use long Cache-Control, got ${JSON.stringify(missingIcon.headers["cache-control"])}`,
      );
    }

    if (!process.exitCode) {
      console.log("check-web-nginx-cache-headers: nginx smoke ok");
    }
  } catch (error) {
    fail(`nginx smoke failed: ${error instanceof Error ? error.message : String(error)}`);
    if (stderr.trim()) {
      console.error(stderr.trim());
    }
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      child.once("exit", resolve);
      setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 1000);
    });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

await runNginxSmoke();

if (!process.exitCode) {
  console.log("check-web-nginx-cache-headers: ok");
}
