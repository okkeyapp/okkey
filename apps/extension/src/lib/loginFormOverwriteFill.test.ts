/**
 * Explicit saved-login selection overwrites prefilled username/password targets.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

import { fillLoginForm, fillLoginFormAndMaybeSubmit } from "./loginFormFields.ts";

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

const LOGIN_HTML = `<!DOCTYPE html><html><body>
  <form id="f">
    <input id="user" type="text" autocomplete="username" />
    <input id="pass" type="password" autocomplete="current-password" />
  </form>
</body></html>`;

const payload = { username: "alice", password: "chosen-secret" };

function input(doc: Document, id: string): HTMLInputElement {
  return doc.querySelector(id) as HTMLInputElement;
}

function explicitOpts(focus: HTMLInputElement) {
  return {
    onlyEmpty: true as const,
    forceFill: focus,
    credentialMatchedToFrameOrigin: true as const,
    overwriteLoginFields: true as const,
  };
}

describe("explicit selection overwrites prefilled login fields", () => {
  it("overwrites a prefilled password when focus is on the empty username", () => {
    const doc = installDom(LOGIN_HTML);
    input(doc, "#pass").value = "old-password";
    fillLoginForm(doc, payload, explicitOpts(input(doc, "#user")));
    assert.equal(input(doc, "#user").value, "alice");
    assert.equal(input(doc, "#pass").value, "chosen-secret");
  });

  it("overwrites a prefilled username when focus is on the empty password", () => {
    const doc = installDom(LOGIN_HTML);
    input(doc, "#user").value = "someone-else";
    fillLoginForm(doc, payload, explicitOpts(input(doc, "#pass")));
    assert.equal(input(doc, "#user").value, "alice");
    assert.equal(input(doc, "#pass").value, "chosen-secret");
  });

  it("overwrites both fields when both are prefilled", () => {
    const doc = installDom(LOGIN_HTML);
    input(doc, "#user").value = "someone-else";
    input(doc, "#pass").value = "old-password";
    fillLoginForm(doc, payload, explicitOpts(input(doc, "#user")));
    assert.equal(input(doc, "#user").value, "alice");
    assert.equal(input(doc, "#pass").value, "chosen-secret");
  });

  it("still fills empty fields", () => {
    const doc = installDom(LOGIN_HTML);
    fillLoginForm(doc, payload, explicitOpts(input(doc, "#user")));
    assert.equal(input(doc, "#user").value, "alice");
    assert.equal(input(doc, "#pass").value, "chosen-secret");
  });

  it("keeps onlyEmpty behaviour for sibling fields without the overwrite flag", () => {
    const doc = installDom(LOGIN_HTML);
    input(doc, "#pass").value = "typed-by-user";
    fillLoginForm(doc, payload, {
      onlyEmpty: true,
      forceFill: input(doc, "#user"),
      credentialMatchedToFrameOrigin: true,
    });
    assert.equal(input(doc, "#user").value, "alice");
    assert.equal(input(doc, "#pass").value, "typed-by-user");
  });

  it("writes through the native setter and dispatches input and change events", () => {
    const doc = installDom(LOGIN_HTML);
    const pass = input(doc, "#pass");
    const proto = Object.getPrototypeOf(pass) as HTMLInputElement;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    assert.ok(desc?.set && desc.get);
    const nativeSet = desc.set;
    const nativeGet = desc.get;
    const writes: string[] = [];
    Object.defineProperty(proto, "value", {
      configurable: true,
      get() {
        return nativeGet.call(this);
      },
      set(v: string) {
        if (this === pass) {
          writes.push(v);
        }
        nativeSet.call(this, v);
      },
    });
    const events: string[] = [];
    pass.addEventListener("input", () => events.push(`input:${pass.value}`));
    pass.addEventListener("change", () => events.push(`change:${pass.value}`));
    try {
      nativeSet.call(pass, "old-password");
      fillLoginForm(doc, payload, explicitOpts(input(doc, "#user")));
    } finally {
      Object.defineProperty(proto, "value", desc);
    }
    assert.equal(pass.value, "chosen-secret");
    assert.ok(writes.includes("chosen-secret"));
    assert.ok(events.includes("input:chosen-secret"));
    assert.ok(events.includes("change:chosen-secret"));
  });

  it("never writes the password into an OTP field", () => {
    const doc = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="user" type="text" autocomplete="username" />
        <input id="pass" type="password" autocomplete="current-password" />
        <input id="otp" type="text" autocomplete="one-time-code" value="123" />
      </form>
    </body></html>`);
    input(doc, "#pass").value = "old-password";
    fillLoginForm(doc, payload, explicitOpts(input(doc, "#user")));
    assert.equal(input(doc, "#pass").value, "chosen-secret");
    assert.equal(input(doc, "#otp").value, "123");
  });

  it("does not overwrite confirm / new-password fields on a change-password form", () => {
    const doc = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="current" type="password" autocomplete="current-password" />
        <input id="neo" type="password" autocomplete="new-password" />
        <input id="confirm" type="password" name="confirm_password" autocomplete="new-password" />
      </form>
    </body></html>`);
    input(doc, "#current").value = "old-password";
    input(doc, "#neo").value = "my-new-one";
    input(doc, "#confirm").value = "my-new-one";
    fillLoginForm(doc, { username: "", password: "chosen-secret" }, explicitOpts(input(doc, "#current")));
    assert.equal(input(doc, "#current").value, "chosen-secret");
    assert.equal(input(doc, "#neo").value, "my-new-one");
    assert.equal(input(doc, "#confirm").value, "my-new-one");
  });

  it("does not overwrite new-password and confirm on a registration form", () => {
    const doc = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="user" type="text" autocomplete="username" />
        <input id="neo" type="password" autocomplete="new-password" value="typed-1" />
        <input id="confirm" type="password" name="password_confirmation" autocomplete="new-password" value="typed-1" />
      </form>
    </body></html>`);
    fillLoginForm(doc, payload, explicitOpts(input(doc, "#user")));
    assert.equal(input(doc, "#neo").value, "typed-1");
    assert.equal(input(doc, "#confirm").value, "typed-1");
  });

  it("submits the chosen username and password after overwriting", () => {
    const doc = installDom(LOGIN_HTML);
    input(doc, "#user").value = "someone-else";
    input(doc, "#pass").value = "old-password";
    const form = doc.querySelector("#f") as HTMLFormElement;
    form.requestSubmit = () => {
      form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    };
    let submitted: { user: string; pass: string } | null = null;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      submitted = { user: input(doc, "#user").value, pass: input(doc, "#pass").value };
    });
    const outcome = fillLoginFormAndMaybeSubmit(doc, payload, explicitOpts(input(doc, "#user")));
    assert.equal(input(doc, "#user").value, "alice");
    assert.equal(input(doc, "#pass").value, "chosen-secret");
    if (outcome.submitted) {
      assert.deepEqual(submitted, { user: "alice", pass: "chosen-secret" });
    }
  });
});
