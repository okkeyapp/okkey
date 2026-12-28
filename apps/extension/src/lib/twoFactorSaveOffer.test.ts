import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

type Creds = { username: string; password: string } | null;

type Harness = {
  form: HTMLFormElement;
  setValue: (selector: string, value: string) => void;
  offer: () => Creds;
  capture: () => Creds;
  isTwoFactorForm: () => boolean;
  isTwoFactorUrl: (url: string) => boolean;
};

let stampCounter = 0;

async function load(html: string, url: string): Promise<Harness> {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${html}</body></html>`, { url });
  const { window } = dom;
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLFormElement: window.HTMLFormElement,
    Element: window.Element,
    Node: window.Node,
  });
  // jsdom inputs have empty client rects — mirror a laid-out field for visibility checks.
  window.HTMLElement.prototype.getClientRects = function getClientRects() {
    return {
      length: 1,
      0: { width: 120, height: 32, top: 0, left: 0, bottom: 32, right: 120, x: 0, y: 0 },
      item(i: number) {
        return i === 0 ? this[0] : null;
      },
    } as unknown as DOMRectList;
  };
  // Cache-bust so instanceof checks see this jsdom realm.
  stampCounter += 1;
  const stamp = `${Date.now()}-${stampCounter}`;
  const mod = await import(`./loginFormFields.ts?twofa=${stamp}`);
  const form = window.document.querySelector("form");
  assert.ok(form instanceof window.HTMLFormElement);
  return {
    form,
    setValue(selector, value) {
      const el = window.document.querySelector(selector);
      assert.ok(el instanceof window.HTMLInputElement, selector);
      el.value = value;
    },
    offer: () => mod.captureLoginCredentialsForOffer(form, { fallbackRoot: window.document }),
    capture: () => mod.captureLoginCredentials(form),
    isTwoFactorForm: () => mod.isTwoFactorManagementForm(form),
    isTwoFactorUrl: (u: string) => mod.isTwoFactorManagementUrl(u),
  };
}

const GITLAB_2FA_URL = "https://gitlab.example.com/-/profile/two_factor_auth";

const PASSWORD = `<input type="password" name="current_password" autocomplete="current-password">`;

const OTP_VARIANTS: Array<[string, string]> = [
  ["pin_code", `<input type="text" name="pin_code" id="pin_code">`],
  [
    "one-time-code autocomplete",
    `<input type="text" name="code" autocomplete="one-time-code" inputmode="numeric">`,
  ],
  ["otp_attempt", `<input type="text" name="otp_attempt" id="otp_attempt">`],
  [
    "verification code label",
    `<label for="v">Enter verification code</label><input type="text" id="v" name="v">`,
  ],
  ["PIN label", `<label for="p">PIN</label><input type="text" id="p" name="p">`],
];

describe("2FA management forms never produce a save/update offer", () => {
  for (const [name, otpHtml] of OTP_VARIANTS) {
    it(`GitLab-like enable form (${name})`, async () => {
      const h = await load(`<form>${PASSWORD}${otpHtml}</form>`, GITLAB_2FA_URL);
      h.setValue("input[type=password]", "MyRealPassw0rd!");
      h.setValue("input[type=text]", "123456");
      assert.equal(h.isTwoFactorForm(), true);
      assert.equal(h.offer(), null);
      // Direct capture still must not leak the OTP as the username.
      const raw = h.capture();
      assert.equal(raw?.username ?? "", "");
    });
  }

  it("blocks the offer on a 2FA path even when the OTP field is not recognisable", async () => {
    const h = await load(
      `<form>${PASSWORD}<input type="text" name="x1"></form>`,
      "https://example.com/settings/2fa/disable",
    );
    h.setValue("input[type=password]", "MyRealPassw0rd!");
    h.setValue("input[name=x1]", "654321");
    assert.equal(h.offer(), null);
  });

  it("blocks 2FA disable / confirmation forms with current password + OTP", async () => {
    for (const url of [
      "https://gitlab.example.com/-/profile/two_factor_auth/destroy",
      "https://app.example.com/account/security/two-factor/disable",
      "https://app.example.com/account/security",
    ]) {
      const h = await load(
        `<form>${PASSWORD}<input type="text" name="otp_attempt" autocomplete="one-time-code"></form>`,
        url,
      );
      h.setValue("input[type=password]", "MyRealPassw0rd!");
      h.setValue("input[name=otp_attempt]", "123456");
      assert.equal(h.offer(), null, url);
    }
  });

  it("recognises 2FA management URLs", async () => {
    const h = await load(`<form>${PASSWORD}</form>`, "https://example.com/");
    for (const url of [
      GITLAB_2FA_URL,
      "https://example.com/two-factor",
      "https://example.com/settings/2fa",
      "https://example.com/mfa/setup",
      "https://example.com/account/totp",
    ]) {
      assert.equal(h.isTwoFactorUrl(url), true, url);
    }
    for (const url of ["https://example.com/login", "https://example.com/users/sign_in", "https://example.com/"]) {
      assert.equal(h.isTwoFactorUrl(url), false, url);
    }
  });
});

describe("OTP fields are never used as the username", () => {
  it("rejects an OTP field misclassified as username on a non-2FA page", async () => {
    const h = await load(
      `<form>
        <input type="text" name="pin_code" autocomplete="username">
        <input type="password" name="password" autocomplete="current-password">
      </form>`,
      "https://example.com/account/confirm",
    );
    h.setValue("input[name=pin_code]", "123456");
    h.setValue("input[type=password]", "MyRealPassw0rd!");
    const raw = h.capture();
    assert.equal(raw?.username, "");
    assert.equal(raw?.password, "MyRealPassw0rd!");
    assert.equal(h.offer(), null);
  });

  it("rejects a 6-8 digit code from a PIN / token field used as username", async () => {
    const h = await load(
      `<form>
        <input type="text" name="pin_number" autocomplete="username">
        <input type="password" name="password">
      </form>`,
      "https://example.com/account/confirm",
    );
    h.setValue("input[name=pin_number]", "12345678");
    h.setValue("input[type=password]", "MyRealPassw0rd!");
    assert.equal(h.capture()?.username, "");
  });
});

describe("regular forms keep offering save/update", () => {
  it("normal sign-in: username + password", async () => {
    const h = await load(
      `<form>
        <input type="text" name="username" autocomplete="username">
        <input type="password" name="password" autocomplete="current-password">
      </form>`,
      "https://gitlab.example.com/users/sign_in",
    );
    h.setValue("input[name=username]", "sasha@example.com");
    h.setValue("input[type=password]", "MyRealPassw0rd!");
    assert.equal(h.isTwoFactorForm(), false);
    assert.deepEqual(h.offer(), { username: "sasha@example.com", password: "MyRealPassw0rd!" });
  });

  it("sign-in with an inline OTP field still offers the real username", async () => {
    const h = await load(
      `<form>
        <input type="email" name="email" autocomplete="username">
        <input type="password" name="password" autocomplete="current-password">
        <input type="text" name="otp_attempt" autocomplete="one-time-code">
      </form>`,
      "https://example.com/users/sign_in",
    );
    h.setValue("input[name=email]", "sasha@example.com");
    h.setValue("input[type=password]", "MyRealPassw0rd!");
    h.setValue("input[name=otp_attempt]", "123456");
    assert.deepEqual(h.offer(), { username: "sasha@example.com", password: "MyRealPassw0rd!" });
  });

  it("registration with a new-password field", async () => {
    const h = await load(
      `<form>
        <input type="email" name="email">
        <input type="password" name="password" autocomplete="new-password">
        <input type="password" name="password_confirmation" autocomplete="new-password">
      </form>`,
      "https://example.com/users/sign_up",
    );
    h.setValue("input[name=email]", "sasha@example.com");
    h.setValue("input[name=password]", "NewPassw0rd!");
    h.setValue("input[name=password_confirmation]", "NewPassw0rd!");
    assert.deepEqual(h.offer(), { username: "sasha@example.com", password: "NewPassw0rd!" });
  });

  it("password change: current + new + confirmation uses the new password", async () => {
    const h = await load(
      `<form>
        <input type="password" name="current_password" autocomplete="current-password">
        <input type="password" name="password" autocomplete="new-password">
        <input type="password" name="password_confirmation" autocomplete="new-password">
      </form>`,
      "https://gitlab.example.com/-/user_settings/password/edit",
    );
    h.setValue("input[name=current_password]", "OldPassw0rd!");
    h.setValue("input[name=password]", "NewPassw0rd!");
    h.setValue("input[name=password_confirmation]", "NewPassw0rd!");
    assert.equal(h.isTwoFactorForm(), false);
    assert.equal(h.offer()?.password, "NewPassw0rd!");
  });

  it("a new-password field wins even on a 2FA-looking path", async () => {
    const h = await load(
      `<form>
        <input type="password" name="current_password" autocomplete="current-password">
        <input type="password" name="password" autocomplete="new-password">
      </form>`,
      "https://example.com/settings/2fa/password",
    );
    h.setValue("input[name=current_password]", "OldPassw0rd!");
    h.setValue("input[name=password]", "NewPassw0rd!");
    assert.equal(h.offer()?.password, "NewPassw0rd!");
  });

  it("single current-password prompt keeps offering", async () => {
    const h = await load(
      `<form><input type="password" name="password" autocomplete="current-password"></form>`,
      "https://example.com/login/password",
    );
    h.setValue("input[type=password]", "MyRealPassw0rd!");
    assert.deepEqual(h.offer(), { username: "", password: "MyRealPassw0rd!" });
  });
});
