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

/**
 * Force light/dark the same way the app does on boot (`okkey.theme` + `.dark` class +
 * page-gradient CSS vars). Also sync Playwright `prefers-color-scheme` for any
 * residual `auto` / media queries.
 */
export async function applyTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((next) => {
    window.localStorage.setItem("okkey.theme", next);
    const root = document.documentElement;
    root.classList.toggle("dark", next === "dark");
    root.dataset.themePreference = next;
    // Match applyPageBackgroundGradients defaults (a2 accent, tint on).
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
  // Let CSS variables / paint settle before the PNG capture.
  await page.waitForTimeout(300);
}
