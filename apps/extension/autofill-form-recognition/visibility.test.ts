import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { isClippedByOverflowAncestor, isEffectivelyVisible } from "./src/visibility.ts";

function dom(html: string): { window: Window; document: Document } {
  const { window } = new JSDOM(html, { pretendToBeVisual: true });
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  return { window: window as unknown as Window, document: window.document };
}

describe("isEffectivelyVisible (corpus capture)", () => {
  it("returns false for type=hidden and disabled inputs", () => {
    const { window, document } = dom(`
      <input id="h" type="hidden" />
      <input id="d" type="text" disabled />
    `);
    expect(isEffectivelyVisible(document.querySelector("#h") as HTMLInputElement, window)).toBe(
      false,
    );
    expect(isEffectivelyVisible(document.querySelector("#d") as HTMLInputElement, window)).toBe(
      false,
    );
  });

  it("returns false when an ancestor uses display:none", () => {
    const { window, document } = dom(`
      <div style="display:none"><input id="u" type="email" /></div>
    `);
    const el = document.querySelector("#u") as HTMLInputElement;
    // jsdom getClientRects is empty without layout; stub a rect so we exercise ancestor checks.
    el.getClientRects = () =>
      [
        { top: 10, right: 110, bottom: 30, left: 10, width: 100, height: 20, x: 10, y: 10, toJSON() {} },
      ] as unknown as DOMRectList;
    expect(isEffectivelyVisible(el, window)).toBe(false);
  });

  it("returns false when clipped by an overflow:hidden ancestor (identifier-first password)", () => {
    const { window, document } = dom(`
      <div id="step" style="overflow:hidden; height:0; width:200px">
        <input id="hidden-password" type="password" autocomplete="current-password" />
      </div>
    `);
    const el = document.querySelector("#hidden-password") as HTMLInputElement;
    const step = document.querySelector("#step") as HTMLElement;
    step.getBoundingClientRect = () =>
      ({ top: 0, right: 200, bottom: 0, left: 0, width: 200, height: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
    el.getClientRects = () =>
      [
        {
          top: 40,
          right: 180,
          bottom: 64,
          left: 20,
          width: 160,
          height: 24,
          x: 20,
          y: 40,
          toJSON() {},
        },
      ] as unknown as DOMRectList;
    expect(isClippedByOverflowAncestor(el, el.getClientRects()[0]!, window)).toBe(true);
    expect(isEffectivelyVisible(el, window)).toBe(false);
  });

  it("returns true for an on-screen email field (cookie-banner overlays are not checked here)", () => {
    const { window, document } = dom(`
      <form><input id="method-select-email" type="email" /></form>
    `);
    const el = document.querySelector("#method-select-email") as HTMLInputElement;
    el.getClientRects = () =>
      [
        {
          top: 100,
          right: 400,
          bottom: 132,
          left: 100,
          width: 300,
          height: 32,
          x: 100,
          y: 100,
          toJSON() {},
        },
      ] as unknown as DOMRectList;
    expect(isEffectivelyVisible(el, window)).toBe(true);
  });
});
