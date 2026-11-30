import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Capsule-access crypto shared by Core and enterprise plugins.
 * Algorithms are byte-identical to okkey-enterprise `backend/capsule-access/access-crypto.ts`.
 * Bound helpers ({@link createCapsuleCrypto}) keep `sessionSecret` out of plugin-facing objects.
 */

export type CapsulePasswordPolicy = {
  kdf: "scrypt-v1";
  salt: string;
  hash: string;
};

/** Plugin-facing capsule crypto surface (no secret material on the object). */
export type CapsuleCrypto = {
  normalizeEmail(value: string): string;
  /** SHA-256(`capsule-recipient:${email}:${secret}`) → base64. Pass a normalized email. */
  hashRecipient(email: string): string;
  /** HMAC-SHA256(secret, `capsule-approval:${requestId}`) → base64url. */
  signApprovalToken(requestId: string): string;
  /** HMAC-SHA256(secret, `capsule-approval-token:${token}`) → base64url. */
  hashApprovalToken(token: string): string;
  /** `scrypt-v1`: scrypt(password, salt || sha256(secret), 32) → base64. */
  hashPassword(password: string, saltBase64: string): string;
  buildPasswordPolicy(password: string): CapsulePasswordPolicy;
  passwordsMatch(expectedBase64: string, actualBase64: string): boolean;
};

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** `scrypt-v1`: salt || sha256(sessionSecret), 32-byte hash, both base64. */
export function hashPassword(password: string, saltBase64: string, secret: string): string {
  const salt = Buffer.from(saltBase64, "base64");
  const derived = scryptSync(
    password,
    Buffer.concat([salt, createHash("sha256").update(secret).digest()]),
    32,
  );
  return Buffer.from(derived).toString("base64");
}

export function hashRecipient(email: string, secret: string): string {
  return createHash("sha256").update(`capsule-recipient:${email}:${secret}`).digest("base64");
}

export function signApprovalToken(requestId: string, secret: string): string {
  return createHmac("sha256", secret).update(`capsule-approval:${requestId}`).digest("base64url");
}

/** @deprecated Alias kept for call-site parity with enterprise `approvalTokenForRequest`. */
export const approvalTokenForRequest = signApprovalToken;

export function hashApprovalToken(token: string, secret: string): string {
  return createHmac("sha256", secret).update(`capsule-approval-token:${token}`).digest("base64url");
}

export function passwordsMatch(expectedBase64: string, actualBase64: string): boolean {
  const expected = Buffer.from(expectedBase64, "base64");
  const actual = Buffer.from(actualBase64, "base64");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function buildPasswordPolicy(password: string, secret: string): CapsulePasswordPolicy {
  const salt = randomBytes(16).toString("base64");
  return {
    kdf: "scrypt-v1",
    salt,
    hash: hashPassword(password, salt, secret),
  };
}

/** Bind capsule-access crypto to a session secret without exposing the secret. */
export function createCapsuleCrypto(sessionSecret: string): CapsuleCrypto {
  return {
    normalizeEmail,
    hashRecipient: (email) => hashRecipient(email, sessionSecret),
    signApprovalToken: (requestId) => signApprovalToken(requestId, sessionSecret),
    hashApprovalToken: (token) => hashApprovalToken(token, sessionSecret),
    hashPassword: (password, saltBase64) => hashPassword(password, saltBase64, sessionSecret),
    buildPasswordPolicy: (password) => buildPasswordPolicy(password, sessionSecret),
    passwordsMatch,
  };
}
