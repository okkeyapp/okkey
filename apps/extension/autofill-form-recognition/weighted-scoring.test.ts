/**
 * Regression corpus for weighted field-role and form-type scoring (RU / EN / DE owned fixtures):
 * a single conflicting or noisy signal must not override consensus.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { FIXTURES_DIR } from "./src/paths.ts";
import {
  classifyAutofillInput,
  collectInputHints,
  scoreAutofillInput,
} from "../src/lib/autofillFieldClassify.ts";
import { isStyleVisible } from "../src/lib/autofillDomLayers.ts";
import { fillLoginForm, findLoginFields } from "../src/lib/loginFormFields.ts";
import {
  categoriesAllowedForFormType,
  detectAutofillFormType,
  detectFormTypeForInput,
  resolveAutofillQueryFormType,
  resolvePasswordFieldRole,
  scoreAutofillFormType,
  shouldOpenPasswordGenerator,
  type AutofillFormSignals,
} from "../src/lib/autofillFormDetect.ts";

/** Load a fixture and give every style-visible input on-screen geometry (jsdom has no layout). */
function loadFixture(file: string): void {
  document.open();
  document.write(readFileSync(path.join(FIXTURES_DIR, file), "utf8"));
  document.close();
  for (const el of Array.from(document.querySelectorAll("input"))) {
    if (!isStyleVisible(el)) {
      continue;
    }
    Object.defineProperty(el, "getClientRects", {
      configurable: true,
      value: () => [{ width: 120, height: 24, top: 10, left: 10, bottom: 34, right: 130 }],
    });
  }
}

function input(selector: string): HTMLInputElement {
  const el = document.querySelector(selector);
  if (!(el instanceof HTMLInputElement)) {
    throw new Error(`missing input ${selector}`);
  }
  return el;
}

function roleOf(el: HTMLInputElement, all: HTMLInputElement[]): string | null {
  const hints = all.map((node) => collectInputHints(node));
  const index = all.indexOf(el);
  return resolvePasswordFieldRole(hints[index], hints, {
    passwordIndex: index,
    passwordCount: all.length,
  });
}

function expectChangePasswordForm(
  ids: { current: string; next: string; confirm: string },
  urlPath: string,
): void {
  const current = input(ids.current);
  const next = input(ids.next);
  const confirm = input(ids.confirm);
  const visible = [current, next, confirm];

  expect(roleOf(current, visible)).toBe("current");
  expect(roleOf(next, visible)).toBe("new");
  expect(roleOf(confirm, visible)).toBe("confirm");

  const formType = detectFormTypeForInput(current, { urlPath });
  expect(formType).toBe("register");
  expect(shouldOpenPasswordGenerator(formType, "password", current)).toBe(false);
  expect(shouldOpenPasswordGenerator(formType, "password", next)).toBe(true);
  expect(shouldOpenPasswordGenerator(formType, "password", confirm)).toBe(true);
  expect(resolveAutofillQueryFormType(formType, current)).toBe("login");
  expect(resolveAutofillQueryFormType(formType, next)).toBe("register");

  fillLoginForm(
    document,
    { username: "alice", password: "saved-login-pass" },
    { forceFill: current, currentPasswordOnly: true },
  );
  expect(current.value).toBe("saved-login-pass");
  expect(next.value).toBe("");
  expect(confirm.value).toBe("");
}

describe("weighted password-role scoring", () => {
  it("current password with conflicting autocomplete=new-password still resolves to current (RU)", () => {
    loadFixture("change-password-conflicting-ac-ru.html");
    expectChangePasswordForm(
      { current: "#pwd-current", next: "#pwd-new", confirm: "#pwd-repeat" },
      "/account/password",
    );
  });

  it("Angular + Ant Design: unlinked nz-form-item labels, formcontrolname, hidden decoys (RU)", () => {
    loadFixture("change-password-angular-ant-ru.html");
    const hints = collectInputHints(input("#curr"));
    expect(hints.labelText).toContain("Текущий пароль");
    expect(hints.attributeText).toContain("curr Pass");
    expect(findLoginFields(document).password.map((el) => el.id)).toEqual(["curr", "next", "again"]);
    expectChangePasswordForm({ current: "#curr", next: "#next", confirm: "#again" }, "/profile/security");
  });

  it("Bootstrap form-group row with label.col-md-3 without for and alt_pwd / neu_pwd (DE)", () => {
    loadFixture("change-password-bootstrap-de.html");
    expect(collectInputHints(input("#alt_pwd")).labelText).toBe("Altes Passwort");
    expectChangePasswordForm(
      { current: "#alt_pwd", next: "#neu_pwd", confirm: "#neu_verify_pwd" },
      "/konto/passwort",
    );
  });

  it("div-based change-password dialog without form or label for (EN)", () => {
    loadFixture("modal-change-password-no-form-en.html");
    expectChangePasswordForm({ current: "#old", next: "#fresh", confirm: "#repeat" }, "/settings");
  });

  it("standard register keeps new + confirm (RU)", () => {
    loadFixture("register-standard-ru.html");
    const all = [input("#pass"), input("#pass2")];
    expect(roleOf(all[0], all)).toBe("new");
    expect(roleOf(all[1], all)).toBe("confirm");
    const formType = detectFormTypeForInput(input("#mail"), { urlPath: "/register" });
    expect(formType).toBe("register");
    expect(shouldOpenPasswordGenerator(formType, "password", all[0])).toBe(true);
  });
});

