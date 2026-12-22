import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearPendingLoginMasterPassword,
  hasPendingLoginMasterPassword,
  resetPendingLoginMasterPasswordForTests,
  retainPendingLoginMasterPassword,
  subscribePendingLoginMasterPassword,
  takePendingLoginMasterPassword,
} from "./pendingLoginMasterPassword";

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
}

describe("pendingLoginMasterPassword", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    resetPendingLoginMasterPasswordForTests();
  });

  afterEach(() => {
    resetPendingLoginMasterPasswordForTests();
    vi.unstubAllGlobals();
  });

  it("retains and takes a password from RAM only", () => {
    const password = "correct horse battery staple";
    retainPendingLoginMasterPassword(password);
    expect(hasPendingLoginMasterPassword()).toBe(true);
    expect(takePendingLoginMasterPassword()).toBe(password);
    expect(hasPendingLoginMasterPassword()).toBe(false);
    expect(takePendingLoginMasterPassword()).toBeNull();
  });

  it("clear wipes the retained password", () => {
    retainPendingLoginMasterPassword("secret-password");
    clearPendingLoginMasterPassword();
    expect(hasPendingLoginMasterPassword()).toBe(false);
    expect(takePendingLoginMasterPassword()).toBeNull();
  });

  it("never writes the password to Web Storage", () => {
    const password = "do-not-persist-this";
    const localSet = vi.spyOn(localStorage, "setItem");
    const sessionSet = vi.spyOn(sessionStorage, "setItem");

    retainPendingLoginMasterPassword(password);
    expect(hasPendingLoginMasterPassword()).toBe(true);
    clearPendingLoginMasterPassword();

    for (const call of [...localSet.mock.calls, ...sessionSet.mock.calls]) {
      expect(String(call[0] ?? "").includes(password)).toBe(false);
      expect(String(call[1] ?? "").includes(password)).toBe(false);
    }
    expect(localSet).not.toHaveBeenCalled();
    expect(sessionSet).not.toHaveBeenCalled();
  });

  it("notifies subscribers on retain and clear", () => {
    const listener = vi.fn();
    const unsubscribe = subscribePendingLoginMasterPassword(listener);
    retainPendingLoginMasterPassword("one");
    clearPendingLoginMasterPassword();
    unsubscribe();
    retainPendingLoginMasterPassword("two");
    expect(listener).toHaveBeenCalledTimes(2);
    clearPendingLoginMasterPassword();
  });

  it("replacing a retained password clears the previous value", () => {
    retainPendingLoginMasterPassword("first");
    retainPendingLoginMasterPassword("second");
    expect(takePendingLoginMasterPassword()).toBe("second");
  });
});
