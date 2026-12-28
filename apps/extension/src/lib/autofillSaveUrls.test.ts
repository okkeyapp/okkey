import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addWebsiteUrlToFields,
  captureFormPageUrl,
  normalizeSaveUrl,
  rememberFormInteractionUrl,
  resolveOfferCaptureUrl,
  saveUrlsEqual,
  shouldAddWebsiteUrl,
  websiteUrlForSaveOffer,
} from "./autofillSaveUrls.ts";

const urlField = (id: string, url: string, order: number) => ({
  id,
  type: "url",
  sectionId: "websites",
  order,
  label: "website URL",
  value: { kind: "url", url, urlAutofillScope: "entire-site" },
});

describe("form interaction URL", () => {
  it("uses the URL remembered at interaction time after the location changed", () => {
    const form = {};
    const remembered = rememberFormInteractionUrl(null, form, "https://example.com/login");
    // Location is now the post-login page (redirect / SPA navigation).
    assert.equal(
      resolveOfferCaptureUrl(remembered, form, "https://example.com/dashboard"),
      "https://example.com/login",
    );
    // Further input after an SPA route change keeps the original URL.
    const again = rememberFormInteractionUrl(remembered, form, "https://example.com/dashboard");
    assert.equal(again.url, "https://example.com/login");
  });

  it("keeps the remembered URL when the form was removed from the DOM after submit", () => {
    const detachedForm = { nodeType: 1, isConnected: false };
    const remembered = rememberFormInteractionUrl(null, detachedForm, "https://example.com/login");
    // Submit button resolved to the document because the form is gone.
    assert.equal(
      resolveOfferCaptureUrl(remembered, {}, "https://example.com/dashboard"),
      "https://example.com/login",
    );
    // A later focus on another field does not replace the remembered form URL.
    const later = rememberFormInteractionUrl(remembered, {}, "https://example.com/dashboard");
    assert.equal(later.url, "https://example.com/login");
    // A form that is still connected and differs is treated as another form.
    const connectedForm = { nodeType: 1, isConnected: true };
    const other = rememberFormInteractionUrl(null, connectedForm, "https://example.com/login");
    assert.equal(resolveOfferCaptureUrl(other, {}, "https://example.com/other"), "https://example.com/other");
  });

  it("falls back to the current location when nothing was remembered", () => {
    assert.equal(
      resolveOfferCaptureUrl(null, {}, "https://example.com/dashboard"),
      "https://example.com/dashboard",
    );
  });

  it("does not reuse a remembered URL from an unrelated form", () => {
    const first = rememberFormInteractionUrl(null, {}, "https://a.test/login");
    const otherForm = {};
    assert.equal(resolveOfferCaptureUrl(first, otherForm, "https://b.test/signup"), "https://b.test/signup");
    const next = rememberFormInteractionUrl(first, otherForm, "https://b.test/signup");
    assert.equal(next.url, "https://b.test/signup");
  });
});

describe("shouldAddWebsiteUrl", () => {
  const saved = ["https://example.com/", "https://other.test/login"];

  it("is false when any saved URL has the same hostname (path/query/hash differ)", () => {
    assert.equal(shouldAddWebsiteUrl(saved, "https://example.com/account/login?x=1#h"), false);
    assert.equal(shouldAddWebsiteUrl(saved, "https://OTHER.test/signup"), false);
  });

  it("is true for a different domain or subdomain", () => {
    assert.equal(shouldAddWebsiteUrl(saved, "https://auth.example.com/login"), true);
    assert.equal(shouldAddWebsiteUrl(saved, "https://another.test/login"), true);
  });

  it("is true when the item has no URL", () => {
    assert.equal(shouldAddWebsiteUrl([], "https://example.com/login"), true);
  });
});

describe("addWebsiteUrlToFields", () => {
  it("appends a new url field and keeps existing URLs unchanged", () => {
    const fields = [urlField("website-1", "https://example.com/", 0), urlField("website-2", "https://b.test/", 1)];
    const next = addWebsiteUrlToFields(fields, "https://auth.example.com/login");
    assert.equal(next.length, 3);
    assert.deepEqual(next.slice(0, 2), fields);
    assert.equal(next[2]?.type, "url");
    assert.equal(next[2]?.value.url, "https://auth.example.com/login");
    assert.equal(next[2]?.id, "website-3");
  });

  it("never replaces an existing URL when the hostname matches", () => {
    const fields = [urlField("website-1", "https://example.com/start", 0)];
    assert.equal(addWebsiteUrlToFields(fields, "https://example.com/other"), fields);
  });

  it("fills an empty preset url field instead of appending", () => {
    const next = addWebsiteUrlToFields([urlField("website-1", "", 0)], "https://example.com/login");
    assert.equal(next.length, 1);
    assert.equal(next[0]?.value.url, "https://example.com/login");
  });
});

describe("captureFormPageUrl", () => {
  it("keeps origin + pathname (login form page)", () => {
    assert.equal(
      captureFormPageUrl({ origin: "https://example.com", pathname: "/login" }),
      "https://example.com/login",
    );
  });
});

describe("websiteUrlForSaveOffer", () => {
  it("login → capture form URL (not post-redirect)", () => {
    assert.equal(
      websiteUrlForSaveOffer("https://example.com/account/login", "login"),
      "https://example.com/account/login",
    );
  });

  it("register → site home origin/", () => {
    assert.equal(
      websiteUrlForSaveOffer("https://example.com/register", "register"),
      "https://example.com/",
    );
    assert.equal(
      websiteUrlForSaveOffer("https://shop.example.com/signup?ref=1", "register"),
      "https://shop.example.com/",
    );
  });

  it("unknown → capture path (same as login)", () => {
    assert.equal(
      websiteUrlForSaveOffer("https://example.com/auth", "unknown"),
      "https://example.com/auth",
    );
  });
});

describe("saveUrlsEqual / normalizeSaveUrl", () => {
  it("treats trailing slash as equal", () => {
    assert.equal(saveUrlsEqual("https://example.com/", "https://example.com"), true);
    assert.equal(normalizeSaveUrl("https://example.com/login/"), "https://example.com/login");
  });

  it("distinguishes path segments", () => {
    assert.equal(
      saveUrlsEqual("https://example.com/login", "https://example.com/dashboard"),
      false,
    );
  });
});