describe("weighted form-type scoring", () => {
  it("/auth/ login with a register tab and link stays login; email queries login (RU)", () => {
    loadFixture("auth-login-tabs-ru.html");
    const email = input("#login-email");
    const formType = detectFormTypeForInput(email, { urlPath: "/auth/" });
    expect(formType).toBe("login");
    expect(detectFormTypeForInput(input("#login-password"), { urlPath: "/auth/" })).toBe("login");
    expect(classifyAutofillInput(collectInputHints(email))).toBe("email");
    expect(categoriesAllowedForFormType(formType, "email")).toEqual(["login"]);
  });

  it("/auth/login with Sign up nav tab and link stays login; unlinked label gives email (EN)", () => {
    loadFixture("auth-login-signup-link-en.html");
    const email = input("#email");
    expect(classifyAutofillInput(collectInputHints(email))).toBe("email");
    const formType = detectFormTypeForInput(email, { urlPath: "/auth/login" });
    expect(formType).toBe("login");
    expect(categoriesAllowedForFormType(formType, "email")).toEqual(["login"]);
  });

  it("2FA form: pin code is otp (never username), password is current, no generator", () => {
    loadFixture("two-factor-settings.html");
    const pin = input("#pin_code");
    const password = input("#current_password");
    expect(classifyAutofillInput(collectInputHints(pin))).toBe("otp");
    expect(classifyAutofillInput(collectInputHints(password))).toBe("password");
    const fields = findLoginFields(document);
    expect(fields.username).toEqual([]);
    expect(fields.otp).toEqual([pin]);
    const urlPath = "/-/profile/two_factor_auth";
    const formType = detectFormTypeForInput(password, { urlPath });
    expect(formType).toBe("login");
    expect(detectFormTypeForInput(pin, { urlPath })).toBe("login");
    expect(shouldOpenPasswordGenerator(formType, "password", password)).toBe(false);
  });

  it("modal login without form or label for: login, not the header search (RU)", () => {
    loadFixture("modal-login-no-form-ru.html");
    const login = input("#modal-login");
    expect(["username", "email"]).toContain(classifyAutofillInput(collectInputHints(login)));
    expect(detectFormTypeForInput(login, { urlPath: "/" })).toBe("login");
    expect(detectFormTypeForInput(input("#modal-password"), { urlPath: "/" })).toBe("login");
  });

  it("multi-step login email-only step with Konto erstellen link stays login (DE)", () => {
    loadFixture("multi-step-email-de.html");
    expect(detectFormTypeForInput(input("#email"), { urlPath: "/anmelden" })).toBe("login");
  });

  it("identity and checkout forms do not regress", () => {
    loadFixture("identity-profile-de.html");
    expect(detectFormTypeForInput(input("#vorname"), { urlPath: "/konto/profile" })).toBe("identity");
    loadFixture("checkout-card.html");
    const card = document.querySelector("input");
    expect(card).toBeInstanceOf(HTMLInputElement);
    expect(detectFormTypeForInput(card as HTMLInputElement, { urlPath: "/checkout" })).toBe("checkout");
  });
});

describe("weighted scoring primitives", () => {
  const base: AutofillFormSignals = {
    fieldKinds: [],
    passwordFields: [],
    hasConfirmPassword: false,
    hasNewPasswordAc: false,
    hasCurrentPasswordAc: false,
    formTextBlob: "",
    urlPath: "",
  };

  it("one noisy register cue does not beat login consensus", () => {
    const signals: AutofillFormSignals = {
      ...base,
      fieldKinds: ["email", "password"],
      passwordFields: [{ type: "password", name: "password", autocomplete: "current-password" }],
      formTextBlob: "Войти Создать аккаунт",
      headingText: "",
      submitText: "Войти",
      urlPath: "/auth/",
    };
    const result = scoreAutofillFormType(signals);
    expect(result.formType).toBe("login");
    expect(result.scores.login).toBeGreaterThan(result.scores.register);
  });

  it("change-password roles outweigh a login-like URL", () => {
    expect(
      detectAutofillFormType({
        ...base,
        fieldKinds: ["password", "password"],
        passwordFields: [
          { type: "password", name: "currPass", labelText: "Current password" },
          { type: "password", name: "newPass", labelText: "New password" },
        ],
        hasConfirmPassword: true,
        urlPath: "/login/settings",
      }),
    ).toBe("register");
  });

  it("OTP-like inputs score otp and never username", () => {
    for (const hints of [
      { type: "text", name: "otp_attempt", labelText: "Two-factor code" },
      { type: "tel", name: "code", inputMode: "numeric", maxLength: 6, labelText: "Код из SMS" },
      { type: "text", id: "totp", placeholder: "123456" },
      { type: "text", name: "pin", labelText: "PIN" },
    ]) {
      expect(classifyAutofillInput(hints)).toBe("otp");
      expect(scoreAutofillInput(hints).some((entry) => entry.kind === "username")).toBe(false);
    }
  });

  it("promo / postal codes are not otp", () => {
    expect(classifyAutofillInput({ type: "text", name: "promo_code", labelText: "Promo code" })).not.toBe(
      "otp",
    );
    expect(classifyAutofillInput({ type: "text", name: "postal_code", labelText: "Postal code" })).toBe(
      "postal-code",
    );
  });
});
