/**
 * Login pages with a neighbouring "Регистрация" / "Sign up" link, button or inactive tab and
 * a hidden phone-login tab: the active form must stay login and the email / login field must
 * be offered saved logins, never personal data.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { FIXTURES_DIR } from "./src/paths.ts";
import { isStyleVisible } from "../src/lib/autofillDomLayers.ts";
import { classifyAutofillInput, collectInputHints } from "../src/lib/autofillFieldClassify.ts";
import {
  categoriesAllowedForFormType,
  collectAutofillFormSignals,
  detectFormTypeForInput,
  detectFormTypeForRoot,
  resolveAutofillQueryFormType,
} from "../src/lib/autofillFormDetect.ts";

/**
 * Emulate layout (jsdom has none): style-visible inputs get on-screen geometry, inputs under
 * a `display:none` / hidden ancestor get no client rects, like in a real browser.
 */
function giveLayout(): void {
  for (const el of Array.from(document.querySelectorAll("input"))) {
    const rects = isStyleVisible(el)
      ? [{ width: 120, height: 24, top: 10, left: 10, bottom: 34, right: 130 }]
      : [];
    Object.defineProperty(el, "getClientRects", { configurable: true, value: () => rects });
  }
}

function loadHtml(html: string): void {
  document.open();
  document.write(html);
  document.close();
  giveLayout();
}

function loadFixture(file: string): void {
  loadHtml(readFileSync(path.join(FIXTURES_DIR, file), "utf8"));
}

function input(selector: string): HTMLInputElement {
  const el = document.querySelector(selector);
  if (!(el instanceof HTMLInputElement)) {
    throw new Error(`missing input ${selector}`);
  }
  return el;
}

/** Form type of the field plus the categories its kind is offered. */
function offered(selector: string, urlPath: string) {
  const el = input(selector);
  const formType = detectFormTypeForInput(el, { urlPath });
  const kind = classifyAutofillInput(collectInputHints(el));
  return {
    formType,
    kind,
    queryFormType: resolveAutofillQueryFormType(formType, el),
    categories: categoriesAllowedForFormType(formType, kind),
  };
}

const LOGIN_PATHS = ["/auth/", "/login/", "/"] as const;

describe("login page with Регистрация / Sign up cues stays login", () => {
  const cases: { fixture: string; email: string; password?: string }[] = [
    { fixture: "auth-login-personal-account-ru.html", email: "#lk-email", password: "#lk-password" },
    {
      fixture: "auth-login-register-toggle-container-ru.html",
      email: "#box-email",
      password: "#box-password",
    },
    { fixture: "auth-login-tabs-ru.html", email: "#login-email", password: "#login-password" },
    { fixture: "auth-login-signup-link-en.html", email: "#email", password: "#password" },
  ];

  for (const { fixture, email, password } of cases) {
    for (const urlPath of LOGIN_PATHS) {
      it(`${fixture} at ${urlPath}: email offers login, not personal_data`, () => {
        loadFixture(fixture);
        const result = offered(email, urlPath);
        expect(result.formType).toBe("login");
        expect(result.categories).toEqual(["login"]);
        if (password) {
          expect(offered(password, urlPath).formType).toBe("login");
        }
      });
    }
  }

  it("detectFormTypeForRoot on the personal-account form is login", () => {
    loadFixture("auth-login-personal-account-ru.html");
    const form = document.querySelector("form");
    expect(form).not.toBeNull();
    expect(detectFormTypeForRoot(form as HTMLFormElement, document, { urlPath: "/auth/" })).toBe(
      "login",
    );
  });
});

