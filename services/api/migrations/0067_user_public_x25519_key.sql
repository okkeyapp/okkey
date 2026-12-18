-- Dedicated X25519 identity public key for ECDH vault/workspace key wraps.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS public_x25519_key text NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS public_x25519_key_sig text NULL;

COMMENT ON COLUMN users.public_x25519_key IS
  'X25519 identity public key (32 bytes), standard base64. NULL until registration or unlock stores one.';

COMMENT ON COLUMN users.public_x25519_key_sig IS
  'Ed25519 attestation over userId || public_x25519_key (64 bytes), standard base64. NULL until published.';
