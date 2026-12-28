import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { JSDOM } from "jsdom";

import {
  isDismissibleOverlayMode,
  isPointerInsideOverlay,
  listCloseButtonHtml,
  shouldDismissOnOutsidePointer,
  shouldHandleEscapeKey,
} from "./autofillOverlayDismiss.ts";

function setup() {
  const dom = new JSDOM(
    `<body><div id="page"><p id="outside">x</p></div>
     <form><input id="user" /><div id="wrap"><input id="pass" /></div></form>
     <div id="host"></div></body>`,
  );
  const doc = dom.window.document;
  return {
    outside: doc.getElementById("outside")!,
    user: doc.getElementById("user")!,
    pass: doc.getElementById("pass")!,
    wrap: doc.getElementById("wrap")!,
    host: doc.getElementById("host")!,
  };
}

describe("isDismissibleOverlayMode / shouldHandleEscapeKey", () => {
  it("closes list, generators and tooltips on Escape", () => {
    for (const mode of [
      "list",
      "password-generator",
      "username-generator",
      "unlock-tooltip",
      "empty-tooltip",
    ]) {
      assert.equal(isDismissibleOverlayMode(mode), true, mode);
      assert.equal(shouldHandleEscapeKey({ key: "Escape" }, mode), true, mode);
    }
  });

  it("does not handle Escape for save popups or when hidden", () => {
    for (const mode of ["save", "save-form", "unlock-save", "hidden"]) {
      assert.equal(shouldHandleEscapeKey({ key: "Escape" }, mode), false, mode);
    }
  });

  it("ignores other keys and IME composition", () => {
    assert.equal(shouldHandleEscapeKey({ key: "Enter" }, "list"), false);
    assert.equal(shouldHandleEscapeKey({ key: "Escape", isComposing: true }, "list"), false);
    assert.equal(shouldHandleEscapeKey({ key: "Escape", keyCode: 229 }, "list"), false);
  });
});

describe("outside pointer detection", () => {
  it("treats a page element as outside", () => {
    const { outside, user, host } = setup();
    const ctx = { target: outside, path: [outside], host, activeInput: user };
    assert.equal(isPointerInsideOverlay(ctx), false);
    assert.equal(shouldDismissOnOutsidePointer("list", ctx), true);
  });

  it("treats the host (retargeted shadow event) as inside", () => {
    const { user, host } = setup();
    assert.equal(
      isPointerInsideOverlay({ target: host, path: [], host, activeInput: user }),
      true,
    );
    const inner = {} as EventTarget;
    assert.equal(
      isPointerInsideOverlay({ target: inner, path: [inner, host], host, activeInput: user }),
      true,
    );
    assert.equal(
      shouldDismissOnOutsidePointer("list", { target: host, host, activeInput: user }),
      false,
    );
  });

  it("treats the active input and its descendants as inside", () => {
    const { user, wrap, pass, host } = setup();
    assert.equal(isPointerInsideOverlay({ target: user, host, activeInput: user }), true);
    assert.equal(isPointerInsideOverlay({ target: pass, host, activeInput: wrap }), true);
  });

  it("treats the anchor input as inside", () => {
    const { user, pass, host } = setup();
    assert.equal(
      isPointerInsideOverlay({ target: pass, host, activeInput: user, anchorInput: pass }),
      true,
    );
    assert.equal(isPointerInsideOverlay({ target: pass, host, activeInput: user }), false);
  });

  it("never dismisses save popups or a hidden overlay", () => {
    const { outside, user, host } = setup();
    const ctx = { target: outside, host, activeInput: user };
    for (const mode of ["save", "save-form", "unlock-save", "hidden"]) {
      assert.equal(shouldDismissOnOutsidePointer(mode, ctx), false, mode);
    }
  });

  it("handles missing host and input", () => {
    const { outside } = setup();
    assert.equal(
      shouldDismissOnOutsidePointer("list", { target: outside, host: null, activeInput: null }),
      true,
    );
  });
});

describe("listCloseButtonHtml", () => {
  it("renders a close button with localized, escaped aria-label", () => {
    const html = listCloseButtonHtml('Close "x"', "chrome-extension://id/icons/lucide-x.svg");
    assert.match(html, /class="close-btn list-close-btn"/);
    assert.match(html, /data-list-close="1"/);
    assert.match(html, /type="button"/);
    assert.match(html, /aria-label="Close &quot;x&quot;"/);
    assert.match(html, /src="chrome-extension:\/\/id\/icons\/lucide-x\.svg"/);
  });
});
