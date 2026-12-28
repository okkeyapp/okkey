import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  classifyAutofillInput,
  classifyLoginInput,
  isTechnicalAddressField,
  isTechnicalNameField,
  type AutofillInputHints,
} from "./autofillFieldClassify.ts";

const PERSON_IDENTITY_KINDS = new Set([
  "name",
  "given-name",
  "family-name",
  "additional-name",
  "address",
  "street-address",
  "address-house",
  "address-apartment",
  "address-level1",
  "address-level2",
  "postal-code",
]);

function assertNotPersonIdentity(hints: AutofillInputHints, label: string): void {
  const kind = classifyAutofillInput(hints);
  assert.ok(
    !kind || !PERSON_IDENTITY_KINDS.has(kind),
    `${label}: expected no personal-data kind, got ${kind}`,
  );
}

describe("technical *name fields are not person names (EN)", () => {
  const labels = [
    "Canonical name",
    "Hostname",
    "Host name",
    "Domain name",
    "Subdomain name",
    "Server name",
    "Record name",
    "Zone name",
    "Bucket name",
    "Project name",
    "Branch name",
    "File name",
    "Cluster name",
    "Key name",
    "Container name",
    "Table name",
    "Secret name",
    "Namespace name",
    "Repository name",
  ];

  for (const labelText of labels) {
    it(`label «${labelText}» is not a person name`, () => {
      assertNotPersonIdentity({ type: "text", labelText }, labelText);
      assert.equal(isTechnicalNameField(labelText), true);
    });
  }

  // Standalone «CNAME» / «Subdomain» have no «name» token and never reach the person-name
  // path; they must simply stay unclassified (not personal data).
  it("bare CNAME / Subdomain labels classify as nothing", () => {
    assert.equal(classifyAutofillInput({ type: "text", labelText: "CNAME" }), null);
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Subdomain" }), null);
  });

  it("DNS form: Subdomain + Canonical name stay out of personal data", () => {
    assertNotPersonIdentity({ type: "text", labelText: "Subdomain" }, "Subdomain");
    assertNotPersonIdentity({ type: "text", labelText: "Canonical name" }, "Canonical name");
    assertNotPersonIdentity({ type: "text", name: "canonical_name" }, "canonical_name");
    assertNotPersonIdentity({ type: "text", id: "cname" }, "cname");
    assertNotPersonIdentity({ type: "text", name: "cname_name" }, "cname_name");
  });

  it("attribute forms: name=bucket_name / id=zoneName / placeholder", () => {
    assertNotPersonIdentity({ type: "text", name: "bucket_name" }, "bucket_name");
    assertNotPersonIdentity({ type: "text", id: "zoneName" }, "zoneName");
    assertNotPersonIdentity({ type: "text", name: "name", placeholder: "Bucket name" }, "placeholder bucket");
    assertNotPersonIdentity({ type: "text", name: "name", ariaLabel: "Canonical name" }, "aria canonical");
    assertNotPersonIdentity({ type: "text", name: "name", labelText: "Hostname" }, "name=name hostname");
  });

  it("cloud filter «Bucket name» does not classify as person name", () => {
    assertNotPersonIdentity({ type: "text", labelText: "Bucket name" }, "Bucket name");
  });

  it("the CNAME-style record name cannot leak into login username", () => {
    assert.notEqual(classifyLoginInput({ type: "text", labelText: "Canonical name" }), "username");
  });
});

describe("technical *name fields are not person names (RU)", () => {
  const labels = [
    "Имя бакета",
    "имя хоста",
    "имя домена",
    "имя файла",
    "имя сервера",
    "имя проекта",
    "имя ветки",
    "имя ключа",
    "имя записи",
    "имя зоны",
    "имя кластера",
    "каноническое имя",
    "название бакета",
    "название хоста",
    "название домена",
    "название файла",
    "название сервера",
  ];

  for (const labelText of labels) {
    it(`label «${labelText}» is not a person name`, () => {
      assertNotPersonIdentity({ type: "text", labelText }, labelText);
    });
  }

  it("«Имя бакета» filter in a cloud console no longer suggests personal data", () => {
    assert.notEqual(
      classifyAutofillInput({ type: "text", labelText: "Имя бакета" }),
      "given-name",
    );
    assert.equal(isTechnicalNameField("Имя бакета"), true);
  });

  it("inflected forms stay technical", () => {
    assertNotPersonIdentity({ type: "text", labelText: "Имя хоста сервера" }, "хоста сервера");
    assertNotPersonIdentity({ type: "text", labelText: "Имени домена" }, "Имени домена");
    assertNotPersonIdentity({ type: "text", labelText: "Названия проекта" }, "Названия проекта");
  });
});

