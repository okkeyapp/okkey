import { afterEach, describe, expect, it } from "vitest";

import { selectorForInput } from "./src/predict.ts";

function makeInput(attrs: Record<string, string>): HTMLInputElement {
  const el = document.createElement("input");
  el.setAttribute("type", "text");
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, value);
  }
  document.body.appendChild(el);
  return el;
}

describe("selectorForInput", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps the same selector format for ordinary name and autocomplete values", () => {
    const byName = makeInput({ name: "username" });
    expect(selectorForInput(byName)).toBe('input[type="text"][name="username"]');

    document.body.innerHTML = "";
    const byAutocomplete = makeInput({ autocomplete: "current-password" });
    expect(selectorForInput(byAutocomplete)).toBe(
      'input[type="text"][autocomplete="current-password"]',
    );
  });

  it.each([
    ["backslash", 'a\\b'],
    ["double quote", 'a"b'],
    ["brackets", "user[0][name]"],
    ["space", "first name"],
    ["leading digit", "1field"],
  ])("builds a valid selector that matches exactly the input for a %s in name", (_label, name) => {
    makeInput({ name: "other" });
    const el = makeInput({ name });
    const selector = selectorForInput(el);

    expect(() => document.querySelector(selector)).not.toThrow();
    expect(document.querySelector(selector)).toBe(el);
    expect(document.querySelectorAll(selector)).toHaveLength(1);
  });

  it.each([
    ["backslash", "new\\password"],
    ["double quote", 'say "hi"'],
    ["brackets", "code[1]"],
  ])("builds a valid selector that matches exactly the input for a %s in autocomplete", (_label, ac) => {
    const el = makeInput({ autocomplete: ac });
    const selector = selectorForInput(el);

    expect(() => document.querySelector(selector)).not.toThrow();
    expect(document.querySelector(selector)).toBe(el);
    expect(document.querySelectorAll(selector)).toHaveLength(1);
  });
});
