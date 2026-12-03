import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  GIVEN_NAME,
  PERSON_FULL_NAME_STRONG,
  SEX_HINT,
  TEL_HINT,
  SEARCH_HINT,
  HOUSE,
  BANK_NAME,
} from "./autofillDictionaries.ts";
import { classifyAutofillInput } from "./autofillFieldClassify.ts";

describe("Unicode-aware dictionary boundaries (Cyrillic)", () => {
  it("matches Cyrillic TEL / SEX / GIVEN / FIO labels", () => {
    assert.equal(TEL_HINT.test("Телефон"), true);
    assert.equal(TEL_HINT.test("мобильный"), true);
    assert.equal(SEX_HINT.test("пол"), true);
    assert.equal(SEX_HINT.test("Пол"), true);
    assert.equal(GIVEN_NAME.test("Имя"), true);
    assert.equal(PERSON_FULL_NAME_STRONG.test("ФИО"), true);
    assert.equal(PERSON_FULL_NAME_STRONG.test("полное имя"), true);
    assert.equal(SEARCH_HINT.test("поиск"), true);
    assert.equal(HOUSE.test("дом"), true);
    assert.equal(BANK_NAME.test("банк"), true);
  });

  it("classifies English First name / Last name labels as part kinds", () => {
    assert.equal(classifyAutofillInput({ type: "text", labelText: "First name" }), "given-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Last name" }), "family-name");
    assert.equal(GIVEN_NAME.test("First name"), true);
  });

  it("classifies Cyrillic phone / sex / given-name fields", () => {
    assert.equal(
      classifyAutofillInput({ type: "text", labelText: "Телефон" }),
      "tel",
    );
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Пол" }), "sex");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Имя" }), "given-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "ФИО" }), "name");
  });

  it("does not treat имя пользователя as given-name", () => {
    assert.equal(
      classifyAutofillInput({ type: "text", labelText: "Имя пользователя" }),
      "username",
    );
  });
});
