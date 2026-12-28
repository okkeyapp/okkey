import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

import { classifyAutofillInput, collectInputHints } from "./autofillFieldClassify.ts";

type DetectModule = {
  detectFormTypeForInput: (input: HTMLInputElement, options?: { urlPath?: string }) => string;
  detectFormTypeForRoot: (
    root: ParentNode,
    doc: Document,
    options?: { urlPath?: string; formEl?: Element | null },
  ) => string;
  categoriesAllowedForFormType: (formType: string, kind: string | null) => string[];
};

const LOGIN_WITH_REGISTER_LINK = `
  <form name="form_auth" method="POST">
    <label for="phoneOrEmail">Эл. Почта</label>
    <input id="phoneOrEmail" name="USER_LOGIN" type="text" autocomplete="off">
    <input id="authPass1" name="USER_PASSWORD" type="password" placeholder="Пароль">
    <button type="button">Войти</button>
    <a href="/forgot/">Восстановить пароль</a>
    <a role="button" href="/register/">Зарегистрироваться</a>
  </form>`;

const REGISTER_WITH_LOGIN_LINK = `
  <form id="signup">
    <label for="email">Email</label>
    <input id="email" name="email" type="email">
    <label for="pw">Password</label>
    <input id="pw" name="password" type="password">
    <label for="pw2">Confirm password</label>
    <input id="pw2" name="password_confirm" type="password">
    <a role="button" href="#" id="submit-link">Зарегистрироваться</a>
    <a href="/login/">Back to Login</a>
  </form>`;

async function load(markup: string, url: string): Promise<{
  document: Document;
  mod: DetectModule;
}> {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${markup}</body></html>`, { url });
  const { window } = dom;
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLFormElement: window.HTMLFormElement,
    Element: window.Element,
    Node: window.Node,
  });
  // jsdom elements have empty client rects — mirror laid-out fields for visibility checks.
  window.HTMLElement.prototype.getClientRects = function getClientRects() {
    return {
      length: 1,
      0: {
        width: 120,
        height: 32,
        top: 0,
        left: 0,
        bottom: 32,
        right: 120,
        x: 0,
        y: 0,
        toJSON() {
          return {};
        },
      },
      item(i: number) {
        return i === 0 ? this[0] : null;
      },
      *[Symbol.iterator]() {
        yield this[0];
      },
    } as unknown as DOMRectList;
  };
  // Cache-bust so instanceof checks see the jsdom realm.
  const mod = (await import(`./autofillFormDetect.ts?navlink=${Date.now()}_${Math.random()}`)) as DetectModule;
  return { document: window.document, mod };
}

/**
 * Login form whose "Register" call to action is a navigation link styled as a button
 * (<a role="button" href="/register/">) inside the same form: it must stay a login form,
 * so the login field is offered saved logins instead of personal data.
 */
describe("registration navigation link inside a login form", () => {
  it("detects login for the field and the form (Bitrix form_auth)", async () => {
    const { document, mod } = await load(LOGIN_WITH_REGISTER_LINK, "https://lk-nn.tns-e.ru/auth/");
    const form = document.querySelector("form");
    const input = document.querySelector("#phoneOrEmail");
    assert.ok(form instanceof HTMLFormElement);
    assert.ok(input instanceof HTMLInputElement);
    assert.equal(mod.detectFormTypeForInput(input), "login");
    assert.equal(mod.detectFormTypeForRoot(form, document, { formEl: form }), "login");
    // The email-labelled login field must be offered saved logins, not personal data.
    const kind = classifyAutofillInput(collectInputHints(input));
    assert.deepEqual(
      mod.categoriesAllowedForFormType(mod.detectFormTypeForInput(input), kind),
      ["login"],
    );
    const password = document.querySelector("#authPass1");
    assert.ok(password instanceof HTMLInputElement);
    assert.equal(mod.detectFormTypeForInput(password), "login");
  });

  it("keeps register for a confirm-password form with a back-to-login link", async () => {
    const { document, mod } = await load(REGISTER_WITH_LOGIN_LINK, "https://example.com/signup");
    const form = document.querySelector("form");
    const input = document.querySelector("#email");
    assert.ok(form instanceof HTMLFormElement);
    assert.ok(input instanceof HTMLInputElement);
    assert.equal(mod.detectFormTypeForInput(input), "register");
    assert.equal(mod.detectFormTypeForRoot(form, document, { formEl: form }), "register");
  });

});
