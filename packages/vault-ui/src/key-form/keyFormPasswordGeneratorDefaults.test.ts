import { describe, expect, it } from "vitest";

import {
  defaultPasswordGeneratorLength,
  defaultPasswordGeneratorSettings,
} from "./keyFormPasswordGeneratorDefaults";
import { DEFAULT_PASSWORD_GENERATOR_SETTINGS } from "../lib/passwordGenerator";

describe("keyFormPasswordGeneratorDefaults", () => {
  it("enables symbols by default", () => {
    expect(defaultPasswordGeneratorSettings.symbols).toBe(true);
    expect(defaultPasswordGeneratorSettings).toEqual({
      uppercase: true,
      lowercase: true,
      numbers: true,
      symbols: true,
    });
  });

  it("stays aligned with the shared password generator defaults", () => {
    expect(defaultPasswordGeneratorSettings).toEqual(DEFAULT_PASSWORD_GENERATOR_SETTINGS);
    expect(defaultPasswordGeneratorLength).toBe(16);
  });
});
