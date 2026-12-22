import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { confirmUnfamiliarUrlCopy } from "./extensionCopyGuardConfirm.ts";

describe("confirmUnfamiliarUrlCopy", () => {
  it("calls onSuccess after a successful copy", async () => {
    const calls: string[] = [];
    const ok = await confirmUnfamiliarUrlCopy({
      text: "secret",
      copy: async (text) => {
        calls.push(`copy:${text}`);
      },
      onSuccess: () => {
        calls.push("success");
      },
    });
    assert.equal(ok, true);
    assert.deepEqual(calls, ["copy:secret", "success"]);
  });

  it("does not call onSuccess when copy fails", async () => {
    let successCalled = false;
    const ok = await confirmUnfamiliarUrlCopy({
      text: "secret",
      copy: async () => {
        throw new Error("clipboard denied");
      },
      onSuccess: () => {
        successCalled = true;
      },
    });
    assert.equal(ok, false);
    assert.equal(successCalled, false);
  });

  it("skips empty text without copying", async () => {
    let copied = false;
    let successCalled = false;
    const ok = await confirmUnfamiliarUrlCopy({
      text: "   ",
      copy: async () => {
        copied = true;
      },
      onSuccess: () => {
        successCalled = true;
      },
    });
    assert.equal(ok, false);
    assert.equal(copied, false);
    assert.equal(successCalled, false);
  });
});
