/**
 * Short-lived memory of the login typed on the first (username-only) step of a
 * two-step sign-in, so the password step can reuse it when it has no login field.
 * Only the login is stored — never a password. Scoped to one origin.
 */

export const TWO_STEP_LOGIN_TTL_MS = 5 * 60 * 1000;
const STORAGE_KEY = "okkey.twoStepLogin.v1";

export type TwoStepLoginStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type Entry = { origin: string; username: string; savedAtMs: number };

export function rememberTwoStepLogin(
  storage: TwoStepLoginStorage | null | undefined,
  input: { origin: string; username: string; nowMs?: number },
): void {
  const username = input.username.trim();
  if (!storage || !username || !input.origin) {
    return;
  }
  const entry: Entry = {
    origin: input.origin,
    username,
    savedAtMs: input.nowMs ?? Date.now(),
  };
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    /* storage unavailable */
  }
}

/** Returns the remembered login for the same origin while still fresh, else "". */
export function recallTwoStepLogin(
  storage: TwoStepLoginStorage | null | undefined,
  input: { origin: string; nowMs?: number },
): string {
  if (!storage) {
    return "";
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return "";
    }
    const parsed = JSON.parse(raw) as Partial<Entry> | null;
    if (
      !parsed ||
      typeof parsed.origin !== "string" ||
      typeof parsed.username !== "string" ||
      typeof parsed.savedAtMs !== "number"
    ) {
      return "";
    }
    const age = (input.nowMs ?? Date.now()) - parsed.savedAtMs;
    if (parsed.origin !== input.origin || age < 0 || age > TWO_STEP_LOGIN_TTL_MS) {
      return "";
    }
    return parsed.username;
  } catch {
    return "";
  }
}

export function clearTwoStepLogin(storage: TwoStepLoginStorage | null | undefined): void {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Credentials for the save/update flow: when the page yielded a password but no
 * login (password step of a two-step sign-in), fall back to the remembered login.
 */
export function withRememberedLogin(
  creds: { username: string; password: string },
  remembered: string,
): { username: string; password: string } {
  if (creds.username.trim() || !remembered.trim()) {
    return creds;
  }
  return { username: remembered.trim(), password: creds.password };
}
