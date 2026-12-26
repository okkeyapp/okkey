import type { Locator, Page } from "@playwright/test";

const CLICK_THROUGH_STYLE_ID = "e2e-toast-click-through";

const CLICK_THROUGH_CSS =
  "[data-sonner-toaster], [data-sonner-toaster] *, [data-sonner-toast] { pointer-events: none !important; }";

/**
 * Makes Sonner toasts click-through for the current document.
 *
 * Hovering a toast expands the toaster and pauses its auto-dismiss timer, so a toast under the
 * pointer can stay on screen and intercept the next click. Idempotent per document; a new
 * navigation creates a new document, so call it again right before the affected click.
 */
export async function installToastClickThrough(page: Page): Promise<void> {
  const present = await page.evaluate(
    (id) => document.getElementById(id) !== null,
    CLICK_THROUGH_STYLE_ID,
  );
  if (present) return;
  const handle = await page.addStyleTag({ content: CLICK_THROUGH_CSS });
  await handle.evaluate((el, id) => {
    (el as Element).id = id;
  }, CLICK_THROUGH_STYLE_ID);
}

/** Clicks a locator after a toast may have appeared, without letting the toast intercept it. */
export async function clickAfterToast(
  page: Page,
  locator: Locator,
  options?: Parameters<Locator["click"]>[0],
): Promise<void> {
  await installToastClickThrough(page);
  await locator.click(options);
}
