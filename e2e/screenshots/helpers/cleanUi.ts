import { expect, type Page } from "@playwright/test";

import { skipProductTourIfVisible } from "../../helpers/productTour";

/** Dismiss tour, tips banner, and Sonner toasts so README frames stay clean. */
export async function prepareCleanScreenshot(page: Page): Promise<void> {
  await skipProductTourIfVisible(page);

  const tips = page.getByTestId("sidebar-tips-banner");
  if (await tips.isVisible().catch(() => false)) {
    await page.getByTestId("sidebar-tips-dismiss").click();
    await expect(tips).toBeHidden({ timeout: 15_000 });
  }

  await dismissToasts(page);
}

export async function dismissToasts(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelectorAll("[data-sonner-toast]").forEach((node) => node.remove());
    document.querySelectorAll("[data-sonner-toaster] li").forEach((node) => node.remove());
  });
}

/** Relative luminance 0..1 from a CSS `rgb(...)` / `rgba(...)` color. */
export function cssRgbLuminance(cssColor: string): number {
  const nums = cssColor.match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
  const r = nums[0] ?? 255;
  const g = nums[1] ?? 255;
  const b = nums[2] ?? 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/**
 * Persist theme preference and sync Playwright color-scheme **before** navigation
 * so `main.tsx` → `applyStoredTheme()` paints the whole shell on load.
 */
export async function setThemePreference(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((next) => {
    window.localStorage.setItem("okkey.theme", next);
  }, theme);
}

/**
 * Reinforce theme after navigation (class + CSS vars). Prefer pairing with a full
 * `goto*` navigation — class-only toggles leave the main panel mixed.
 */
export async function applyTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((next) => {
    window.localStorage.setItem("okkey.theme", next);
    const root = document.documentElement;
    root.classList.toggle("dark", next === "dark");
    root.dataset.themePreference = next;
    const lightWash =
      "linear-gradient(136.85deg, rgba(255, 248, 239, 0) 8.44%, rgb(255, 248, 239) 91.56%), " +
      "linear-gradient(180deg, rgb(234, 240, 250) 0%, rgb(242, 255, 252) 100%)";
    const darkSolid = "linear-gradient(hsl(var(--secondary)), hsl(var(--secondary)))";
    root.style.setProperty("--page-gradient-light", lightWash);
    root.style.setProperty("--page-gradient-dark", darkSolid);
    if (!root.dataset.accent) {
      root.dataset.accent = "a2";
    }
  }, theme);

  await expect
    .poll(async () =>
      page.evaluate(
        (next) =>
          document.documentElement.classList.contains("dark") === (next === "dark") &&
          window.localStorage.getItem("okkey.theme") === next,
        theme,
      ),
    )
    .toBe(true);
  await page.waitForTimeout(200);
}

/** Lightness % from `--background` / `--card` HSL tokens (e.g. `0 0% 100%`). */
function hslTokenLightness(token: string): number | null {
  const match = token.trim().match(/([\d.]+)\s*%\s*$/);
  if (!match) return null;
  return Number(match[1]);
}

/**
 * Fail the capture if the main panel (and optional dialog) still look like the
 * opposite theme — catches mixed light-sidebar / dark-content frames.
 *
 * Uses `--background` on `:root` (theme tokens) plus a large content panel's
 * computed background. `/items` has no `<main>`, so we also sample `.rounded-xl`
 * chrome panels used by the workspace shell.
 */
export async function assertThemeSurfaces(
  page: Page,
  theme: "light" | "dark",
  options?: { expectDialog?: boolean },
): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate((next) => document.documentElement.classList.contains("dark") === (next === "dark"), theme),
    )
    .toBe(true);

  const tokenBg = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
  );
  const tokenLightness = hslTokenLightness(tokenBg);
  expect(tokenLightness, `--background token should parse, got "${tokenBg}"`).not.toBeNull();
  if (theme === "light") {
    expect(
      tokenLightness!,
      `light theme --background lightness should be high, got "${tokenBg}"`,
    ).toBeGreaterThan(70);
  } else {
    expect(
      tokenLightness!,
      `dark theme --background lightness should be low, got "${tokenBg}"`,
    ).toBeLessThan(30);
  }

  const panelBg = await page.evaluate(() => {
    const isOpaque = (bg: string): boolean => {
      if (!bg || bg === "transparent") return false;
      const match = bg.match(/rgba?\(([^)]+)\)/i);
      if (!match?.[1]) return true;
      const parts = match[1].split(/[\s,/]+/).map((part) => part.trim()).filter(Boolean);
      if (parts.length >= 4 && Number(parts[3]) === 0) return false;
      return true;
    };
    const resolveOpaque = (start: Element | null): string | null => {
      let current: Element | null = start;
      while (current && current !== document.documentElement) {
        const bg = window.getComputedStyle(current as HTMLElement).backgroundColor;
        if (isOpaque(bg)) return bg;
        current = current.parentElement;
      }
      return null;
    };

    const fromMain = resolveOpaque(document.querySelector("main"));
    if (fromMain) return fromMain;

    const panels = Array.from(document.querySelectorAll(".rounded-xl")).filter((el) => {
      const rect = (el as HTMLElement).getBoundingClientRect();
      return rect.width >= 280 && rect.height >= 200;
    });
    for (let i = panels.length - 1; i >= 0; i -= 1) {
      const bg = resolveOpaque(panels[i] ?? null);
      if (bg) return bg;
    }

    return (
      resolveOpaque(document.body) ??
      window.getComputedStyle(document.body).backgroundColor
    );
  });
  const panelLum = cssRgbLuminance(panelBg);
  if (theme === "light") {
    expect(
      panelLum,
      `light theme content panel bg should be light, got ${panelBg} (L=${panelLum.toFixed(3)})`,
    ).toBeGreaterThan(0.55);
  } else {
    expect(
      panelLum,
      `dark theme content panel bg should be dark, got ${panelBg} (L=${panelLum.toFixed(3)})`,
    ).toBeLessThan(0.45);
  }

  if (options?.expectDialog) {
    const dialog = page.getByRole("dialog").first();
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    const dialogBg = await dialog.evaluate((el) => {
      const isOpaque = (bg: string): boolean => {
        if (!bg || bg === "transparent") return false;
        const match = bg.match(/rgba?\(([^)]+)\)/i);
        if (!match?.[1]) return true;
        const parts = match[1].split(/[\s,/]+/).map((part) => part.trim()).filter(Boolean);
        if (parts.length >= 4 && Number(parts[3]) === 0) return false;
        return true;
      };
      const candidates = [
        el.querySelector("[data-slot='popup-panel']"),
        el.querySelector("[class*='bg-background']"),
        el.querySelector("[class*='bg-card']"),
        el,
      ];
      for (const candidate of candidates) {
        if (!candidate) continue;
        let current: Element | null = candidate;
        while (current && current !== document.documentElement) {
          const bg = window.getComputedStyle(current as HTMLElement).backgroundColor;
          if (isOpaque(bg)) return bg;
          current = current.parentElement;
        }
      }
      return window.getComputedStyle(el).backgroundColor;
    });
    const dialogLum = cssRgbLuminance(dialogBg);
    if (theme === "light") {
      expect(
        dialogLum,
        `light theme dialog bg should be light, got ${dialogBg} (L=${dialogLum.toFixed(3)})`,
      ).toBeGreaterThan(0.55);
    } else {
      expect(
        dialogLum,
        `dark theme dialog bg should be dark, got ${dialogBg} (L=${dialogLum.toFixed(3)})`,
      ).toBeLessThan(0.45);
    }
  }
}
