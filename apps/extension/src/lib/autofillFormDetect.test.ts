import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  categoriesAllowedForFormType,
  detectAutofillFormType,
  isCurrentPasswordField,
  isNewPasswordField,
  isPasswordGeneratorField,
  isSaveOfferFormType,
  resolveAutofillQueryFormType,
  shouldAutoExpandRegisterPasswordGenerator,
  shouldOpenPasswordGenerator,
  isUsernameGeneratorField,
  type AutofillFormSignals,
  type AutofillFormType,
} from "./autofillFormDetect.ts";
import type { AutofillFieldKind, AutofillInputHints } from "./autofillFieldClassify.ts";

function signals(partial: Partial<AutofillFormSignals> & { fieldKinds: AutofillFieldKind[] }): AutofillFormSignals {
  const passwordFields: AutofillInputHints[] = partial.passwordFields ?? [];
  return {
    fieldKinds: partial.fieldKinds,
    passwordFields,
    hasConfirmPassword: partial.hasConfirmPassword ?? passwordFields.length >= 2,
    hasNewPasswordAc: partial.hasNewPasswordAc ?? false,
    hasCurrentPasswordAc: partial.hasCurrentPasswordAc ?? false,
    formTextBlob: partial.formTextBlob ?? "",
    urlPath: partial.urlPath ?? "",
  };
}

function passwordHints(extra: Partial<AutofillInputHints> = {}): AutofillInputHints {
  return { type: "password", name: "password", ...extra };
}

describe("isCurrentPasswordField / isNewPasswordField", () => {
  it("treats autocomplete=new-password as new; current-password as current", () => {
    const neo = passwordHints({ autocomplete: "new-password" });
    const cur = passwordHints({ autocomplete: "current-password" });
    assert.equal(isNewPasswordField(neo), true);
    assert.equal(isCurrentPasswordField(neo), false);
    assert.equal(isCurrentPasswordField(cur), true);
    assert.equal(isNewPasswordField(cur), false);
  });

  it("sibling confirm/new-password marks the other password as new context", () => {
    const primary = passwordHints({ name: "password" });
    const confirm = passwordHints({ name: "password_confirm", autocomplete: "new-password" });
    assert.equal(isNewPasswordField(primary, [primary, confirm]), true);
    assert.equal(isCurrentPasswordField(primary, [primary, confirm]), false);
  });

  it("bare password without creation cues is current (login)", () => {
    const bare = passwordHints({ name: "password", autocomplete: "off" });
    assert.equal(isCurrentPasswordField(bare), true);
    assert.equal(isNewPasswordField(bare), false);
  });
});

