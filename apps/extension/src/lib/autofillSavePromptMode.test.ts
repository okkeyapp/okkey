import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildSaveConfirmRequest,
  buildSaveFormQuery,
  createSavePromptModeState,
  defaultSavePromptMode,
  hasSavePromptModeSwitch,
  isDuplicateSaveBlocked,
  switchSavePromptMode,
} from "./autofillSavePromptMode.ts";

const existing = { itemId: "item-1", title: "Webmail", username: "first@example.com" };

const confirmInput = {
  pageUrl: "https://webmail.example.com/login",
  websiteUrl: "https://webmail.example.com/",
  title: "webmail.example.com",
  username: "second@example.com",
  password: "p4ss",
  vaultId: "vault-2",
};

describe("defaultSavePromptMode", () => {
  it("selects update when only the password changed", () => {
    assert.equal(defaultSavePromptMode({ changedFields: ["password"], username: "a" }), "update");
    // Password plus website URL changed: not "only the password", so stay safe.
    assert.equal(
      defaultSavePromptMode({ changedFields: ["password", "url"], username: "a" }),
      "create",
    );
  });

  it("selects create when the login changed", () => {
    assert.equal(defaultSavePromptMode({ changedFields: ["login"], username: "a" }), "create");
  });

  it("selects create when login and password changed", () => {
    assert.equal(
      defaultSavePromptMode({ changedFields: ["login", "password"], username: "a" }),
      "create",
    );
  });

  it("selects create for an empty login or a url-only change", () => {
    assert.equal(defaultSavePromptMode({ changedFields: ["password"], username: "  " }), "create");
    assert.equal(defaultSavePromptMode({ changedFields: ["url"], username: "a" }), "create");
    assert.equal(defaultSavePromptMode({ changedFields: [], username: "a" }), "create");
  });
});

describe("createSavePromptModeState", () => {
  it("follows the default rules when an existing record matched", () => {
    const state = createSavePromptModeState({
      existing,
      changedFields: ["password"],
      username: "first@example.com",
    });
    assert.equal(state.mode, "update");
    assert.equal(hasSavePromptModeSwitch(state), true);
    const other = createSavePromptModeState({
      existing,
      changedFields: ["login", "password"],
      username: "second@example.com",
    });
    assert.equal(other.mode, "create");
  });

  it("plain create offer has no switch and stays in create mode", () => {
    const state = createSavePromptModeState({ existing: null, username: "a" });
    assert.equal(state.mode, "create");
    assert.equal(hasSavePromptModeSwitch(state), false);
    const forced = switchSavePromptMode(state, "update");
    assert.equal(forced.state.mode, "create");
  });
});

describe("switchSavePromptMode", () => {
  it("keeps per-mode data when switching back and forth", () => {
    let state = createSavePromptModeState({
      existing,
      changedFields: ["login", "password"],
      username: "second@example.com",
    });
    assert.equal(state.mode, "create");

    let step = switchSavePromptMode(state, "update", { title: "My title", vaultId: "vault-2" });
    state = step.state;
    assert.equal(state.mode, "update");
    assert.deepEqual(step.restored, {});

    step = switchSavePromptMode(state, "create", { title: "Existing edit" });
    state = step.state;
    assert.equal(state.mode, "create");
    assert.deepEqual(step.restored, { title: "My title", vaultId: "vault-2" });

    step = switchSavePromptMode(state, "update", { title: "My title", vaultId: "vault-2" });
    assert.deepEqual(step.restored, { title: "Existing edit" });
  });

  it("does not mutate captured credentials", () => {
    const state = createSavePromptModeState({
      existing,
      changedFields: ["login"],
      username: "second@example.com",
    });
    const a = buildSaveConfirmRequest(state, confirmInput);
    const toggled = switchSavePromptMode(
      switchSavePromptMode(state, "update").state,
      "create",
    ).state;
    const b = buildSaveConfirmRequest(toggled, confirmInput);
    assert.equal(a.username, b.username);
    assert.equal(a.password, b.password);
    assert.equal(a.websiteUrl, b.websiteUrl);
  });
});

describe("buildSaveConfirmRequest", () => {
  it("create mode omits the existing itemId and sets forceCreate", () => {
    const state = createSavePromptModeState({
      existing,
      changedFields: ["login", "password"],
      username: confirmInput.username,
    });
    const request = buildSaveConfirmRequest(state, confirmInput);
    assert.equal(request.itemId, undefined);
    assert.equal(request.forceCreate, true);
    assert.equal(request.vaultId, "vault-2");
    assert.equal(request.username, "second@example.com");
  });

  it("update mode targets the existing itemId", () => {
    const state = createSavePromptModeState({
      existing,
      changedFields: ["password"],
      username: "first@example.com",
    });
    const request = buildSaveConfirmRequest(state, confirmInput);
    assert.equal(request.itemId, "item-1");
    assert.equal(request.forceCreate, undefined);
    assert.equal(request.vaultId, undefined);
    assert.equal(request.title, "Webmail");
  });

  it("plain create offer behaves as before (no itemId, no forceCreate)", () => {
    const state = createSavePromptModeState({ existing: null, username: "a" });
    const request = buildSaveConfirmRequest(state, confirmInput);
    assert.equal(request.itemId, undefined);
    assert.equal("forceCreate" in request, false);
    assert.equal(request.vaultId, "vault-2");
  });
});

describe("buildSaveFormQuery", () => {
  const formInput = {
    title: "T",
    username: "second@example.com",
    password: "p4ss",
    websiteUrl: "https://webmail.example.com/",
    vaultId: "vault-2",
  };

  it("uses create with the vault in create mode", () => {
    const state = createSavePromptModeState({
      existing,
      changedFields: ["login"],
      username: formInput.username,
    });
    const query = buildSaveFormQuery(state, formInput);
    assert.equal(query.kind, "create");
    assert.equal(query.itemId, undefined);
    assert.equal(query.vaultId, "vault-2");
  });

  it("uses update with the existing itemId in update mode", () => {
    const state = createSavePromptModeState({
      existing,
      changedFields: ["password"],
      username: "first@example.com",
    });
    const query = buildSaveFormQuery(state, formInput);
    assert.equal(query.kind, "update");
    assert.equal(query.itemId, "item-1");
    assert.equal(query.vaultId, undefined);
  });

  it("follows a mode switch", () => {
    const state = createSavePromptModeState({
      existing,
      changedFields: ["login"],
      username: formInput.username,
    });
    const switched = switchSavePromptMode(state, "update").state;
    assert.equal(buildSaveFormQuery(switched, formInput).kind, "update");
  });
});

describe("isDuplicateSaveBlocked", () => {
  it("keeps the duplicate guard for callers that do not opt in", () => {
    assert.equal(isDuplicateSaveBlocked({ existingCount: 1 }), true);
    assert.equal(isDuplicateSaveBlocked({ existingCount: 0 }), false);
  });

  it("allows an explicit create next to an existing login", () => {
    assert.equal(isDuplicateSaveBlocked({ forceCreate: true, existingCount: 2 }), false);
  });

  it("never blocks an update by itemId", () => {
    assert.equal(isDuplicateSaveBlocked({ itemId: "item-1", existingCount: 1 }), false);
  });
});
