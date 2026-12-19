/**
 * Optional dedicated-X25519 wrap fields for vault/workspace key wrapping.
 * Absent/empty → callers fall back to legacy Ed25519→X25519 mode.
 * Incomplete (key without sig or vice versa) is left for the crypto layer to reject.
 */
export function recipientX25519WrapFields(
  recipient: {
    publicX25519Key?: string | null;
    publicX25519KeySignature?: string | null;
  },
  base64ToBytes: (value: string) => Uint8Array,
): {
  recipientX25519PublicKey?: Uint8Array;
  recipientX25519PublicKeySignature?: Uint8Array;
} {
  const key =
    typeof recipient.publicX25519Key === "string" && recipient.publicX25519Key.trim()
      ? recipient.publicX25519Key.trim()
      : null;
  const sig =
    typeof recipient.publicX25519KeySignature === "string" &&
    recipient.publicX25519KeySignature.trim()
      ? recipient.publicX25519KeySignature.trim()
      : null;
  if (!key && !sig) {
    return {};
  }
  return {
    recipientX25519PublicKey: key ? base64ToBytes(key) : undefined,
    recipientX25519PublicKeySignature: sig ? base64ToBytes(sig) : undefined,
  };
}