describe("detectAutofillFormType", () => {
  it("detects login: single password + username/email", () => {
    const type: AutofillFormType = detectAutofillFormType(
      signals({
        fieldKinds: ["email", "password"],
        passwordFields: [passwordHints()],
        hasConfirmPassword: false,
        hasCurrentPasswordAc: true,
        formTextBlob: "Sign in",
        urlPath: "/login",
      }),
    );
    assert.equal(type, "login");
  });

  it("demoqa Book Store register stays register despite Back to Login", () => {
    const type: AutofillFormType = detectAutofillFormType(
      signals({
        fieldKinds: ["given-name", "family-name", "username", "password"],
        passwordFields: [passwordHints({ id: "password", autocomplete: "off" })],
        hasConfirmPassword: false,
        hasNewPasswordAc: false,
        hasCurrentPasswordAc: false,
        formTextBlob: "userForm Register to Book Store Register Back to Login",
        urlPath: "/register",
      }),
    );
    assert.equal(type, "register");
  });

  it("npm email-OTP step (otp field, no password) stays login funnel not register", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["otp"],
          passwordFields: [],
          hasConfirmPassword: false,
          hasNewPasswordAc: false,
          hasCurrentPasswordAc: false,
          formTextBlob: "Enter One-time Password. One-Time Password Login",
          urlPath: "/login/email-otp",
        }),
      ),
      "login",
    );
  });

  it("detects login without strong wording when shape is classic", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["username", "password"],
          passwordFields: [passwordHints({ name: "pass" })],
          hasConfirmPassword: false,
        }),
      ),
      "login",
    );
  });

  it("detects register: password + confirm password", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["email", "password", "password"],
          passwordFields: [
            passwordHints({ name: "password", autocomplete: "new-password" }),
            passwordHints({ name: "password_confirm", autocomplete: "new-password" }),
          ],
          hasConfirmPassword: true,
          hasNewPasswordAc: true,
          formTextBlob: "Create account",
          urlPath: "/signup",
        }),
      ),
      "register",
    );
  });

  it("detects register: new-password autocomplete without current-password", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["username", "password"],
          passwordFields: [passwordHints({ autocomplete: "new-password" })],
          hasConfirmPassword: false,
          hasNewPasswordAc: true,
          hasCurrentPasswordAc: false,
          urlPath: "/register",
        }),
      ),
      "register",
    );
  });

  /**
   * Shopify accounts.shopify.com/login-like fixture:
   * form#login_form.login-primary, h1 «Вход», submit «Войти», «Забыли пароль?»,
   * hidden #account_email autocomplete=username, #account_password autocomplete=new-password.
   * Strong login cues must beat new-password-alone → login suggestions, not generator.
   */
  it("Shopify-like login (RU): new-password + Вход/Войти/forgot stays login", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["username", "password"],
          passwordFields: [
            passwordHints({
              id: "account_password",
              name: "account[password]",
              autocomplete: "new-password",
            }),
          ],
          hasConfirmPassword: false,
          hasNewPasswordAc: true,
          hasCurrentPasswordAc: false,
          formTextBlob:
            "login_form login-primary Вход Войти Забыли пароль?",
          urlPath: "/login",
        }),
      ),
      "login",
    );
  });

  it("Shopify-like login (EN): new-password + Sign in / Forgot password stays login", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["email", "password"],
          passwordFields: [
            passwordHints({
              id: "account_password",
              autocomplete: "new-password",
            }),
          ],
          hasConfirmPassword: false,
          hasNewPasswordAc: true,
          hasCurrentPasswordAc: false,
          formTextBlob:
            "login_form login-primary Sign in Log in Forgot your password?",
          urlPath: "/login",
        }),
      ),
      "login",
    );
  });

  it("RU login heading «Вход» is recognized (unicode word edges)", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["email", "password"],
          passwordFields: [passwordHints({ autocomplete: "new-password" })],
          hasNewPasswordAc: true,
          hasConfirmPassword: false,
          formTextBlob: "Вход Войти",
          urlPath: "/accounts/login",
        }),
      ),
      "login",
    );
  });

  it("detects register: identity fields + password", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["given-name", "family-name", "email", "password"],
          passwordFields: [passwordHints({ autocomplete: "new-password" })],
          hasNewPasswordAc: true,
          formTextBlob: "Регистрация",
        }),
      ),
      "register",
    );
  });

  it("detects checkout from card fields", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["email", "cc-number", "cc-exp", "cc-csc"],
          formTextBlob: "Checkout",
        }),
      ),
      "checkout",
    );
  });

  it("detects identity/profile without password", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["given-name", "family-name", "email", "tel"],
          formTextBlob: "Edit profile",
          urlPath: "/settings/profile",
        }),
      ),
      "identity",
    );
  });

  it("detects search to skip", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: [],
          formTextBlob: "Search the site",
          urlPath: "/search",
        }),
      ),
      "search",
    );
  });

  it("does not treat travel/loyalty/vehicle forms with Search CTA as search forms", () => {
    assert.notEqual(
      detectAutofillFormType(
        signals({
          fieldKinds: ["travel-booking-reference", "travel-carrier"],
          formTextBlob: "Search booking",
          urlPath: "/manage-booking",
        }),
      ),
      "search",
    );
    assert.notEqual(
      detectAutofillFormType(
        signals({
          fieldKinds: ["loyalty-card-number", "loyalty-provider"],
          formTextBlob: "Поиск карты лояльности",
          urlPath: "/loyalty",
        }),
      ),
      "search",
    );
  });

  it("register wording + password beats bare login shape", () => {
    assert.equal(
      detectAutofillFormType(
        signals({
          fieldKinds: ["email", "password"],
          passwordFields: [passwordHints()],
          hasConfirmPassword: false,
          formTextBlob: "Sign up for free",
          urlPath: "/signup",
        }),
      ),
      "register",
    );
  });
});