describe("hidden phone login tab does not leak into the active login form", () => {
  it("phone field of an inactive tab pane is not a form signal", () => {
    loadFixture("auth-login-personal-account-ru.html");
    const form = document.querySelector("form") as HTMLFormElement;
    const signals = collectAutofillFormSignals(form, { urlPath: "/auth/" });
    expect(signals.fieldKinds).not.toContain("tel");
    expect(signals.fieldKinds.sort()).toEqual(["email", "password"].sort());
  });

  const hiders: { name: string; apply: (el: HTMLElement) => void; withStyles?: string }[] = [
    { name: "display:none", apply: (el) => (el.style.display = "none") },
    { name: "hidden attribute", apply: (el) => el.setAttribute("hidden", "") },
    { name: "aria-hidden", apply: (el) => el.setAttribute("aria-hidden", "true") },
    { name: "visibility:hidden", apply: (el) => (el.style.visibility = "hidden") },
    { name: "inert", apply: (el) => el.setAttribute("inert", "") },
    {
      name: "inactive tab-pane class",
      apply: (el) => el.classList.add("tab-pane"),
      withStyles: "<style>.tab-pane{display:none}.tab-pane.active{display:block}</style>",
    },
  ];

  for (const hider of hiders) {
    for (const urlPath of ["/auth/", "/"]) {
      it(`phone tab hidden via ${hider.name} at ${urlPath}: login, no tel signal`, () => {
        loadHtml(`<!DOCTYPE html><html><head><meta charset="utf-8" />${hider.withStyles ?? ""}</head><body>
          <form id="f" action="/auth/" method="post">
            <div id="email-tab"><label for="e">Электронная почта</label><input id="e" type="text" name="login" />
              <label for="p">Пароль</label><input id="p" type="password" name="password" /></div>
            <div id="phone-tab"><label for="t">Телефон</label><input id="t" type="tel" name="phone" /></div>
            <button type="submit">Войти</button>
            <a href="/auth/register/">Регистрация</a>
          </form></body></html>`);
        hider.apply(document.getElementById("phone-tab") as HTMLElement);
        giveLayout();
        const signals = collectAutofillFormSignals(document.getElementById("f") as HTMLFormElement);
        expect(signals.fieldKinds).not.toContain("tel");
        const result = offered("#e", urlPath);
        expect(result.formType).toBe("login");
        expect(result.categories).toEqual(["login"]);
      });
    }
  }

  it("phone field positioned off-screen is not a form signal", () => {
    loadHtml(`<!DOCTYPE html><html><body>
      <form id="f" action="/auth/" method="post">
        <input id="e" type="text" name="login" placeholder="Электронная почта" />
        <input id="p" type="password" name="password" placeholder="Пароль" />
        <input id="t" type="tel" name="phone" placeholder="Телефон" style="position:absolute;left:-9999px" />
        <button type="submit">Войти</button>
        <a href="/register/">Регистрация</a>
      </form></body></html>`);
    // Replace the layout stub for the off-screen field with its real off-screen geometry.
    Object.defineProperty(input("#t"), "getClientRects", {
      configurable: true,
      value: () => [{ width: 120, height: 24, top: 10, left: -9999, bottom: 34, right: -9879 }],
    });
    const signals = collectAutofillFormSignals(document.getElementById("f") as HTMLFormElement);
    expect(signals.fieldKinds).not.toContain("tel");
    expect(offered("#e", "/auth/").categories).toEqual(["login"]);
  });

  it("a visible phone field next to email + password keeps the form login", () => {
    loadHtml(`<!DOCTYPE html><html><body>
      <form id="f" action="/auth/" method="post">
        <input id="e" type="text" name="login" placeholder="Электронная почта" />
        <input id="t" type="tel" name="phone" placeholder="Телефон" />
        <input id="p" type="password" name="password" placeholder="Пароль" />
        <button type="submit">Войти</button>
        <button type="button">Регистрация</button>
      </form></body></html>`);
    for (const urlPath of ["/auth/", "/"]) {
      const result = offered("#e", urlPath);
      expect(result.formType).toBe("login");
      expect(result.categories).toEqual(["login"]);
    }
  });
});

describe("two-step login with Регистрация / Sign up cues", () => {
  const cases: { fixture: string; id: string }[] = [
    { fixture: "auth-two-step-register-tab-ru.html", id: "#step-email" },
    { fixture: "auth-two-step-sign-up-en.html", id: "#identifier" },
  ];
  for (const { fixture, id } of cases) {
    for (const urlPath of LOGIN_PATHS) {
      it(`${fixture} at ${urlPath}: identifier step is login`, () => {
        loadFixture(fixture);
        const result = offered(id, urlPath);
        expect(result.formType).toBe("login");
        expect(result.categories).toEqual(["login"]);
      });
    }
  }

  it("two-step login on /auth/ with inactive register tab and no submit label cue", () => {
    loadHtml(`<!DOCTYPE html><html><body>
      <div class="card">
        <div role="tablist"><button role="tab" aria-selected="true">Вход</button>
          <button role="tab" aria-selected="false">Регистрация</button></div>
        <input id="e" type="email" name="email" placeholder="Электронная почта" />
        <button type="button">Далее</button>
        <button type="button">Регистрация</button>
      </div></body></html>`);
    const result = offered("#e", "/auth/");
    expect(result.formType).toBe("login");
    expect(result.categories).toEqual(["login"]);
  });
});

describe("real registration and profile forms keep their types", () => {
  it("register-standard-ru stays register; email offers personal_data", () => {
    loadFixture("register-standard-ru.html");
    const result = offered("#mail", "/register");
    expect(result.formType).toBe("register");
    expect(result.categories).toEqual(["personal_data"]);
    expect(offered("#mail", "/").formType).toBe("register");
  });

  it("registration form with confirm password, heading and submit stays register without register URL", () => {
    loadHtml(`<!DOCTYPE html><html><body>
      <form action="/submit" method="post">
        <h2>Регистрация</h2>
        <input id="n" type="text" name="first_name" placeholder="Имя" />
        <input id="e" type="email" name="email" placeholder="Электронная почта" />
        <input id="p1" type="password" name="password" placeholder="Пароль" />
        <input id="p2" type="password" name="password_confirm" placeholder="Повторите пароль" />
        <button type="submit">Зарегистрироваться</button>
        <a href="/auth/">Уже есть аккаунт? Войти</a>
      </form></body></html>`);
    for (const urlPath of ["/auth/", "/"]) {
      const result = offered("#e", urlPath);
      expect(result.formType).toBe("register");
      expect(result.categories).toEqual(["personal_data"]);
    }
  });

  it("identity-profile-de stays identity", () => {
    loadFixture("identity-profile-de.html");
    const first = document.querySelector("input[type='email'], input[type='text']");
    expect(first).toBeInstanceOf(HTMLInputElement);
    const el = first as HTMLInputElement;
    expect(detectFormTypeForInput(el, { urlPath: "/profile" })).toBe("identity");
    expect(categoriesAllowedForFormType("identity", "email")).toEqual(["personal_data", "passport"]);
  });
});
