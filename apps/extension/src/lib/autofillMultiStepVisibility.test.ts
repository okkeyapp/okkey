/**
 * Multi-step continue must only target visibly fillable fields.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

import { isElementVisiblyFillable } from "./autofillDomLayers.ts";
import {
  fillLoginForm,
  shouldContinueMultiStepFillOnFocus,
} from "./loginFormFields.ts";

type RectStub = {
  width: number;
  height: number;
  top: number;
  left: number;
  bottom: number;
  right: number;
};

function installDom(html: string): {
  document: Document;
  window: Window & typeof globalThis;
  stubRect: (el: Element, rect: RectStub | null) => void;
  stubBounds: (el: Element, rect: RectStub) => void;
  stubPaintClip: (
    el: Element,
    paint: { clipPath?: string; clip?: string; position?: string },
  ) => void;
} {
  const dom = new JSDOM(html, { pretendToBeVisual: true });
  const { window } = dom;
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLFormElement: window.HTMLFormElement,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    Document: window.Document,
    InputEvent: window.InputEvent,
    Event: window.Event,
  });

  const stubRect = (el: Element, rect: RectStub | null): void => {
    Object.defineProperty(el, "getClientRects", {
      configurable: true,
      value: () => (rect ? [rect] : []),
    });
  };

  const stubBounds = (el: Element, rect: RectStub): void => {
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => rect,
    });
  };

  const paintOverrides = new WeakMap<
    Element,
    { clipPath?: string; clip?: string; position?: string }
  >();
  const realGetComputedStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = ((elt: Element, pseudoElt?: string | null) => {
    const style = realGetComputedStyle(elt, pseudoElt ?? undefined);
    const override = paintOverrides.get(elt);
    if (!override) {
      return style;
    }
    return new Proxy(style, {
      get(target, prop, receiver) {
        if (prop === "clipPath" && override.clipPath != null) {
          return override.clipPath;
        }
        if (prop === "clip" && override.clip != null) {
          return override.clip;
        }
        if (prop === "position" && override.position != null) {
          return override.position;
        }
        if (prop === "getPropertyValue") {
          return (name: string) => {
            if (name === "clip-path" && override.clipPath != null) {
              return override.clipPath;
            }
            return target.getPropertyValue(name);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof window.getComputedStyle;

  const stubPaintClip = (
    el: Element,
    paint: { clipPath?: string; clip?: string; position?: string },
  ): void => {
    paintOverrides.set(el, paint);
  };

  for (const el of Array.from(window.document.querySelectorAll("input"))) {
    stubRect(el, { width: 100, height: 20, top: 10, left: 10, bottom: 30, right: 110 });
  }

  return {
    document: window.document,
    window: window as unknown as Window & typeof globalThis,
    stubRect,
    stubBounds,
    stubPaintClip,
  };
}

function visibleLoginHtml(trapAttrs = ""): string {
  return `<!DOCTYPE html><html><body>
    <h1>Sign in</h1>
    <form id="login">
      <input id="user" type="text" autocomplete="username" />
      <input id="trap" type="password" autocomplete="current-password" ${trapAttrs} />
      <input id="pass" type="password" autocomplete="current-password" />
      <button type="submit">Sign in</button>
    </form>
  </body></html>`;
}

describe("multi-step fill target visibility", () => {
  it("shouldContinueMultiStepFillOnFocus rejects untrusted focus", () => {
    const { document } = installDom(visibleLoginHtml(''));
    const pass = document.querySelector("#pass") as HTMLInputElement;
    assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: false }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true }), true);
  });

  it("opacity:0 trap is not a multi-step continue target", () => {
    const { document } = installDom(visibleLoginHtml('style="opacity:0"'));
    const trap = document.querySelector("#trap") as HTMLInputElement;
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
  });

  it("off-screen trap is not a multi-step continue target", () => {
    const { document, stubRect } = installDom(visibleLoginHtml(""));
    const trap = document.querySelectorAll("input[type=password]")[0] as HTMLInputElement;
    stubRect(trap, {
      width: 100,
      height: 20,
      top: 0,
      left: -9999,
      bottom: 20,
      right: -9899,
    });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
  });

  it("zero-size trap is not a multi-step continue target", () => {
    const { document, stubRect } = installDom(visibleLoginHtml(""));
    const trap = document.querySelectorAll("input[type=password]")[0] as HTMLInputElement;
    stubRect(trap, { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
  });

  it("aria-hidden container trap is not a multi-step continue target", () => {
    const { document } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="user" type="text" autocomplete="username" />
        <div aria-hidden="true">
          <input id="trap" type="password" autocomplete="current-password" />
        </div>
        <input id="pass" type="password" autocomplete="current-password" />
      </form>
    </body></html>`);
    const trap = document.querySelector("#trap") as HTMLInputElement;
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
  });

  it("forceFill on a non-visible trap never writes into the trap", () => {
    const { document, stubRect } = installDom(visibleLoginHtml(""));
    const trap = document.querySelector("#trap") as HTMLInputElement;
    stubRect(trap, {
      width: 100,
      height: 20,
      top: 0,
      left: -9999,
      bottom: 20,
      right: -9899,
    });

    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: false }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);

    // Defense in depth: even if fillLoginForm is called with forceFill=trap, nothing is written
    // into the trap or sibling visible fields on that trigger.
    const user = document.querySelector("#user") as HTMLInputElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    fillLoginForm(document, { username: "alice", password: "secret" }, { forceFill: trap });
    assert.equal(trap.value, "");
    assert.equal(user.value, "");
    assert.equal(pass.value, "");
  });

  it("ancestor height:0 overflow:hidden clips password to not visibly fillable", () => {
    const { document, stubRect, stubBounds } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <input id="user" type="text" autocomplete="username" />
        <div id="clip" style="height:0;overflow:hidden">
          <input id="trap" type="password" autocomplete="current-password" />
        </div>
        <input id="pass" type="password" autocomplete="current-password" />
      </form>
    </body></html>`);
    const trap = document.querySelector("#trap") as HTMLInputElement;
    const clip = document.querySelector("#clip") as HTMLElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    // Child still reports a normal client rect while the clipper has zero height.
    stubRect(trap, { width: 160, height: 24, top: 40, left: 20, bottom: 64, right: 180 });
    stubBounds(clip, { width: 200, height: 0, top: 0, left: 0, bottom: 0, right: 200 });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true }), true);

    const user = document.querySelector("#user") as HTMLInputElement;
    fillLoginForm(document, { username: "alice", password: "secret" }, { forceFill: trap });
    assert.equal(trap.value, "");
    assert.equal(user.value, "");
    assert.equal(pass.value, "");
  });

  it("ancestor width:0 overflow:hidden clips password to not visibly fillable", () => {
    const { document, stubRect, stubBounds } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="clip" style="width:0;overflow:hidden">
          <input id="trap" type="password" autocomplete="current-password" />
        </div>
        <input id="pass" type="password" autocomplete="current-password" />
      </form>
    </body></html>`);
    const trap = document.querySelector("#trap") as HTMLInputElement;
    const clip = document.querySelector("#clip") as HTMLElement;
    stubRect(trap, { width: 160, height: 24, top: 10, left: 20, bottom: 34, right: 180 });
    stubBounds(clip, { width: 0, height: 40, top: 0, left: 0, bottom: 40, right: 0 });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
  });

  it("ancestor overflow:clip with tiny box clips password", () => {
    const { document, stubRect, stubBounds } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="clip" style="width:1px;height:1px;overflow:clip">
          <input id="trap" type="password" autocomplete="current-password" />
        </div>
      </form>
    </body></html>`);
    const trap = document.querySelector("#trap") as HTMLInputElement;
    const clip = document.querySelector("#clip") as HTMLElement;
    stubRect(trap, { width: 160, height: 24, top: 10, left: 10, bottom: 34, right: 170 });
    stubBounds(clip, { width: 1, height: 1, top: 0, left: 0, bottom: 1, right: 1 });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
  });

  it("nested ancestor overflow:hidden clips password", () => {
    const { document, stubRect, stubBounds } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="outer" style="height:0;overflow:hidden">
          <div id="inner">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
        </div>
        <input id="pass" type="password" autocomplete="current-password" />
      </form>
    </body></html>`);
    const trap = document.querySelector("#trap") as HTMLInputElement;
    const outer = document.querySelector("#outer") as HTMLElement;
    stubRect(trap, { width: 160, height: 24, top: 40, left: 20, bottom: 64, right: 180 });
    stubBounds(outer, { width: 300, height: 0, top: 0, left: 0, bottom: 0, right: 300 });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
  });

  for (const stripPx of [1, 2, 3] as const) {
    it(`height:${stripPx}px overflow:hidden strip is not visibly fillable`, () => {
      const { document, stubRect, stubBounds } = installDom(`<!DOCTYPE html><html><body>
        <form>
          <input id="user" type="text" autocomplete="username" />
          <div id="clip" style="height:${stripPx}px;overflow:hidden">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
          <input id="pass" type="password" autocomplete="current-password" />
        </form>
      </body></html>`);
      const trap = document.querySelector("#trap") as HTMLInputElement;
      const clip = document.querySelector("#clip") as HTMLElement;
      const pass = document.querySelector("#pass") as HTMLInputElement;
      // Child reports a full box; only a ${stripPx}px-tall strip shows through the clipper.
      stubRect(trap, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
      stubBounds(clip, {
        width: 260,
        height: stripPx,
        top: 0,
        left: 0,
        bottom: stripPx,
        right: 260,
      });
      assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
      assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
      assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true }), true);

      const user = document.querySelector("#user") as HTMLInputElement;
      fillLoginForm(document, { username: "alice", password: "secret" }, { forceFill: trap });
      assert.equal(trap.value, "");
      assert.equal(user.value, "");
      assert.equal(pass.value, "");
    });

    it(`width:${stripPx}px overflow:hidden strip is not visibly fillable`, () => {
      const { document, stubRect, stubBounds } = installDom(`<!DOCTYPE html><html><body>
        <form>
          <div id="clip" style="width:${stripPx}px;overflow:hidden">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
          <input id="pass" type="password" autocomplete="current-password" />
        </form>
      </body></html>`);
      const trap = document.querySelector("#trap") as HTMLInputElement;
      const clip = document.querySelector("#clip") as HTMLElement;
      stubRect(trap, { width: 160, height: 24, top: 0, left: 0, bottom: 24, right: 160 });
      stubBounds(clip, {
        width: stripPx,
        height: 24,
        top: 0,
        left: 0,
        bottom: 24,
        right: stripPx,
      });
      assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
      assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
    });
  }

  it("normal visible password inside a tall overflow:hidden ancestor remains fillable", () => {
    const { document, stubRect, stubBounds } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="panel" style="height:120px;overflow:hidden">
          <input id="pass" type="password" autocomplete="current-password" />
        </div>
      </form>
    </body></html>`);
    const pass = document.querySelector("#pass") as HTMLInputElement;
    const panel = document.querySelector("#panel") as HTMLElement;
    stubRect(pass, { width: 200, height: 24, top: 20, left: 10, bottom: 44, right: 210 });
    stubBounds(panel, { width: 240, height: 120, top: 0, left: 0, bottom: 120, right: 240 });
    assert.equal(isElementVisiblyFillable(pass, { allowReadonly: true }), true);
    assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true }), true);
    fillLoginForm(document, { username: "", password: "visible-secret" }, { forceFill: pass });
    assert.equal(pass.value, "visible-secret");
  });

  for (const stripPx of [1, 2, 3] as const) {
    it(`clip-path:inset height ${stripPx}px strip is not visibly fillable`, () => {
      const parentH = 24;
      const insetBottom = parentH - stripPx;
      const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
        <form>
          <div id="clip">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
          <input id="pass" type="password" autocomplete="current-password" />
        </form>
      </body></html>`);
      const trap = document.querySelector("#trap") as HTMLInputElement;
      const clip = document.querySelector("#clip") as HTMLElement;
      const pass = document.querySelector("#pass") as HTMLInputElement;
      stubRect(trap, { width: 260, height: parentH, top: 0, left: 0, bottom: parentH, right: 260 });
      stubBounds(clip, { width: 260, height: parentH, top: 0, left: 0, bottom: parentH, right: 260 });
      stubPaintClip(clip, {
        clipPath: `inset(0px 0px ${insetBottom}px 0px)`,
      });
      assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
      assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
      assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true }), true);
      fillLoginForm(document, { username: "alice", password: "secret" }, { forceFill: trap });
      assert.equal(trap.value, "");
    });

    it(`clip-path:inset width ${stripPx}px strip is not visibly fillable`, () => {
      const parentW = 160;
      const insetRight = parentW - stripPx;
      const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
        <form>
          <div id="clip">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
        </form>
      </body></html>`);
      const trap = document.querySelector("#trap") as HTMLInputElement;
      const clip = document.querySelector("#clip") as HTMLElement;
      stubRect(trap, { width: parentW, height: 24, top: 0, left: 0, bottom: 24, right: parentW });
      stubBounds(clip, { width: parentW, height: 24, top: 0, left: 0, bottom: 24, right: parentW });
      stubPaintClip(clip, {
        clipPath: `inset(0px ${insetRight}px 0px 0px)`,
      });
      assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    });

    it(`clip:rect height ${stripPx}px strip is not visibly fillable`, () => {
      const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
        <form>
          <div id="clip">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
        </form>
      </body></html>`);
      const trap = document.querySelector("#trap") as HTMLInputElement;
      const clip = document.querySelector("#clip") as HTMLElement;
      stubRect(trap, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
      stubBounds(clip, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
      stubPaintClip(clip, {
        position: "absolute",
        clip: `rect(0px, 260px, ${stripPx}px, 0px)`,
      });
      assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
      assert.equal(shouldContinueMultiStepFillOnFocus(trap, { focusTrusted: true }), false);
    });

    it(`clip:rect width ${stripPx}px strip is not visibly fillable`, () => {
      const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
        <form>
          <div id="clip">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
        </form>
      </body></html>`);
      const trap = document.querySelector("#trap") as HTMLInputElement;
      const clip = document.querySelector("#clip") as HTMLElement;
      stubRect(trap, { width: 160, height: 24, top: 0, left: 0, bottom: 24, right: 160 });
      stubBounds(clip, { width: 160, height: 24, top: 0, left: 0, bottom: 24, right: 160 });
      stubPaintClip(clip, {
        position: "absolute",
        clip: `rect(0px, ${stripPx}px, 24px, 0px)`,
      });
      assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    });
  }

  it("clip-path:inset 3.5px strip is not visibly fillable", () => {
    const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="clip"><input id="trap" type="password" autocomplete="current-password" /></div>
      </form>
    </body></html>`);
    const trap = document.querySelector("#trap") as HTMLInputElement;
    const clip = document.querySelector("#clip") as HTMLElement;
    stubRect(trap, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubBounds(clip, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubPaintClip(clip, { clipPath: "inset(0px 0px 20.5px 0px)" });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
  });

  it("clip-path:inset exactly 4px strip remains fillable", () => {
    const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="clip"><input id="pass" type="password" autocomplete="current-password" /></div>
      </form>
    </body></html>`);
    const pass = document.querySelector("#pass") as HTMLInputElement;
    const clip = document.querySelector("#clip") as HTMLElement;
    stubRect(pass, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubBounds(clip, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubPaintClip(clip, { clipPath: "inset(0px 0px 20px 0px)" });
    assert.equal(isElementVisiblyFillable(pass, { allowReadonly: true }), true);
    fillLoginForm(document, { username: "", password: "four-px" }, { forceFill: pass });
    assert.equal(pass.value, "four-px");
  });

  it("clip:rect exactly 4px strip remains fillable", () => {
    const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="clip"><input id="pass" type="password" autocomplete="current-password" /></div>
      </form>
    </body></html>`);
    const pass = document.querySelector("#pass") as HTMLInputElement;
    const clip = document.querySelector("#clip") as HTMLElement;
    stubRect(pass, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubBounds(clip, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubPaintClip(clip, {
      position: "absolute",
      clip: "rect(0px, 260px, 4px, 0px)",
    });
    assert.equal(isElementVisiblyFillable(pass, { allowReadonly: true }), true);
  });

  it("nested clip-path:inset ancestor clips password to a sliver", () => {
    const { document, stubRect, stubBounds, stubPaintClip } = installDom(`<!DOCTYPE html><html><body>
      <form>
        <div id="outer">
          <div id="inner">
            <input id="trap" type="password" autocomplete="current-password" />
          </div>
        </div>
        <input id="pass" type="password" autocomplete="current-password" />
      </form>
    </body></html>`);
    const trap = document.querySelector("#trap") as HTMLInputElement;
    const outer = document.querySelector("#outer") as HTMLElement;
    const pass = document.querySelector("#pass") as HTMLInputElement;
    stubRect(trap, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubBounds(outer, { width: 260, height: 24, top: 0, left: 0, bottom: 24, right: 260 });
    stubPaintClip(outer, { clipPath: "inset(0px 0px 23px 0px)" });
    assert.equal(isElementVisiblyFillable(trap, { allowReadonly: true }), false);
    assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true }), true);
  });

  it("visible password on step 2 remains a valid multi-step continue target", () => {
    const { document } = installDom(`<!DOCTYPE html><html><body>
      <h1>Sign in</h1>
      <form id="step2">
        <input id="email" type="hidden" autocomplete="username" value="alice@example.com" />
        <input id="pass" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>
    </body></html>`);
    const pass = document.querySelector("#pass") as HTMLInputElement;
    assert.equal(shouldContinueMultiStepFillOnFocus(pass, { focusTrusted: true }), true);
    fillLoginForm(document, { username: "", password: "step2-secret" }, {
      forceFill: pass,
    });
    assert.equal(pass.value, "step2-secret");
  });
});