describe("technical *address fields are not postal addresses (EN)", () => {
  const labels = [
    "IP Address",
    "IPv4 address",
    "IPv6 address",
    "MAC address",
    "Server address",
    "Host address",
    "Wallet address",
    "Network address",
    "DNS address",
    "Gateway address",
    "BTC address",
    "ETH address",
  ];

  for (const labelText of labels) {
    it(`label «${labelText}» is not a postal address`, () => {
      assertNotPersonIdentity({ type: "text", labelText }, labelText);
      assert.equal(isTechnicalAddressField(labelText), true);
    });
  }

  it("DNS A record form: Subdomain + IP Address stay out of postal data", () => {
    assertNotPersonIdentity({ type: "text", labelText: "IP Address" }, "IP Address");
    assertNotPersonIdentity({ type: "text", labelText: "Subdomain" }, "Subdomain");
    assert.notEqual(classifyAutofillInput({ type: "text", labelText: "IP Address" }), "address");
  });

  it("attribute forms: name=ip_address / id=ipAddress / placeholder / aria-label", () => {
    assertNotPersonIdentity({ type: "text", name: "ip_address" }, "ip_address");
    assertNotPersonIdentity({ type: "text", id: "ipAddress" }, "ipAddress");
    assertNotPersonIdentity({ type: "text", name: "address", placeholder: "IP address" }, "placeholder IP");
    assertNotPersonIdentity({ type: "text", name: "address", ariaLabel: "MAC address" }, "aria MAC");
    assertNotPersonIdentity({ type: "text", id: "mac-address" }, "mac-address");
    assertNotPersonIdentity({ type: "text", name: "walletAddress" }, "walletAddress");
  });
});

describe("technical *address fields are not postal addresses (RU)", () => {
  const labels = [
    "IP-адрес",
    "IP адрес",
    "MAC-адрес",
    "адрес сервера",
    "адрес хоста",
    "адрес кошелька",
    "сетевой адрес",
    "адрес шлюза",
  ];

  for (const labelText of labels) {
    it(`label «${labelText}» is not a postal address`, () => {
      assertNotPersonIdentity({ type: "text", labelText }, labelText);
    });
  }
});

describe("real person-name fields keep working", () => {
  it("English full / first / last / bare Name labels", () => {
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Full name" }), "name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Name" }), "name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "First name" }), "given-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Last name" }), "family-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Middle name" }), "additional-name");
    assert.equal(classifyAutofillInput({ type: "text", name: "name" }), "name");
    // «Client name» usually names a person; it must stay a person-name field.
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Client name" }), "name");
  });

  it("autocomplete tokens keep working", () => {
    assert.equal(classifyAutofillInput({ type: "text", autocomplete: "name" }), "name");
    assert.equal(classifyAutofillInput({ type: "text", autocomplete: "given-name" }), "given-name");
    assert.equal(classifyAutofillInput({ type: "text", autocomplete: "family-name" }), "family-name");
    assert.equal(classifyAutofillInput({ type: "text", autocomplete: "street-address" }), "street-address");
  });

  it("Russian ФИО / Имя / Фамилия / Отчество labels", () => {
    assert.equal(classifyAutofillInput({ type: "text", labelText: "ФИО" }), "name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Имя" }), "given-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Фамилия" }), "family-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Отчество" }), "additional-name");
  });

  it("English and Russian postal-address labels keep working", () => {
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Address" }), "address");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Street address" }), "street-address");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Адрес" }), "address");
    assert.equal(classifyAutofillInput({ type: "text", autocomplete: "address-line1" }), "street-address");
    assert.equal(classifyAutofillInput({ type: "text", name: "address" }), "address");
  });
});

const TECHNICAL_RU_LABELS = [
  "Имя бакета",
  "имя хоста",
  "имя домена",
  "имя файла",
  "имя сервера",
  "имя проекта",
  "имя ветки",
  "имя ключа",
  "каноническое имя",
];

function assertNotPersonalData(hints: AutofillInputHints, label: string): void {
  assertNotPersonIdentity(hints, label);
  const kind = classifyAutofillInput(hints);
  assert.notEqual(kind, "organization-title", label);
  assert.notEqual(kind, "organization", label);
}

describe("technical fields with title-bearing identifiers are not personal data", () => {
  it("label «Имя бакета» + name=bucket_title (hints as collected from the DOM)", () => {
    assertNotPersonalData(
      { type: "text", name: "bucket_title", labelText: "Имя бакета " },
      "bucket_title",
    );
  });

  it("English «bucket name» with title-bearing identifiers", () => {
    for (const name of ["bucket_title", "bucket-title", "project_title"]) {
      assertNotPersonalData({ type: "text", name, labelText: "bucket name" }, name);
    }
  });

  for (const text of TECHNICAL_RU_LABELS) {
    it(`«${text}» as label / placeholder / aria-label`, () => {
      for (const hints of [
        { type: "text", labelText: text },
        { type: "text", placeholder: text },
        { type: "text", ariaLabel: text },
        { type: "text", name: "x_title", labelText: text },
      ] as AutofillInputHints[]) {
        assertNotPersonalData(hints, text);
      }
      assert.equal(isTechnicalNameField(text), true);
    });
  }

  it("real job-title fields keep working", () => {
    for (const labelText of ["Job title", "Position", "Title", "Должность", "Позиция"]) {
      assert.equal(classifyAutofillInput({ type: "text", labelText }), "organization-title", labelText);
    }
    assert.equal(
      classifyAutofillInput({ type: "text", autocomplete: "organization-title" }),
      "organization-title",
    );
  });

  it("ordinary personal fields keep working", () => {
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Имя" }), "given-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Фамилия" }), "family-name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "ФИО" }), "name");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Адрес" }), "address");
    assert.equal(classifyAutofillInput({ type: "text", labelText: "Full name" }), "name");
  });
});