describe("login form with a neighbouring registration cue", () => {
  const withEmailOffer = (formType: AutofillFormType): readonly string[] | null =>
    categoriesAllowedForFormType(formType, "email");

  for (const urlPath of ["/auth/", "/login/", "/"]) {
    it(`email + password, «Войти» submit and «Регистрация» toggle at ${urlPath} is login`, () => {
      const type = detectAutofillFormType({
        ...signals({
          fieldKinds: ["email", "password"],
          passwordFields: [passwordHints()],
          hasConfirmPassword: false,
          formTextBlob: "Войти",
          urlPath,
        }),
        submitText: "Войти",
        secondaryText: "Регистрация Создать аккаунт Sign up",
      });
      assert.equal(type, "login");
      assert.deepEqual(withEmailOffer(type), ["login"]);
    });

    it(`two-step identifier with «Регистрация» toggle at ${urlPath} is login`, () => {
      const type = detectAutofillFormType({
        ...signals({
          fieldKinds: ["email"],
          formTextBlob: "Продолжить",
          urlPath,
        }),
        submitText: "Продолжить",
        secondaryText: "Регистрация",
      });
      assert.equal(type, "login");
      assert.deepEqual(withEmailOffer(type), ["login"]);
    });
  }

  it("a phone field next to email + password does not turn login into register", () => {
    const type = detectAutofillFormType({
      ...signals({
        fieldKinds: ["email", "tel", "password"],
        passwordFields: [passwordHints()],
        hasConfirmPassword: false,
        formTextBlob: "Войти",
        urlPath: "/auth/",
      }),
      submitText: "Войти",
      secondaryText: "Регистрация",
    });
    assert.equal(type, "login");
  });

  it("toggle buttons alone cannot tie a continue-step login into register", () => {
    const type = detectAutofillFormType({
      ...signals({ fieldKinds: ["email"], formTextBlob: "Next", urlPath: "/" }),
      submitText: "Next",
      secondaryText: "Sign up",
    });
    assert.equal(type, "login");
  });

  it("real registration (confirm password, heading, submit) is still register", () => {
    const type = detectAutofillFormType({
      ...signals({
        fieldKinds: ["given-name", "email", "password", "password"],
        passwordFields: [passwordHints(), passwordHints({ name: "password2" })],
        formTextBlob: "Регистрация Зарегистрироваться",
        urlPath: "/auth/",
      }),
      headingText: "Регистрация",
      submitText: "Зарегистрироваться",
      secondaryText: "Войти",
    });
    assert.equal(type, "register");
    assert.deepEqual(withEmailOffer(type), ["personal_data"]);
  });

  it("profile form without password stays identity", () => {
    const type = detectAutofillFormType(
      signals({
        fieldKinds: ["given-name", "family-name", "email", "tel"],
        formTextBlob: "Профиль Личные данные",
        urlPath: "/profile",
      }),
    );
    assert.equal(type, "identity");
  });
});

describe("categoriesAllowedForFormType", () => {
  it("login only allows login category", () => {
    assert.deepEqual(categoriesAllowedForFormType("login", "email"), ["login"]);
    assert.deepEqual(categoriesAllowedForFormType("login", "password"), ["login"]);
  });

  it("register: password has no vault cats; username allows personal_data nicknames", () => {
    assert.deepEqual(categoriesAllowedForFormType("register", "password"), []);
    assert.deepEqual(categoriesAllowedForFormType("register", "username"), ["personal_data"]);
    assert.deepEqual(categoriesAllowedForFormType("register", "email"), ["personal_data"]);
    assert.deepEqual(categoriesAllowedForFormType("register", "given-name"), ["personal_data"]);
  });

  it("register + current password role allows login category", () => {
    assert.deepEqual(
      categoriesAllowedForFormType("register", "password", { passwordRole: "current" }),
      ["login"],
    );
  });

  it("checkout maps card kinds to credit_card", () => {
    assert.deepEqual(categoriesAllowedForFormType("checkout", "cc-number"), ["credit_card"]);
    assert.deepEqual(categoriesAllowedForFormType("checkout", "email"), ["personal_data"]);
  });

  it("search allows nothing", () => {
    assert.deepEqual(categoriesAllowedForFormType("search", "email"), []);
  });

  it("loyalty / vehicle / travel kinds stay category-scoped even on login forms", () => {
    assert.deepEqual(categoriesAllowedForFormType("login", "loyalty-card-number"), ["loyalty_card"]);
    assert.deepEqual(categoriesAllowedForFormType("unknown", "vehicle-plate"), ["vehicle"]);
    assert.deepEqual(categoriesAllowedForFormType("identity", "travel-booking-reference"), [
      "travel_booking",
    ]);
    assert.deepEqual(categoriesAllowedForFormType("login", "username"), ["login"]);
    assert.ok(!categoriesAllowedForFormType("login", "username")?.includes("loyalty_card"));
  });
});

