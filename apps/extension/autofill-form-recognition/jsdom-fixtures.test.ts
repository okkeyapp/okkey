/**
 * Vitest + jsdom evaluation of owned fixture HTML (not third-party snapshots).
 * When a local Playwright cache exists, the same path can load cache/page.html.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { FIXTURES_DIR, CACHE_DIR } from "./src/paths.ts";
import { predictRoleFromHints } from "./src/predict.ts";
import type { AnnotationFieldHints, MetricRole } from "./src/types.ts";
import {
  classifyAutofillInput,
  collectInputHints,
  queryAutofillInputs,
} from "../src/lib/autofillFieldClassify.ts";
import {
  extractAutofillFieldGroups,
  isElementVisiblyFillable,
  resolveLogicalAutofillInputs,
} from "../src/lib/autofillDomLayers.ts";
import {
  findLoginFields,
  fillLoginForm,
  fillAutofillValues,
  resolveAutofillFillRoot,
  resolveAutofillKindForElement,
  SEGMENTED_OTP_MIN_FIELDS,
  SEGMENTED_OTP_MAX_FIELDS,
} from "../src/lib/loginFormFields.ts";
import {
  categoriesAllowedForFormType,
  isNewPasswordField,
  isCurrentPasswordField,
  resolveAutofillQueryFormType,
  shouldOpenPasswordGenerator,
  detectFormTypeForInput,
  collectAutofillFormSignals,
  detectAutofillFormType,
} from "../src/lib/autofillFormDetect.ts";

function stubVisibleRect(
  el: Element,
  rect: { width: number; height: number; top: number; left: number; bottom: number; right: number },
): void {
  Object.defineProperty(el, "getClientRects", {
    configurable: true,
    value: () => [rect],
  });
}

function stubOnScreenInput(el: Element, top = 0, left = 0): void {
  stubVisibleRect(el, {
    width: 100,
    height: 20,
    top,
    left,
    bottom: top + 20,
    right: left + 100,
  });
}

function stubOffScreenInput(el: Element): void {
  stubVisibleRect(el, {
    width: 100,
    height: 20,
    top: 0,
    left: -9999,
    bottom: 20,
    right: -9899,
  });
}

function loadHtmlIntoDocument(html: string): void {
  document.open();
  document.write(html);
  document.close();
}

function hintsFromInput(el: HTMLInputElement): AnnotationFieldHints {
  let labelText = "";
  if (el.labels) {
    labelText = Array.from(el.labels)
      .map((label) => label.textContent ?? "")
      .join(" ");
  }
  return {
    type: el.type,
    name: el.name || undefined,
    id: el.id || undefined,
    autocomplete: el.getAttribute("autocomplete") || undefined,
    placeholder: el.placeholder || undefined,
    ariaLabel: el.getAttribute("aria-label") || undefined,
    labelText: labelText || undefined,
    inputMode: el.inputMode || undefined,
    maxLength: el.maxLength > 0 ? el.maxLength : undefined,
    role: el.getAttribute("role") || undefined,
  };
}

function predictVisibleRoles(): MetricRole[] {
  const roles: MetricRole[] = [];
  for (const el of Array.from(document.querySelectorAll("input"))) {
    if (!(el instanceof HTMLInputElement) || el.type === "hidden") {
      continue;
    }
    const role = predictRoleFromHints(hintsFromInput(el));
    if (role) {
      roles.push(role);
    }
  }
  return roles.sort();
}

describe("jsdom fixture HTML evaluation", () => {
  it("login-basic → username + password", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "login-basic.html"), "utf8"));
    expect(predictVisibleRoles()).toEqual(["password", "username"]);
  });

  it("register-new-password → username + new-password", () => {
    loadHtmlIntoDocument(
      readFileSync(path.join(FIXTURES_DIR, "register-new-password.html"), "utf8"),
    );
    expect(predictVisibleRoles()).toEqual(["new-password", "username"]);
  });

  it("otp-step → otp", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "otp-step.html"), "utf8"));
    expect(predictVisibleRoles()).toEqual(["otp"]);
  });

  it("search-page → no metric roles", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "search-page.html"), "utf8"));
    expect(predictVisibleRoles()).toEqual([]);
  });

  it("checkout-card → no metric roles (card fields are not FP by themselves)", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "checkout-card.html"), "utf8"));
    expect(predictVisibleRoles()).toEqual([]);
  });
});

describe("owned complex fixtures", () => {
  it("orphan-login → username + password without <form>", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "orphan-login.html"), "utf8"));
    const groups = extractAutofillFieldGroups(document);
    expect(groups.some((g) => g.orphan)).toBe(true);
    expect(predictVisibleRoles()).toEqual(["password", "username"]);
  });

  it("backup-code is not classified as otp", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "backup-code.html"), "utf8"));
    expect(predictVisibleRoles()).toEqual([]);
    const input = document.querySelector("#backup-code");
    expect(input).toBeTruthy();
    expect(classifyAutofillInput(collectInputHints(input as HTMLInputElement))).toBeNull();
  });

  it("ru-otp-label → otp without 2fa/mfa/verify in URL", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "ru-otp-label.html"), "utf8"));
    expect(predictVisibleRoles()).toEqual(["otp"]);
  });

  it("change-password-roles resolves current vs new", () => {
    loadHtmlIntoDocument(
      readFileSync(path.join(FIXTURES_DIR, "change-password-roles.html"), "utf8"),
    );
    const current = collectInputHints(document.querySelector("#current") as HTMLInputElement);
    const neo = collectInputHints(document.querySelector("#neo") as HTMLInputElement);
    const confirm = collectInputHints(document.querySelector("#confirm") as HTMLInputElement);
    expect(isCurrentPasswordField(current, [current, neo, confirm])).toBe(true);
    expect(isNewPasswordField(neo, [current, neo, confirm])).toBe(true);
    expect(isNewPasswordField(confirm, [current, neo, confirm])).toBe(true);
  });

  it("segmented OTP 4/6/8 within fixture-derived bounds", () => {
    for (const [file, n] of [
      ["segmented-otp-4.html", 4],
      ["segmented-otp-6.html", 6],
      ["segmented-otp-8.html", 8],
    ] as const) {
      expect(n).toBeGreaterThanOrEqual(SEGMENTED_OTP_MIN_FIELDS);
      expect(n).toBeLessThanOrEqual(SEGMENTED_OTP_MAX_FIELDS);
      loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, file), "utf8"));
      // Make inputs report non-zero geometry so visibility checks pass under jsdom.
      for (const el of Array.from(document.querySelectorAll("input"))) {
        Object.defineProperty(el, "getClientRects", {
          value: () => [{ width: 24, height: 24, top: 0, left: 0, bottom: 24, right: 24 }],
        });
      }
      const fields = findLoginFields(document);
      expect(fields.otp.length).toBe(n);
      expect(fields.password.length).toBe(0);
      expect(fields.username.length).toBe(0);
      // Every cell resolves to otp — never username/password for suggestions/fill.
      for (const el of fields.otp) {
        expect(resolveAutofillKindForElement(el)).toBe("otp");
        expect(classifyAutofillInput(collectInputHints(el))).toBe("otp");
      }
    }
  });

  it("8-cell OTP with one-time-code is otp-only (not login username/password offers)", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "segmented-otp-8.html"), "utf8"));
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 24, height: 24, top: 0, left: 0, bottom: 24, right: 24 }],
      });
    }
    const fields = findLoginFields(document);
    expect(fields.otp.length).toBe(8);
    expect(fields.username).toEqual([]);
    expect(fields.password).toEqual([]);
    const first = fields.otp[0]!;
    expect(resolveAutofillKindForElement(first)).toBe("otp");
    expect(shouldOpenPasswordGenerator("login", "otp", first)).toBe(false);
    expect(shouldOpenPasswordGenerator("register", "otp", first)).toBe(false);
    // Password must never be the fill target for these cells.
    fillLoginForm(document, { username: "alice", password: "secret-password", totp: "12345678" });
    for (const el of fields.otp) {
      expect(el.value).not.toBe("secret-password");
      expect(el.value).not.toBe("alice");
    }
    expect(fields.otp.map((el) => el.value).join("")).toBe("12345678");
  });

  it("multi-step login: current-password and one-time-code steps never open password generator", () => {
    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <form id="step-password">
        <h2>Sign in</h2>
        <input id="email" name="email" type="hidden" autocomplete="username" value="alice@example.com" />
        <input id="pwd" name="password" type="password" autocomplete="current-password" />
        <button type="submit">Continue</button>
      </form>
    </body></html>`);
    const pwd = document.querySelector("#pwd") as HTMLInputElement;
    Object.defineProperty(pwd, "getClientRects", {
      value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
    });
    const pwdFormType = detectFormTypeForInput(pwd);
    expect(pwdFormType).toBe("login");
    expect(shouldOpenPasswordGenerator(pwdFormType, "password", pwd)).toBe(false);
    expect(shouldOpenPasswordGenerator("register", "password", pwd)).toBe(false);

    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <form id="step-otp">
        <h2>Two-step verification</h2>
        <input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" />
        <button type="submit">Verify</button>
      </form>
    </body></html>`);
    const code = document.querySelector("#code") as HTMLInputElement;
    Object.defineProperty(code, "getClientRects", {
      value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
    });
    const otpFormType = detectFormTypeForInput(code);
    expect(resolveAutofillKindForElement(code)).toBe("otp");
    expect(shouldOpenPasswordGenerator(otpFormType, "otp", code)).toBe(false);
    expect(shouldOpenPasswordGenerator("register", "otp", code)).toBe(false);
  });

  it("change-password: current-password does not open generator; new/confirm do", () => {
    loadHtmlIntoDocument(
      readFileSync(path.join(FIXTURES_DIR, "change-password-roles.html"), "utf8"),
    );
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    const current = document.querySelector("#current") as HTMLInputElement;
    const neo = document.querySelector("#neo") as HTMLInputElement;
    const confirm = document.querySelector("#confirm") as HTMLInputElement;
    const formType = detectFormTypeForInput(current);
    expect(formType).toBe("register");
    expect(shouldOpenPasswordGenerator(formType, "password", current)).toBe(false);
    expect(shouldOpenPasswordGenerator(formType, "password", neo)).toBe(true);
    expect(shouldOpenPasswordGenerator(formType, "password", confirm)).toBe(true);
  });

  it("change-password: current-password offers and fills saved logins only", () => {
    loadHtmlIntoDocument(
      readFileSync(path.join(FIXTURES_DIR, "change-password-roles.html"), "utf8"),
    );
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    const current = document.querySelector("#current") as HTMLInputElement;
    const neo = document.querySelector("#neo") as HTMLInputElement;
    const confirm = document.querySelector("#confirm") as HTMLInputElement;
    const formType = detectFormTypeForInput(current);
    expect(formType).toBe("register");
    // Vault query must remap to login so saved logins are offered (not empty / generator).
    expect(resolveAutofillQueryFormType(formType, current)).toBe("login");
    expect(resolveAutofillQueryFormType(formType, neo)).toBe("register");
    expect(
      categoriesAllowedForFormType("register", "password", { passwordRole: "current" }),
    ).toEqual(["login"]);
    // Selecting a login fills current only — new/confirm stay empty for the generator.
    fillLoginForm(
      document,
      { username: "alice", password: "saved-login-pass" },
      { forceFill: current, currentPasswordOnly: true },
    );
    expect(current.value).toBe("saved-login-pass");
    expect(neo.value).toBe("");
    expect(confirm.value).toBe("");

    // Security: even without currentPasswordOnly, vault password must not land in new/confirm.
    current.value = "";
    neo.value = "";
    confirm.value = "";
    fillLoginForm(document, { username: "alice", password: "saved-login-pass" }, { forceFill: current });
    expect(current.value).toBe("saved-login-pass");
    expect(neo.value).toBe("");
    expect(confirm.value).toBe("");
  });

  function attachOpenShadowLogin(): {
    host: HTMLElement;
    user: HTMLInputElement;
    pass: HTMLInputElement;
  } {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "shadow-login.html"), "utf8"));
    // Re-run shadow attach for jsdom (inline script may not execute on document.write).
    const host = document.getElementById("host");
    expect(host).toBeTruthy();
    if (host && !host.shadowRoot) {
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = `
        <form id="shadow-login">
          <input id="su" name="username" type="text" autocomplete="username" />
          <input id="sp" name="password" type="password" autocomplete="current-password" />
          <button type="submit">Sign in</button>
        </form>`;
      root.querySelector("form")?.addEventListener("submit", (event) => event.preventDefault());
    }
    const inputs = queryAutofillInputs(document);
    for (const el of inputs) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    const fields = findLoginFields(document);
    const user = fields.username.find((el) => el.id === "su");
    const pass = fields.password.find((el) => el.id === "sp");
    expect(user).toBeTruthy();
    expect(pass).toBeTruthy();
    return { host: host as HTMLElement, user: user!, pass: pass! };
  }

  it("open shadow login is discovered and resolves login kinds for overlay/fill", () => {
    const { host, user, pass } = attachOpenShadowLogin();
    expect(resolveAutofillKindForElement(user)).toBe("username");
    expect(resolveAutofillKindForElement(pass)).toBe("password");
    // Shadow nodes are connected but not document.contains — overlay must use isConnected.
    expect(user.isConnected).toBe(true);
    expect(document.contains(user)).toBe(false);
    // Fill must resolve the open shadow root (same tree as the detector), not light DOM.
    const fillRoot = resolveAutofillFillRoot(user, document);
    expect(fillRoot).toBe(host.shadowRoot);
    expect(document.querySelector("#su")).toBeNull();
    expect(document.querySelector("#sp")).toBeNull();
    const events: string[] = [];
    for (const el of [user, pass]) {
      el.addEventListener("input", () => events.push(`${el.id}:input`));
      el.addEventListener("change", () => events.push(`${el.id}:change`));
    }
    fillLoginForm(fillRoot, { username: "shadow-user", password: "shadow-pass" }, {
      forceFill: user,
    });
    expect(user.value).toBe("shadow-user");
    expect(pass.value).toBe("shadow-pass");
    expect(events).toEqual(
      expect.arrayContaining(["su:input", "su:change", "sp:input", "sp:change"]),
    );
  });

  it("open shadow fill writes both fields when starting from document root + forceFill", () => {
    // Simulates content-script path when ShadowRoot instanceof fails and fill falls back
    // to document — query must still traverse the open shadow, and forceFill keeps refs.
    const { user, pass } = attachOpenShadowLogin();
    expect(document.querySelector("#su")).toBeNull();
    fillLoginForm(
      document,
      { username: "doc-root-user", password: "doc-root-pass" },
      { forceFill: user, onlyEmpty: true },
    );
    expect(user.value).toBe("doc-root-user");
    expect(pass.value).toBe("doc-root-pass");
  });

  it("security: hidden password is not filled; OTP does not receive password", () => {
    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <form id="login">
        <input id="user" name="username" type="text" autocomplete="username" />
        <input id="hidden-pass" name="password" type="hidden" value="" />
        <input id="otp" name="otp" type="text" autocomplete="one-time-code" inputmode="numeric" />
      </form>
    </body></html>`);
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () =>
          (el as HTMLInputElement).type === "hidden"
            ? []
            : [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    fillLoginForm(document, {
      username: "alice",
      password: "secret-password",
      totp: "123456",
    });
    expect((document.querySelector("#hidden-pass") as HTMLInputElement).value).toBe("");
    expect((document.querySelector("#otp") as HTMLInputElement).value).toBe("123456");
    expect((document.querySelector("#otp") as HTMLInputElement).value).not.toBe("secret-password");
  });

  it("loyalty-en: classifies loyalty kinds (not personal_data/identity) and fills all fields", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "loyalty-en.html"), "utf8"));
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    const member = document.querySelector("#member") as HTMLInputElement;
    const program = document.querySelector("#program") as HTMLInputElement;
    const barcode = document.querySelector("#barcode") as HTMLInputElement;
    const expiry = document.querySelector("#expiry") as HTMLInputElement;
    expect(classifyAutofillInput(collectInputHints(member))).toBe("loyalty-card-number");
    expect(classifyAutofillInput(collectInputHints(program))).toBe("loyalty-provider");
    expect(classifyAutofillInput(collectInputHints(barcode))).toBe("loyalty-barcode");
    expect(classifyAutofillInput(collectInputHints(expiry))).toBe("loyalty-expiry");
    expect(detectFormTypeForInput(member)).not.toBe("identity");
    expect(detectFormTypeForInput(member)).not.toBe("search");
    expect(categoriesAllowedForFormType("identity", "loyalty-card-number")).toEqual([
      "loyalty_card",
    ]);
    expect(categoriesAllowedForFormType("login", "loyalty-provider")).toEqual(["loyalty_card"]);
    expect(categoriesAllowedForFormType("unknown", "loyalty-card-number")).toEqual([
      "loyalty_card",
    ]);
    expect(predictVisibleRoles()).toEqual([]);
    const filled = fillAutofillValues(document, {
      "loyalty-provider": "Miles&More",
      "loyalty-card-number": "99887766",
      "loyalty-barcode": "BC-42",
      "loyalty-expiry": "2028-12-31",
    });
    expect(filled).toBe(4);
    expect(program.value).toBe("Miles&More");
    expect(member.value).toBe("99887766");
    expect(barcode.value).toBe("BC-42");
    expect(expiry.value).toBe("2028-12-31");
  });

  it("loyalty-ru: Russian labels classify, are overlay targets, and fill all fields", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "loyalty-ru.html"), "utf8"));
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    const program = document.querySelector("#program") as HTMLInputElement;
    const member = document.querySelector("#member") as HTMLInputElement;
    const barcode = document.querySelector("#barcode") as HTMLInputElement;
    const expiry = document.querySelector("#expiry") as HTMLInputElement;
    expect(classifyAutofillInput(collectInputHints(program))).toBe("loyalty-provider");
    expect(classifyAutofillInput(collectInputHints(member))).toBe("loyalty-card-number");
    expect(classifyAutofillInput(collectInputHints(barcode))).toBe("loyalty-barcode");
    expect(classifyAutofillInput(collectInputHints(expiry))).toBe("loyalty-expiry");
    expect(resolveAutofillKindForElement(member)).toBe("loyalty-card-number");
    expect(detectFormTypeForInput(member)).not.toBe("search");
    expect(detectFormTypeForInput(member)).not.toBe("identity");
    const filled = fillAutofillValues(document, {
      "loyalty-provider": "Аэрофлот Бонус",
      "loyalty-card-number": "55443322",
      "loyalty-barcode": "QR-99",
      "loyalty-expiry": "2029-01-01",
    });
    expect(filled).toBe(4);
    expect(program.value).toBe("Аэрофлот Бонус");
    expect(member.value).toBe("55443322");
    expect(barcode.value).toBe("QR-99");
    expect(expiry.value).toBe("2029-01-01");
  });

  it("travel-booking: PNR / carrier / flight / from / to classify even with Search booking CTA", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "travel-booking.html"), "utf8"));
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    const pnr = document.querySelector("#pnr") as HTMLInputElement;
    const carrier = document.querySelector("#carrier") as HTMLInputElement;
    const flight = document.querySelector("#flight") as HTMLInputElement;
    const from = document.querySelector("#from") as HTMLInputElement;
    const to = document.querySelector("#to") as HTMLInputElement;
    expect(resolveAutofillKindForElement(pnr)).toBe("travel-booking-reference");
    expect(resolveAutofillKindForElement(carrier)).toBe("travel-carrier");
    expect(resolveAutofillKindForElement(flight)).toBe("travel-trip-number");
    expect(resolveAutofillKindForElement(from)).toBe("travel-from");
    expect(resolveAutofillKindForElement(to)).toBe("travel-to");
    expect(detectFormTypeForInput(pnr)).not.toBe("search");
    expect(categoriesAllowedForFormType("unknown", "travel-booking-reference")).toEqual([
      "travel_booking",
    ]);
    const filled = fillAutofillValues(document, {
      "travel-booking-reference": "PNR42X",
      "travel-carrier": "S7 Airlines",
    });
    expect(filled).toBe(2);
    expect(pnr.value).toBe("PNR42X");
    expect(carrier.value).toBe("S7 Airlines");
  });

  it("vehicle-plate: License plate and valid-until fill from vehicle semantic map", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "vehicle-plate.html"), "utf8"));
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    const plate = document.querySelector("#plate") as HTMLInputElement;
    const until = document.querySelector("#until") as HTMLInputElement;
    expect(classifyAutofillInput(collectInputHints(plate))).toBe("vehicle-plate");
    expect(classifyAutofillInput(collectInputHints(document.querySelector("#make") as HTMLInputElement))).toBe(
      "vehicle-make-model",
    );
    expect(classifyAutofillInput(collectInputHints(document.querySelector("#vin") as HTMLInputElement))).toBe(
      "vehicle-vin",
    );
    expect(classifyAutofillInput(collectInputHints(until))).toBe("vehicle-insurance-valid-until");
    const filled = fillAutofillValues(document, {
      "vehicle-plate": "A123BC77",
      "vehicle-make-model": "Toyota Camry",
      "vehicle-vin": "JTDBR32E720123456",
      "vehicle-inspection-due": "2027-01-01",
      "vehicle-insurer": "Ingospakh",
      "vehicle-insurance-policy-number": "POL-1",
      "vehicle-insurance-valid-until": "2027-06-01",
    });
    expect(filled).toBe(7);
    expect(plate.value).toBe("A123BC77");
    expect((document.querySelector("#make") as HTMLInputElement).value).toBe("Toyota Camry");
    expect((document.querySelector("#vin") as HTMLInputElement).value).toBe("JTDBR32E720123456");
    expect(until.value).toBe("2027-06-01");
  });

  it("payment checkout keeps card number and expiry as credit_card (not loyalty)", () => {
    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <h2>Payment</h2>
      <form id="pay">
        <label for="cn">Card number</label>
        <input id="cn" name="card_number" type="text" />
        <label for="ce">Expiry date</label>
        <input id="ce" name="expiry" type="text" />
        <label for="cv">CVC</label>
        <input id="cv" name="cvc" type="text" />
      </form>
    </body></html>`);
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    expect(classifyAutofillInput(collectInputHints(document.querySelector("#cn") as HTMLInputElement))).toBe(
      "cc-number",
    );
    expect(classifyAutofillInput(collectInputHints(document.querySelector("#ce") as HTMLInputElement))).toBe(
      "cc-exp",
    );
    expect(classifyAutofillInput(collectInputHints(document.querySelector("#cv") as HTMLInputElement))).toBe(
      "cc-csc",
    );
  });

  it("off-screen password trap stays login (shared visibility with fill)", () => {
    loadHtmlIntoDocument(
      readFileSync(path.join(FIXTURES_DIR, "offscreen-password-trap.html"), "utf8"),
    );
    const user = document.querySelector("#user") as HTMLInputElement;
    const trap = document.querySelector("#trap") as HTMLInputElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    stubOnScreenInput(user, 0, 0);
    stubOffScreenInput(trap);
    stubOnScreenInput(pass, 40, 0);

    expect(isElementVisiblyFillable(trap)).toBe(false);
    expect(isElementVisiblyFillable(pass)).toBe(true);

    const formType = detectFormTypeForInput(user);
    expect(formType).toBe("login");
    expect(categoriesAllowedForFormType(formType, "username")).toEqual(["login"]);

    const signals = collectAutofillFormSignals(document.querySelector("#login") as HTMLFormElement);
    expect(signals.passwordFields).toHaveLength(1);
    expect(signals.hasConfirmPassword).toBe(false);
    expect(detectAutofillFormType(signals)).toBe("login");

    fillLoginForm(
      document.querySelector("#login") as HTMLFormElement,
      { username: "alice", password: "saved-login-pass" },
      { forceFill: user },
    );
    expect(user.value).toBe("alice");
    expect(pass.value).toBe("saved-login-pass");
    expect(trap.value).toBe("");
  });

  it("opacity:0 and aria-hidden password traps still classify as login", () => {
    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <h1>Sign in</h1>
      <form id="login">
        <input id="user" name="username" type="text" autocomplete="username" />
        <input id="opacity-trap" name="op" type="password" autocomplete="current-password" style="opacity:0" />
        <input id="aria-trap" name="aria" type="password" autocomplete="current-password" aria-hidden="true" />
        <input id="pass" name="password" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>
    </body></html>`);
    const user = document.querySelector("#user") as HTMLInputElement;
    const opacityTrap = document.querySelector("#opacity-trap") as HTMLInputElement;
    const ariaTrap = document.querySelector("#aria-trap") as HTMLInputElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    for (const el of [user, opacityTrap, ariaTrap, pass]) {
      stubOnScreenInput(el);
    }
    // opacity:0 / aria-hidden are rejected even with on-screen geometry.
    expect(isElementVisiblyFillable(opacityTrap)).toBe(false);
    expect(isElementVisiblyFillable(ariaTrap)).toBe(false);
    expect(detectFormTypeForInput(user)).toBe("login");
    fillLoginForm(document.querySelector("#login") as HTMLFormElement, {
      username: "bob",
      password: "pw-bob",
    }, { forceFill: user });
    expect(user.value).toBe("bob");
    expect(pass.value).toBe("pw-bob");
    expect(opacityTrap.value).toBe("");
    expect(ariaTrap.value).toBe("");
  });

  it("nested form: pairs orphan password with username; leaves search empty", () => {
    loadHtmlIntoDocument(
      readFileSync(path.join(FIXTURES_DIR, "nested-form-login.html"), "utf8"),
    );
    const user = document.querySelector("#user") as HTMLInputElement;
    const query = document.querySelector("#q") as HTMLInputElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    expect(user.form?.id).toBe("outer");
    expect(query.form?.id).toBe("outer");
    expect(pass.form).toBeNull();

    for (const el of [user, query, pass]) {
      stubOnScreenInput(el);
    }

    const groups = extractAutofillFieldGroups(document);
    const outer = groups.find((g) => g.form?.id === "outer");
    expect(outer).toBeTruthy();
    expect(outer!.inputs.map((el) => el.id).sort()).toEqual(["pass", "q", "user"]);
    expect(resolveLogicalAutofillInputs(user).map((el) => el.id).sort()).toEqual([
      "pass",
      "q",
      "user",
    ]);

    expect(detectFormTypeForInput(user)).toBe("login");
    expect(categoriesAllowedForFormType("login", "username")).toEqual(["login"]);

    // Fill from the username icon path (form-scoped root + forceFill username).
    fillLoginForm(user.form as HTMLFormElement, {
      username: "nested-alice",
      password: "nested-secret",
    }, { forceFill: user });
    expect(user.value).toBe("nested-alice");
    expect(pass.value).toBe("nested-secret");
    expect(query.value).toBe("");

    // Reset and fill starting from the orphan password — both fields still pair.
    user.value = "";
    pass.value = "";
    fillLoginForm(document, {
      username: "nested-bob",
      password: "nested-pass-2",
    }, { forceFill: pass });
    expect(user.value).toBe("nested-bob");
    expect(pass.value).toBe("nested-pass-2");
    expect(query.value).toBe("");
  });

  it("security: foreign-origin fill refused without credential↔frame match", async () => {
    const { assertFrameFillAllowed, isForeignOriginFrame } = await import(
      "../src/lib/autofillDomLayers.ts"
    );
    const realView = document.defaultView!;
    const foreign = new Proxy(realView, {
      get(target, prop, receiver) {
        if (prop === "top") {
          return { location: { origin: "https://top.example" } };
        }
        if (prop === "location") {
          return { origin: "https://other.example" };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as unknown as Window;
    expect(isForeignOriginFrame(foreign)).toBe(true);
    expect(assertFrameFillAllowed(foreign)).toBe(false);
    expect(assertFrameFillAllowed(foreign, { credentialMatchedToFrameOrigin: true })).toBe(true);

    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <input id="user" type="text" autocomplete="username" />
      <input id="pass" type="password" autocomplete="current-password" />
    </body></html>`);
    for (const el of Array.from(document.querySelectorAll("input"))) {
      Object.defineProperty(el, "getClientRects", {
        value: () => [{ width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 }],
      });
    }
    // Patch document.defaultView to look foreign — always restore afterward.
    Object.defineProperty(document, "defaultView", {
      configurable: true,
      value: foreign,
    });
    try {
      fillLoginForm(document, { username: "alice", password: "secret" });
      expect((document.querySelector("#user") as HTMLInputElement).value).toBe("");
      expect((document.querySelector("#pass") as HTMLInputElement).value).toBe("");

      // Allowed only when caller matched credentials to the frame origin (not top).
      fillLoginForm(
        document,
        { username: "alice", password: "secret" },
        { credentialMatchedToFrameOrigin: true },
      );
      expect((document.querySelector("#user") as HTMLInputElement).value).toBe("alice");
      expect((document.querySelector("#pass") as HTMLInputElement).value).toBe("secret");
    } finally {
      Object.defineProperty(document, "defaultView", {
        configurable: true,
        value: realView,
      });
    }
  });

  it("multi-step SPA: identifier step then password step (same origin)", () => {
    // Inline HTML avoids jsdom executing the fixture's SPA script tag.
    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <h1>Sign in</h1>
      <div id="step-root">
        <form id="step1">
          <label for="user">Email or username</label>
          <input id="user" name="username" type="text" autocomplete="username" />
          <button id="next" type="button">Next</button>
        </form>
      </div>
    </body></html>`);
    const user = document.querySelector("#user") as HTMLInputElement;
    stubOnScreenInput(user);
    expect(detectFormTypeForInput(user)).toBe("login");
    expect(resolveAutofillKindForElement(user)).toBe("username");

    // Simulate the SPA advancing to the password step (same origin, no reload).
    const root = document.getElementById("step-root")!;
    root.innerHTML = `
      <form id="step2">
        <h2>Sign in</h2>
        <input id="email" name="email" type="hidden" autocomplete="username" value="alice@example.com" />
        <label for="pass">Password</label>
        <input id="pass" name="password" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>`;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    stubOnScreenInput(pass);
    expect(resolveAutofillKindForElement(pass)).toBe("password");
    expect(detectFormTypeForInput(pass)).toBe("login");
    fillLoginForm(document, { username: "", password: "step2-secret" }, { forceFill: pass });
    expect(pass.value).toBe("step2-secret");
  });

  it("same-origin iframe login frame fixture classifies login fields", () => {
    loadHtmlIntoDocument(readFileSync(path.join(FIXTURES_DIR, "iframe-login-frame.html"), "utf8"));
    const user = document.querySelector("#user") as HTMLInputElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    stubOnScreenInput(user);
    stubOnScreenInput(pass);
    expect(detectFormTypeForInput(user)).toBe("login");
    fillLoginForm(document, { username: "frame-user", password: "frame-pass" }, { forceFill: user });
    expect(user.value).toBe("frame-user");
    expect(pass.value).toBe("frame-pass");
  });

  it("hidden password traps are not multi-step continue targets", async () => {
    const { shouldContinueMultiStepFillOnFocus } = await import(
      "../src/lib/loginFormFields.ts"
    );
    loadHtmlIntoDocument(
      readFileSync(path.join(FIXTURES_DIR, "multi-step-hidden-trap.html"), "utf8"),
    );
    const user = document.querySelector("#user") as HTMLInputElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    const traps = [
      document.querySelector("#trap-opacity"),
      document.querySelector("#trap-offscreen"),
      document.querySelector("#trap-zero"),
      document.querySelector("#trap-aria"),
      document.querySelector("#trap-clipped"),
      document.querySelector("#trap-sliver"),
    ] as HTMLInputElement[];
    stubOnScreenInput(user);
    stubOnScreenInput(pass);
    // Match real trap geometry / opacity / aria for visibility checks.
    stubOffScreenInput(traps[1]!);
    Object.defineProperty(traps[2]!, "getClientRects", {
      configurable: true,
      value: () => [{ width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 }],
    });
    // Ancestor height:0 overflow:hidden — child still reports a normal client rect.
    const clipped = traps[4]!;
    Object.defineProperty(clipped, "getClientRects", {
      configurable: true,
      value: () => [{ width: 160, height: 24, top: 40, left: 20, bottom: 64, right: 180 }],
    });
    const clipWrap = document.querySelector("#trap-clip-wrap") as HTMLElement;
    Object.defineProperty(clipWrap, "getBoundingClientRect", {
      configurable: true,
      value: () =>
        ({ width: 200, height: 0, top: 0, left: 0, bottom: 0, right: 200, x: 0, y: 0, toJSON() {} }) as DOMRect,
    });
    // Ancestor height:1px overflow:hidden — only a 260×1 sliver of the input is visible.
    const sliver = traps[5]!;
    Object.defineProperty(sliver, "getClientRects", {
      configurable: true,
      value: () => [{ width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 }],
    });
    const sliverWrap = document.querySelector("#trap-sliver-wrap") as HTMLElement;
    Object.defineProperty(sliverWrap, "getBoundingClientRect", {
      configurable: true,
      value: () =>
        ({ width: 260, height: 1, top: 0, left: 0, bottom: 1, right: 260, x: 0, y: 0, toJSON() {} }) as DOMRect,
    });
    for (const trap of traps) {
      expect(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true })).toBe(false);
      expect(isElementVisiblyFillable(trap, { allowReadonly: true })).toBe(false);
    }
    expect(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true })).toBe(true);
  });

  it("Shopify-like sole new-password login still receives vault password", () => {
    loadHtmlIntoDocument(`<!DOCTYPE html><html><body>
      <h1>Sign in</h1>
      <form id="login">
        <input id="user" name="username" type="text" autocomplete="username" />
        <input id="pass" name="password" type="password" autocomplete="new-password" />
        <a href="/forgot">Forgot password</a>
        <button type="submit">Sign in</button>
      </form>
    </body></html>`);
    const user = document.querySelector("#user") as HTMLInputElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    stubOnScreenInput(user);
    stubOnScreenInput(pass);
    expect(detectFormTypeForInput(user)).toBe("login");
    fillLoginForm(document, { username: "shop", password: "vault-pass" }, { forceFill: user });
    expect(user.value).toBe("shop");
    expect(pass.value).toBe("vault-pass");
  });
});

describe("optional local cache smoke", () => {
  it("evaluates a cached page when present (skipped if cache empty)", () => {
    if (!existsSync(CACHE_DIR)) {
      return;
    }
    // Prefer wikipedia cache if present from local capture.
    const candidates = [
      "en.wikipedia.org__461a7208",
      "ru.wikipedia.org__3f2d0b8a",
    ];
    let htmlPath: string | null = null;
    for (const id of candidates) {
      const candidate = path.join(CACHE_DIR, id, "page.html");
      if (existsSync(candidate)) {
        htmlPath = candidate;
        break;
      }
    }
    if (!htmlPath) {
      // Cache may exist for other domains only — still OK.
      expect(true).toBe(true);
      return;
    }
    loadHtmlIntoDocument(readFileSync(htmlPath, "utf8"));
    const roles = predictVisibleRoles();
    expect(roles).toContain("username");
    expect(roles).toContain("password");
  });
});
