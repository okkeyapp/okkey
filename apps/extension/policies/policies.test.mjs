import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MANAGED_SCHEMA_PATH = path.join(HERE, "..", "public", "managed_schema.json");

const MANAGED_SCHEMA_KEYS = ["ServerUrl", "DenyExternalServerUrls"];

/**
 * @param {unknown} value
 * @param {string[]} pathParts
 * @returns {Record<string, unknown>[]}
 */
function collectManagedExtensionPolicyObjects(value, pathParts = []) {
  /** @type {Record<string, unknown>[]} */
  const found = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return found;
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  const keys = Object.keys(record);
  if (MANAGED_SCHEMA_KEYS.every((key) => key in record)) {
    found.push(record);
  }
  for (const [key, child] of Object.entries(record)) {
    found.push(...collectManagedExtensionPolicyObjects(child, [...pathParts, key]));
  }
  return found;
}

test("managed_schema.json declares ServerUrl and DenyExternalServerUrls", () => {
  const schema = JSON.parse(fs.readFileSync(MANAGED_SCHEMA_PATH, "utf8"));
  assert.equal(schema.type, "object");
  for (const key of MANAGED_SCHEMA_KEYS) {
    assert.ok(schema.properties?.[key], `managed_schema missing ${key}`);
  }
  assert.equal(schema.properties.ServerUrl.type, "string");
  assert.equal(schema.properties.DenyExternalServerUrls.type, "boolean");
});

test("every JSON policy template is valid JSON and uses managed_schema keys", () => {
  const jsonFiles = fs
    .readdirSync(HERE)
    .filter((name) => name.endsWith(".json"))
    .sort();
  assert.deepEqual(jsonFiles, [
    "chrome-linux.managed.json",
    "firefox.policies.json",
    "yandex-linux.managed.json",
  ]);

  for (const name of jsonFiles) {
    const fullPath = path.join(HERE, name);
    const raw = fs.readFileSync(fullPath, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      assert.fail(`${name} is not valid JSON: ${message}`);
    }
    const policyObjects = collectManagedExtensionPolicyObjects(parsed);
    assert.ok(
      policyObjects.length >= 1,
      `${name} must include at least one object with ${MANAGED_SCHEMA_KEYS.join(", ")}`,
    );
    for (const policy of policyObjects) {
      assert.equal(typeof policy.ServerUrl, "string");
      assert.equal(typeof policy.DenyExternalServerUrls, "boolean");
      assert.match(String(policy.ServerUrl), /^https:\/\//u);
    }
  }
});

test("Windows GPO draft mentions managed_schema keys", () => {
  const regPath = path.join(HERE, "windows-chrome-gpo.draft.reg");
  const text = fs.readFileSync(regPath, "utf8");
  assert.match(text, /DRAFT/u);
  assert.match(text, /"ServerUrl"=/u);
  assert.match(text, /"DenyExternalServerUrls"=/u);
  assert.match(text, /3rdparty\\extensions\\/u);

  const admxPath = path.join(HERE, "windows-chrome-gpo.draft.admx.snippet.xml");
  const admx = fs.readFileSync(admxPath, "utf8");
  assert.match(admx, /DRAFT/u);
  assert.match(admx, /ServerUrl/u);
  assert.match(admx, /DenyExternalServerUrls/u);
  assert.match(admx, /ExtensionInstallForcelist/u);
});

test("Firefox template force-installs self-host id via install_url", () => {
  const firefox = JSON.parse(fs.readFileSync(path.join(HERE, "firefox.policies.json"), "utf8"));
  const settings = firefox.policies.ExtensionSettings["extension-selfhost@okkey.io"];
  assert.equal(settings.installation_mode, "force_installed");
  assert.match(settings.install_url, /^https:\/\/.+\.xpi$/u);
  const thirdParty =
    firefox.policies["3rdparty"].Extensions["extension-selfhost@okkey.io"];
  assert.equal(thirdParty.ServerUrl, "https://vault.example.com");
  assert.equal(thirdParty.DenyExternalServerUrls, true);
});
