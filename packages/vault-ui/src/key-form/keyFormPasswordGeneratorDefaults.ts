export type KeyFormPasswordGeneratorSettings = {
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
};

/** Keep in sync with DEFAULT_PASSWORD_GENERATOR_SETTINGS in lib/passwordGenerator. */
export const defaultPasswordGeneratorSettings: KeyFormPasswordGeneratorSettings = {
  uppercase: true,
  lowercase: true,
  numbers: true,
  symbols: true,
};

export const defaultPasswordGeneratorLength = 16;
