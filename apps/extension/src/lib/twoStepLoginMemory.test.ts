import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

import { captureLoginCredentials, captureUsernameOnlyStep } from "./loginFormFields.ts";
import {
  TWO_STEP_LOGIN_TTL_MS,
  clearTwoStepLogin,
  recallTwoStepLogin,
  rememberTwoStepLogin,
  withRememberedLogin,
} from "./twoStepLoginMemory.ts";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    dump: () => [...map.values()].join("|"),
  };
}

/**
 * Field detection only accepts visibly fillable inputs, which needs layout. jsdom has no
 * layout engine (getClientRects() is always empty) and its constructors are not the globals
 * the detector's `instanceof` checks use, so install them and give every element a box.
 */
function domWithLayout(html: string): Document {
  const { window } = new JSDOM(html, { pretendToBeVisual: true });
  const box = { width: 200, height: 30, top: 10, left: 10, bottom: 40, right: 210 };
  Object.defineProperty(window.Element.prototype, "getClientRects", {
    configurable: true,
    value: () => [box],
  });
  Object.defineProperty(window.Element.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => box,
  });
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLFormElement: window.HTMLFormElement,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    Document: window.Document,
  });
  return window.document;
}

describe("two-step login memory", () => {
  const origin = "https://accounts.google.com";

  it("remembers the login from step 1 and uses it on the password step", () => {
    const storage = memoryStorage();
    const step1 = domWithLayout(
      `<form><input type="email" name="identifier" value="me@gmail.com"></form>`,
    );
    const typed = captureUsernameOnlyStep(step1);
    assert.equal(typed, "me@gmail.com");
    rememberTwoStepLogin(storage, { origin, username: typed ?? "" });

    const step2 = domWithLayout(`<form><input type="password" name="Passwd" value="pw"></form>`);
    const raw = captureLoginCredentials(step2);
    assert.deepEqual(raw, { username: "", password: "pw" });
    assert.deepEqual(withRememberedLogin(raw!, recallTwoStepLogin(storage, { origin })), {
      username: "me@gmail.com",
      password: "pw",
    });
  });

  it("does not report a username-only step when a password is present", () => {
    const doc = domWithLayout(
      `<form><input type="email" value="a@b.c"><input type="password" value="pw"></form>`,
    );
    assert.equal(captureUsernameOnlyStep(doc), null);
  });

  it("never stores the password", () => {
    const storage = memoryStorage();
    rememberTwoStepLogin(storage, { origin, username: "me@gmail.com" });
    assert.equal(storage.dump().includes("password"), false);
  });

  it("is scoped to the origin", () => {
    const storage = memoryStorage();
    rememberTwoStepLogin(storage, { origin, username: "me@gmail.com" });
    assert.equal(recallTwoStepLogin(storage, { origin: "https://example.com" }), "");
  });

  it("expires after the TTL", () => {
    const storage = memoryStorage();
    rememberTwoStepLogin(storage, { origin, username: "me@gmail.com", nowMs: 1000 });
    assert.equal(
      recallTwoStepLogin(storage, { origin, nowMs: 1000 + TWO_STEP_LOGIN_TTL_MS }),
      "me@gmail.com",
    );
    assert.equal(
      recallTwoStepLogin(storage, { origin, nowMs: 1001 + TWO_STEP_LOGIN_TTL_MS }),
      "",
    );
  });

  it("ignores empty logins and can be cleared", () => {
    const storage = memoryStorage();
    rememberTwoStepLogin(storage, { origin, username: "  " });
    assert.equal(recallTwoStepLogin(storage, { origin }), "");
    rememberTwoStepLogin(storage, { origin, username: "x" });
    clearTwoStepLogin(storage);
    assert.equal(recallTwoStepLogin(storage, { origin }), "");
  });

  it("keeps an explicit login over the remembered one", () => {
    assert.deepEqual(withRememberedLogin({ username: "a", password: "p" }, "b"), {
      username: "a",
      password: "p",
    });
  });
});
