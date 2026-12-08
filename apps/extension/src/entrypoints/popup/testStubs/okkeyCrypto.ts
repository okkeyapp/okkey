type PinUnwrapResult = { vaultKey: Uint8Array; passwordShareC: Uint8Array };

type PinUnwrapHandler = (input: {
  wrap: unknown;
  pinUtf8: Uint8Array;
}) => Promise<PinUnwrapResult>;

let pinUnwrapHandler: PinUnwrapHandler = async () => {
  throw new Error("unwrapUnlockMaterialWithPin stub");
};

/** Test-only hook so lock-screen PIN unlock can be exercised without WASM. */
export function setUnwrapUnlockMaterialWithPinForTests(handler: PinUnwrapHandler): void {
  pinUnwrapHandler = handler;
}

export function resetUnwrapUnlockMaterialWithPinForTests(): void {
  pinUnwrapHandler = async () => {
    throw new Error("unwrapUnlockMaterialWithPin stub");
  };
}

export async function unwrapUnlockMaterialWithPin(input: {
  wrap: unknown;
  pinUtf8: Uint8Array;
}): Promise<PinUnwrapResult> {
  return pinUnwrapHandler(input);
}

export function wipeBytes(_bytes: Uint8Array | null | undefined): void {
  /* no-op stub */
}
