import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

import {
  capturedUsernameMatches,
  diffLoginUpdate,
  resolveLoginTextForUpdate,
} from "./autofillLoginUpdate.ts";

type Libs = {
  document: Document;
  roles: (root: ParentNode) => Array<{ current: boolean; generator: boolean }>;
  detect: typeof import("./autofillFormDetect.ts");
  fields: typeof import("./loginFormFields.ts");
  classify: typeof import("./autofillFieldClassify.ts");
};

async function load(html: string): Promise<Libs> {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${html}</body></html>`, {
    url: "https://example.com/account/security",
  });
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
  // jsdom has no layout: mirror a laid-out element for visibility checks.
  window.HTMLElement.prototype.getClientRects = function getClientRects() {
    const rect = { width: 120, height: 32, top: 0, left: 0, bottom: 32, right: 120, x: 0, y: 0 };
    return {
      length: 1,
      0: rect,
      item: (i: number) => (i === 0 ? rect : null),
      *[Symbol.iterator]() {
        yield rect;
      },
    } as unknown as DOMRectList;
  };
  const detect = await import("./autofillFormDetect.ts");
  const fields = await import("./loginFormFields.ts");
  const classify = await import("./autofillFieldClassify.ts");
  const document = window.document;
  const roles = (root: ParentNode) => {
    const inputs = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="password"]')).filter(
      (el) => el.style.display !== "none",
    );
    const hints = inputs.map((el) => classify.collectInputHints(el));
    return inputs.map((el, i) => {
      const hint = hints[i]!;
      return {
        current: detect.isCurrentPasswordField(hint, hints),
        generator: detect.shouldOpenPasswordGenerator(
          detect.detectFormTypeForInput(el),
          classify.classifyAutofillInput(hint),
          el,
        ),
      };
    });
  };
  return { document, roles, detect, fields, classify };
}

function typeInto(doc: Document, selector: string, value: string): HTMLInputElement {
  const el = doc.querySelector<HTMLInputElement>(selector);
  assert.ok(el, selector);
  el.value = value;
  return el;
}

const MODAL = `
  <div role="dialog" id="modal">
    <div class="row"><div>Текущий пароль</div>
      <div><input type="password" data-testid="current-password-input" /></div></div>
    <div class="row"><div>Новый пароль</div>
      <div><input type="password" data-testid="new-password-input" /></div></div>
    <div class="row"><div>Новый пароль ещё раз</div>
      <div><input type="password" data-testid="new-password-again-input" /></div></div>
    <button>Сохранить</button>
  </div>`;

function expectChangeRoles(result: Array<{ current: boolean; generator: boolean }>): void {
  assert.equal(result.length, 3);
  assert.deepEqual(
    result.map((r) => r.current),
    [true, false, false],
  );
  assert.deepEqual(
    result.map((r) => r.generator),
    [false, true, true],
  );
}

describe("change-password field roles", () => {
  it("A: formless modal with sibling captions and data-testid", async () => {
    const { document, roles } = await load(MODAL);
    expectChangeRoles(roles(document));
  });

  it("A: data-testid alone resolves roles when captions are missing", async () => {
    const { document, roles } = await load(
      MODAL.replace(/<div>(Текущий пароль|Новый пароль ещё раз|Новый пароль)<\/div>/g, "<div></div>"),
    );
    expectChangeRoles(roles(document));
  });

  it("B: form + label, current field with autocomplete=new-password stays current", async () => {
    const { document, roles } = await load(`
      <form>
        <label for="p1">текущий пароль</label>
        <input id="p1" type="password" autocomplete="new-password" />
        <input type="password" autocomplete="new-password" />
        <input type="password" autocomplete="new-password" />
        <button type="submit">Сохранить</button>
      </form>`);
    expectChangeRoles(roles(document));
  });

  it("B: explicit current/old cues beat autocomplete=new-password", async () => {
    for (const name of [
      "passwordOld",
      "PASSWORD_OLD",
      "CurrentPassword",
      "oldPass",
      "current_password",
      "old-password",
    ]) {
      const { document, roles } = await load(`
        <form>
          <input type="password" name="${name}" autocomplete="new-password" />
          <input type="password" name="a1" autocomplete="new-password" />
          <input type="password" name="a2" autocomplete="new-password" />
          <button type="submit">Save</button>
        </form>`);
      expectChangeRoles(roles(document));
    }
  });

  it("C: formless, adjacent labels without for", async () => {
    const { document, roles } = await load(`
      <div id="box">
        <label>Старый пароль</label><input type="password" autocomplete="new-password" />
        <label>Новый пароль</label><input type="password" />
        <label>Повторите новый пароль</label><input type="password" />
        <button>Сохранить</button>
      </div>`);
    expectChangeRoles(roles(document));
  });

  it("D: Angular + Ant Design form item with nested labels and hidden decoys", async () => {
    const { document, roles } = await load(`
      <form>
        <input type="text" style="display:none" />
        <input type="password" style="display:none" />
        <nz-form-item>
          <div class="sui-table-label-row"><div><label>Текущий пароль</label></div></div>
          <nz-form-control><div><input type="password" formcontrolname="oldPass" /></div></nz-form-control>
        </nz-form-item>
        <nz-form-item>
          <div class="sui-table-label-row"><div><label>Новый пароль</label></div></div>
          <nz-form-control><div><input type="password" formcontrolname="newPass" /></div></nz-form-control>
        </nz-form-item>
        <button type="submit">Сохранить</button>
      </form>`);
    const result = roles(document);
    assert.equal(result.length, 2);
    assert.equal(result[0]!.current, true);
    assert.equal(result[0]!.generator, false);
    assert.equal(result[1]!.current, false);
    assert.equal(result[1]!.generator, true);
  });

  it("D: formcontrolname is read into hints", async () => {
    const { document, classify } = await load(
      `<form><input type="password" formcontrolname="oldPass" /></form>`,
    );
    const el = document.querySelector("input");
    assert.ok(el);
    assert.match(classify.collectInputHints(el).attributeText ?? "", /old\s?pass/i);
  });

  it("E: Bootstrap form-group row with labels in the neighbouring column", async () => {
    const { document, roles } = await load(`
      <div class="form-group row"><label class="col-md-3">Current Password</label>
        <div class="col-lg-9"><input type="password" /></div></div>
      <div class="form-group row"><label class="col-md-3">Your new Password</label>
        <div class="col-lg-9"><input type="password" /></div></div>
      <div class="form-group row"><label class="col-md-3">Confirm your new Password</label>
        <div class="col-lg-9"><input type="password" /></div></div>
      <div><button>Save</button></div>`);
    expectChangeRoles(roles(document));
  });
});

describe("original autocomplete is never replaced by the Okkey-written token", () => {
  it("F: absent original is preserved as an empty marker", async () => {
    const { document, classify } = await load(`<input type="password" name="pw" />`);
    const el = document.querySelector("input");
    assert.ok(el);
    el.setAttribute("data-okkey-autocomplete", "");
    el.setAttribute("autocomplete", "new-password");
    assert.equal(classify.collectInputHints(el).autocomplete, undefined);
  });

  it("F: a present original wins over the rewritten token", async () => {
    const { document, classify } = await load(`<input type="password" name="pw" />`);
    const el = document.querySelector("input");
    assert.ok(el);
    el.setAttribute("data-okkey-autocomplete", "current-password");
    el.setAttribute("autocomplete", "new-password");
    assert.equal(classify.collectInputHints(el).autocomplete, "current-password");
  });

  it("F: Okkey-written new-password does not change roles of a change-password form", async () => {
    const html = (extra: string) => `
      <form>
        <label for="a">Текущий пароль</label><input id="a" type="password" ${extra} />
        <label for="b">Новый пароль</label><input id="b" type="password" ${extra} />
        <label for="c">Повторите пароль</label><input id="c" type="password" ${extra} />
      </form>`;
    const { document, roles } = await load(html(""));
    const before = roles(document);
    for (const el of Array.from(document.querySelectorAll("input"))) {
      el.setAttribute("data-okkey-autocomplete", "");
      el.setAttribute("autocomplete", "new-password");
    }
    expectChangeRoles(roles(document));
    assert.deepEqual(roles(document), before);
  });

  it("F: Okkey-written token is not a form-type signal for a lone password", async () => {
    const { document, detect } = await load(`<form><input type="password" name="pw" /></form>`);
    const el = document.querySelector("input");
    assert.ok(el);
    const before = detect.detectFormTypeForInput(el);
    el.setAttribute("data-okkey-autocomplete", "");
    el.setAttribute("autocomplete", "new-password");
    assert.equal(detect.detectFormTypeForInput(el), before);
  });

  it("F: current-password cues are recognised before suppression", async () => {
    const cases: Array<[string, string]> = [
      ["name=CurrentPassword", ""],
      ["name=passwordOld", ""],
      ["name=PASSWORD_OLD", ""],
      ['id=cur', '<label for="cur">Текущий пароль</label>'],
      ['id=cur', '<label for="cur">Старый пароль</label>'],
      ["", "<label>Старый пароль</label>"],
      ["", "<label>Текущий пароль</label>"],
    ];
    for (const [attrs, label] of cases) {
      const attrText = attrs.replace(/(\w+)=(\S+)/, '$1="$2"');
      const { document, detect, classify } = await load(`
        <form>${label}<input type="password" ${attrText} />
        <input type="password" name="n1" /><input type="password" name="n2" /></form>`);
      const inputs = Array.from(document.querySelectorAll("input"));
      const hints = inputs.map((el) => classify.collectInputHints(el));
      assert.equal(detect.isCurrentPasswordField(hints[0]!, hints), true, `${attrs} ${label}`);
      assert.equal(detect.isNewPasswordField(hints[1]!, hints), true);
    }
  });
});

describe("password capture on change-password forms", () => {
  const form = (currentAc: string) => `
    <form>
      <label for="a">Текущий пароль</label><input id="a" type="password" ${currentAc} />
      <label for="b">Новый пароль</label><input id="b" type="password" autocomplete="new-password" />
      <label for="c">Повторите пароль</label><input id="c" type="password" autocomplete="new-password" />
    </form>`;

  async function capture(currentAc: string, okkeyRewritten: boolean) {
    const { document, fields } = await load(form(currentAc));
    if (okkeyRewritten) {
      const el = document.querySelector("#a");
      el?.setAttribute("data-okkey-autocomplete", "");
      el?.setAttribute("autocomplete", "new-password");
    }
    typeInto(document, "#a", "old-secret");
    typeInto(document, "#b", "brand-new-1");
    typeInto(document, "#c", "brand-new-1");
    return fields.captureLoginCredentials(document);
  }

  it("G: returns the new password when the site sets new-password on the current field", async () => {
    assert.equal((await capture('autocomplete="new-password"', false))?.password, "brand-new-1");
  });

  it("G: returns the new password when Okkey rewrote the current field", async () => {
    assert.equal((await capture("", true))?.password, "brand-new-1");
  });

  it("G: never reports the current password when only it is filled", async () => {
    const { document, fields } = await load(form('autocomplete="new-password"'));
    typeInto(document, "#a", "old-secret");
    assert.equal(fields.captureLoginCredentials(document), null);
  });

  it("G: register prefers new over confirm, single password is kept", async () => {
    const { document, fields } = await load(`
      <form><input id="u" type="text" autocomplete="username" />
        <input id="a" type="password" autocomplete="new-password" />
        <input id="b" type="password" autocomplete="new-password" placeholder="Confirm password" />
      </form>`);
    typeInto(document, "#u", "bob");
    typeInto(document, "#a", "first-pass");
    typeInto(document, "#b", "second-pass");
    assert.deepEqual(fields.captureLoginCredentials(document), {
      username: "bob",
      password: "first-pass",
    });
    const login = await load(`<form><input type="text" name="user" /><input id="p" type="password" /></form>`);
    typeInto(login.document, "#p", "only-one");
    assert.equal(login.fields.captureLoginCredentials(login.document)?.password, "only-one");
  });
});

describe("formless change-password modal save click", () => {
  it("A: click on Save captures the new password and survives modal removal", async () => {
    const { document, detect, fields } = await load(MODAL);
    typeInto(document, '[data-testid="current-password-input"]', "old-secret");
    typeInto(document, '[data-testid="new-password-input"]', "brand-new-1");
    typeInto(document, '[data-testid="new-password-again-input"]', "brand-new-1");
    const button = document.querySelector("button");
    assert.ok(button);
    assert.equal(detect.isAuthCredentialSubmitControl(button), true);
    const scope = detect.resolveCredentialCaptureScope(button, null);
    assert.equal(scope, document.querySelector("#modal"));
    const snapshot = fields.captureCredentialsForScope(scope, { urlPath: "/account/security" });
    document.querySelector("#modal")?.remove();
    assert.ok(snapshot);
    assert.equal(snapshot.password, "brand-new-1");
    assert.equal(snapshot.username, "");
    assert.equal(detect.isSaveOfferFormType(snapshot.formType), true);
  });

  it("A: a type=button Save outside a password dialog is not an auth control", async () => {
    const { document, detect } = await load(
      `<div><input type="password" /><button type="button">Save</button></div>`,
    );
    const button = document.querySelector("button");
    assert.ok(button);
    assert.equal(detect.isAuthCredentialSubmitControl(button), false);
  });

  it("A: formless scope resolves to the dialog for password inputs", async () => {
    const { document, detect } = await load(MODAL);
    const input = document.querySelector<HTMLInputElement>("input");
    assert.ok(input);
    assert.equal(detect.resolveFormlessPasswordScope(input), document.querySelector("#modal"));
  });
});

describe("login update with an empty captured username", () => {
  it("H: empty username is not a login change", () => {
    const saved = { username: "alice", password: "old" };
    assert.deepEqual(
      diffLoginUpdate({ saved, username: "", password: "new", urlChanged: false }),
      ["password"],
    );
    assert.deepEqual(
      diffLoginUpdate({ saved, username: "  ", password: "new", urlChanged: true }),
      ["password", "url"],
    );
    assert.deepEqual(
      diffLoginUpdate({ saved, username: "bob", password: "new", urlChanged: false }),
      ["login", "password"],
    );
  });

  it("H: empty username matches the saved login as an update target", () => {
    assert.equal(capturedUsernameMatches("alice", ""), true);
    assert.equal(capturedUsernameMatches("alice", "ALICE"), true);
    assert.equal(capturedUsernameMatches("alice", "alice"), true);
    assert.equal(capturedUsernameMatches("alice", "bob"), false);
  });

  it("H: update never erases an existing login with an empty string", () => {
    assert.equal(resolveLoginTextForUpdate("alice", ""), "alice");
    assert.equal(resolveLoginTextForUpdate("alice", "  "), "alice");
    assert.equal(resolveLoginTextForUpdate("alice", "bob"), "bob");
    assert.equal(resolveLoginTextForUpdate("", ""), "");
  });
});
