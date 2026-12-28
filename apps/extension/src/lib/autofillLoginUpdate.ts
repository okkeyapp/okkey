export type LoginUpdateFieldKey = "login" | "password" | "url";

export function usernamesEqual(a: string, b: string): boolean {
  return a.trim().localeCompare(b.trim(), undefined, { sensitivity: "accent" }) === 0;
}

/**
 * Captured username matches the saved login. An empty capture (e.g. a change-password
 * form without a login field) carries no identity, so it never counts as a different user.
 */
export function capturedUsernameMatches(saved: string, captured: string): boolean {
  return !captured.trim() || usernamesEqual(saved, captured);
}

/** Login text to store on update: an empty capture never erases an existing login. */
export function resolveLoginTextForUpdate(existing: string, captured: string): string {
  return captured.trim() || !existing ? captured : existing;
}

/** Which fields an update would change; `saved` is null when the item has no login secrets. */
export function diffLoginUpdate(input: {
  saved: { username: string; password: string } | null;
  username: string;
  password: string;
  urlChanged: boolean;
}): LoginUpdateFieldKey[] {
  const { saved } = input;
  const changed: LoginUpdateFieldKey[] = [];
  if (!saved || !capturedUsernameMatches(saved.username, input.username)) {
    changed.push("login");
  }
  if (!saved || saved.password !== input.password) {
    changed.push("password");
  }
  if (input.urlChanged) {
    changed.push("url");
  }
  if (changed.length > 0) {
    return changed;
  }
  return input.username.trim() ? ["login", "password"] : ["password"];
}