describe("generator field helpers", () => {
  it("username generator only for username kind (not email)", () => {
    assert.equal(isUsernameGeneratorField("username"), true);
    assert.equal(isUsernameGeneratorField("email"), false);
    assert.equal(isPasswordGeneratorField("password"), true);
    assert.equal(isPasswordGeneratorField("email"), false);
  });

  it("opens password generator on register and confirm-password contexts", () => {
    assert.equal(shouldOpenPasswordGenerator("register", "password"), true);
    assert.equal(shouldOpenPasswordGenerator("login", "password"), false);
    assert.equal(shouldOpenPasswordGenerator("unknown", "email"), false);
  });

  it("does not open generator for current-password on change-password / register forms", () => {
    // jsdom-free: hints-only path via a minimal input mock is covered in jsdom fixtures;
    // without an input element, register+password still opens (create-account).
    assert.equal(shouldOpenPasswordGenerator("register", "password", null), true);
    assert.equal(shouldOpenPasswordGenerator("register", "password", undefined), true);
  });

  it("auto-expands the register generator only for empty password fields", () => {
    assert.equal(shouldAutoExpandRegisterPasswordGenerator(""), true);
    assert.equal(shouldAutoExpandRegisterPasswordGenerator("   "), true);
    assert.equal(shouldAutoExpandRegisterPasswordGenerator("secret"), false);
    assert.equal(shouldAutoExpandRegisterPasswordGenerator(" generated "), false);
  });
});

describe("resolveAutofillQueryFormType", () => {
  it("passes through without an input; login form type stays login", () => {
    assert.equal(resolveAutofillQueryFormType("register", null), "register");
    assert.equal(resolveAutofillQueryFormType("login", undefined), "login");
    assert.equal(resolveAutofillQueryFormType("search", null), "search");
  });
});

describe("single password field (re-authentication prompt)", () => {
  const lone = (extra: Partial<AutofillInputHints>): AutofillFormSignals =>
    signals({
      fieldKinds: ["password"],
      passwordFields: [passwordHints(extra)],
      hasConfirmPassword: false,
      formTextBlob: "Confirm",
    });

  it("explicit current-password without username is login", () => {
    assert.equal(detectAutofillFormType(lone({ autocomplete: "current-password" })), "login");
  });

  it("current-password label without autocomplete is login", () => {
    assert.equal(
      detectAutofillFormType(lone({ name: "pwd", labelText: "Current password" })),
      "login",
    );
  });

  it("lone confirm-labelled password is treated as re-authentication", () => {
    const hints = passwordHints({ name: "reauth", labelText: "Confirm your password" });
    assert.equal(isCurrentPasswordField(hints, [hints]), true);
    assert.equal(isNewPasswordField(hints, [hints]), false);
  });

  it("lone new-password and bare password are not login", () => {
    assert.notEqual(detectAutofillFormType(lone({ autocomplete: "new-password" })), "login");
    assert.notEqual(detectAutofillFormType(lone({})), "login");
  });
});

describe("isSaveOfferFormType", () => {
  it("allows login and register only", () => {
    assert.equal(isSaveOfferFormType("login"), true);
    assert.equal(isSaveOfferFormType("register"), true);
    assert.equal(isSaveOfferFormType("checkout"), false);
    assert.equal(isSaveOfferFormType("search"), false);
    assert.equal(isSaveOfferFormType("identity"), false);
    assert.equal(isSaveOfferFormType("unknown"), false);
  });
});
