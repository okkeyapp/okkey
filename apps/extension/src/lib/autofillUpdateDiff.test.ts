import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  diffLoginUpdate,
  loginsEffectivelyEqual,
  resolveUpdatedWebsiteUrl,
  websiteUrlUnchanged,
} from "./autofillUpdateDiff.ts";

describe("resolveUpdatedWebsiteUrl", () => {
  const stepUrl = "https://accounts.google.com/v3/signin/challenge/pwd";

  it("keeps the stored URL when the record matches the page", () => {
    assert.equal(
      resolveUpdatedWebsiteUrl({
        storedUrl: "https://accounts.google.com/",
        websiteUrl: stepUrl,
        recordMatchesPage: true,
      }),
      "https://accounts.google.com/",
    );
  });

  it("uses the captured URL when the record does not match the page", () => {
    assert.equal(
      resolveUpdatedWebsiteUrl({
        storedUrl: "https://example.com/",
        websiteUrl: stepUrl,
        recordMatchesPage: false,
      }),
      stepUrl,
    );
  });

  it("uses the captured URL when nothing is stored", () => {
    assert.equal(
      resolveUpdatedWebsiteUrl({ storedUrl: "", websiteUrl: stepUrl, recordMatchesPage: true }),
      stepUrl,
    );
  });
});

const base = {
  stored: { username: "me@gmail.com", password: "secret" },
  username: "me@gmail.com",
  password: "secret",
  itemUrl: "https://accounts.google.com/",
  websiteUrl: "https://accounts.google.com/v3/signin/challenge/pwd",
  pageUrl: "https://accounts.google.com/v3/signin/challenge/pwd",
};

describe("diffLoginUpdate", () => {
  it("does not treat a password-step path on the same host as a URL change", () => {
    assert.deepEqual(diffLoginUpdate({ ...base, recordMatchesPage: true }), []);
  });

  it("still counts a different host as a URL change", () => {
    assert.deepEqual(
      diffLoginUpdate({
        ...base,
        itemUrl: "https://example.com/",
        recordMatchesPage: false,
      }),
      ["url"],
    );
  });

  it("treats an empty captured login as unchanged", () => {
    assert.equal(loginsEffectivelyEqual("me@gmail.com", ""), true);
    assert.deepEqual(diffLoginUpdate({ ...base, username: "", recordMatchesPage: true }), []);
  });

  it("still reports a changed password", () => {
    assert.deepEqual(diffLoginUpdate({ ...base, password: "new", recordMatchesPage: true }), [
      "password",
    ]);
  });

  it("reports a different non-empty login", () => {
    assert.deepEqual(
      diffLoginUpdate({ ...base, username: "other@gmail.com", recordMatchesPage: true }),
      ["login"],
    );
  });
});

describe("websiteUrlUnchanged", () => {
  it("falls back to string comparison when the record does not match the page", () => {
    assert.equal(
      websiteUrlUnchanged({
        itemUrl: "https://a.com/login",
        websiteUrl: "https://a.com/login",
        pageUrl: "https://a.com/other",
        recordMatchesPage: false,
      }),
      true,
    );
  });
});
