/**
 * Security invariants for login autofill fills (TSK-121).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

import {
  assertFrameFillAllowed,
  isForeignOriginFrame,
} from "./autofillDomLayers.ts";
import {
  pendingFillOriginFromPageUrl,
  pendingFillSameOrigin,
} from "./autofillPendingFill.ts";
import { fillLoginForm } from "./loginFormFields.ts";

function installDom(html: string): Document {
  const dom = new JSDOM(html);
  const { window } = dom;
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
    InputEvent: window.InputEvent,
    Event: window.Event,
  });
  for (const el of Array.from(window.document.querySelectorAll("input"))) {
    Object.defineProperty(el, "getClientRects", {
      configurable: true,
      value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
    });
  }
  return window.document;
}

describe("autofill fill security invariants", () => {
  it("never fills invisible / honeypot password fields", () => {
    const doc = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="user" type="text" autocomplete="username" />
        <input id="trap" type="password" autocomplete="current-password" style="position:absolute;left:-10000px" />
        <input id="pass" type="password" autocomplete="current-password" />
      </form>
    </body></html>`);
    const trap = doc.querySelector("#trap") as HTMLInputElement;
    Object.defineProperty(trap, "getClientRects", {
      configurable: true,
      value: () => [],
    });
    fillLoginForm(doc, { username: "a", password: "p" }, { forceFill: doc.querySelector("#user") as HTMLInputElement });
    assert.equal((doc.querySelector("#user") as HTMLInputElement).value, "a");
    assert.equal((doc.querySelector("#pass") as HTMLInputElement).value, "p");
    assert.equal(trap.value, "");
  });

  it("never fills new-password + confirm on change-password without currentPasswordOnly", () => {
    const doc = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="current" type="password" autocomplete="current-password" />
        <input id="neo" type="password" autocomplete="new-password" />
        <input id="confirm" type="password" autocomplete="new-password" />
      </form>
    </body></html>`);
    fillLoginForm(doc, { username: "", password: "vault" });
    assert.equal((doc.querySelector("#current") as HTMLInputElement).value, "vault");
    assert.equal((doc.querySelector("#neo") as HTMLInputElement).value, "");
    assert.equal((doc.querySelector("#confirm") as HTMLInputElement).value, "");
  });

  it("cross-origin frame gate requires credentialMatchedToFrameOrigin", () => {
    const foreign = {
      top: { location: { origin: "https://top.example" } },
      location: { origin: "https://bank.example" },
    } as unknown as Window;
    assert.equal(isForeignOriginFrame(foreign), true);
    assert.equal(assertFrameFillAllowed(foreign), false);
    assert.equal(assertFrameFillAllowed(foreign, { credentialMatchedToFrameOrigin: true }), true);
  });

  it("multi-step pending fill origin helpers never match across origins", () => {
    assert.equal(pendingFillOriginFromPageUrl("https://a.example/login"), "https://a.example");
    assert.equal(
      pendingFillSameOrigin("https://a.example", "https://a.example/password"),
      true,
    );
    assert.equal(
      pendingFillSameOrigin("https://a.example", "https://b.example/password"),
      false,
    );
  });

  it("OTP fill must not write vault password into one-time-code fields", () => {
    const doc = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="code" type="text" autocomplete="one-time-code" inputmode="numeric" maxlength="6" />
      </form>
    </body></html>`);
    fillLoginForm(doc, { username: "u", password: "vault-password", totp: "123456" });
    assert.equal((doc.querySelector("#code") as HTMLInputElement).value, "123456");
  });

  it("username-only step is not ready to auto-submit", async () => {
    const doc = installDom(`<!DOCTYPE html><html><body>
      <h1>Sign in</h1>
      <form id="step1">
        <input id="user" type="text" autocomplete="username" />
        <button type="button">Next</button>
      </form>
    </body></html>`);
    const { loginFormReadyToSubmit } = await import("./loginFormFields.ts");
    (doc.querySelector("#user") as HTMLInputElement).value = "alice";
    assert.equal(loginFormReadyToSubmit(doc), false);
  });
});
