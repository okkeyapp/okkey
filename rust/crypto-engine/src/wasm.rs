use wasm_bindgen::prelude::*;
use sha2::{Digest, Sha256};

use crate::{aead, ed25519_x25519, encoding, hybrid, kdf, mlkem768, sign, x25519};
use getrandom::getrandom;

#[wasm_bindgen]
pub fn random_bytes(len: usize) -> Result<Vec<u8>, JsValue> {
  if len > 4096 {
    return Err(JsValue::from_str("len too large"));
  }
  let mut buf = vec![0u8; len];
  getrandom(&mut buf).map_err(|e| JsValue::from_str(&format!("rng: {e}")))?;
  Ok(buf)
}

#[wasm_bindgen]
pub fn kdf_derive(password: &[u8], salt: &[u8], m_cost: u32, t_cost: u32, p_cost: u32, out_len: usize) -> Result<Vec<u8>, JsValue> {
  let params = kdf::KdfParams { m_cost, t_cost, p_cost };
  kdf::derive_key(password, salt, &params, out_len).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn aead_encrypt(alg: &str, key: &[u8], nonce: &[u8], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, JsValue> {
  let alg = match alg {
    "aes-256-gcm" => aead::AeadAlg::Aes256Gcm,
    "xchacha20-poly1305" => aead::AeadAlg::XChaCha20Poly1305,
    _ => return Err(JsValue::from_str("unsupported aead alg")),
  };
  aead::encrypt(alg, key, nonce, aad, plaintext).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn aead_decrypt(alg: &str, key: &[u8], nonce: &[u8], aad: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, JsValue> {
  let alg = match alg {
    "aes-256-gcm" => aead::AeadAlg::Aes256Gcm,
    "xchacha20-poly1305" => aead::AeadAlg::XChaCha20Poly1305,
    _ => return Err(JsValue::from_str("unsupported aead alg")),
  };
  aead::decrypt(alg, key, nonce, aad, ciphertext).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn ed25519_keypair() -> Vec<u8> {
  let (sk, pk) = sign::generate_keypair();
  [sk, pk].concat()
}

#[wasm_bindgen]
pub fn ed25519_public_key(seed: &[u8]) -> Result<Vec<u8>, JsValue> {
  sign::public_key(seed).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn ed25519_sign(private_key: &[u8], message: &[u8]) -> Result<Vec<u8>, JsValue> {
  sign::sign(private_key, message).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn ed25519_verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, JsValue> {
  sign::verify(public_key, message, signature).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn hybrid_sign_v1(
  private_key: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
) -> Result<Vec<u8>, JsValue> {
  sign::hybrid_sign_v1(private_key, signer_pq_public_key, context, message)
    .map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn hybrid_verify_v1(
  public_key: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
  signature: &[u8],
) -> Result<bool, JsValue> {
  sign::hybrid_verify_v1(public_key, signer_pq_public_key, context, message, signature)
    .map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn mldsa65_seed_len() -> usize {
  sign::MLDSA65_SEED_LEN
}

#[wasm_bindgen]
pub fn mldsa65_public_key_len() -> usize {
  sign::MLDSA65_PUBLIC_KEY_LEN
}

#[wasm_bindgen]
pub fn mldsa65_signature_len() -> usize {
  sign::MLDSA65_SIGNATURE_LEN
}

#[wasm_bindgen]
pub fn hybrid_signature_v2_len() -> usize {
  sign::HYBRID_SIGNATURE_V2_LEN
}

/// Random ML-DSA-65 identity key: `[seed (32) || public key]`.
#[wasm_bindgen]
pub fn mldsa65_keypair() -> Result<Vec<u8>, JsValue> {
  let (seed, public_key) = sign::mldsa65_generate_keypair().map_err(|e| JsValue::from_str(&e))?;
  let mut out = Vec::with_capacity(seed.len() + public_key.len());
  out.extend_from_slice(&seed);
  out.extend_from_slice(&public_key);
  Ok(out)
}

#[wasm_bindgen]
pub fn mldsa65_public_key(seed: &[u8]) -> Result<Vec<u8>, JsValue> {
  sign::mldsa65_public_key(seed).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn mldsa65_sign(seed: &[u8], message: &[u8]) -> Result<Vec<u8>, JsValue> {
  sign::mldsa65_sign(seed, message).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn mldsa65_verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, JsValue> {
  sign::mldsa65_verify(public_key, message, signature).map_err(|e| JsValue::from_str(&e))
}

/// Hybrid signature v2 bytes: Ed25519 signature || ML-DSA-65 signature.
#[wasm_bindgen]
pub fn hybrid_sign_v2(
  ed25519_private_key: &[u8],
  mldsa_seed: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
) -> Result<Vec<u8>, JsValue> {
  sign::hybrid_sign_v2(
    ed25519_private_key,
    mldsa_seed,
    signer_pq_public_key,
    context,
    message,
  )
  .map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn hybrid_verify_v2(
  ed25519_public_key: &[u8],
  mldsa_public_key: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
  signature: &[u8],
) -> Result<bool, JsValue> {
  sign::hybrid_verify_v2(
    ed25519_public_key,
    mldsa_public_key,
    signer_pq_public_key,
    context,
    message,
    signature,
  )
  .map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn x25519_keypair() -> Vec<u8> {
  let (sk, pk) = x25519::generate_keypair();
  [sk, pk].concat()
}

#[wasm_bindgen]
pub fn x25519_shared(private_key: &[u8], peer_public_key: &[u8]) -> Result<Vec<u8>, JsValue> {
  x25519::derive_shared_secret(private_key, peer_public_key).map_err(|e| JsValue::from_str(&e))
}

/// Ed25519 SigningKey seed → X25519 private scalar bytes (libsodium-compatible).
#[wasm_bindgen]
pub fn ed25519_secret_to_x25519(ed25519_seed: &[u8]) -> Result<Vec<u8>, JsValue> {
  ed25519_x25519::secret_to_x25519(ed25519_seed)
    .map(|k| k.to_vec())
    .map_err(|e| JsValue::from_str(&e))
}

/// Ed25519 verifying key → X25519 public key (libsodium-compatible).
#[wasm_bindgen]
pub fn ed25519_public_to_x25519(ed25519_public: &[u8]) -> Result<Vec<u8>, JsValue> {
  ed25519_x25519::public_to_x25519(ed25519_public)
    .map(|k| k.to_vec())
    .map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn b64_encode(data: &[u8]) -> String {
  encoding::b64_encode(data)
}

#[wasm_bindgen]
pub fn b64_decode(s: &str) -> Result<Vec<u8>, JsValue> {
  encoding::b64_decode(s).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn sha256(data: &[u8]) -> Vec<u8> {
  let mut hasher = Sha256::new();
  hasher.update(data);
  hasher.finalize().to_vec()
}

/// Byte length of encoded ML-KEM-768 decapsulation (private) key.
#[wasm_bindgen]
pub fn mlkem768_decapsulation_key_len() -> usize {
  mlkem768::DECAPSULATION_KEY_LEN
}

/// Byte length of encoded ML-KEM-768 encapsulation (public) key.
#[wasm_bindgen]
pub fn mlkem768_encapsulation_key_len() -> usize {
  mlkem768::ENCAPSULATION_KEY_LEN
}

/// Random ML-KEM-768 keypair: `[decapsulation_key || encapsulation_key]` (fixed lengths).
#[wasm_bindgen]
pub fn mlkem768_keypair() -> Vec<u8> {
  let (dk, ek) = mlkem768::generate_keypair();
  let mut out = Vec::with_capacity(dk.len() + ek.len());
  out.extend_from_slice(&dk);
  out.extend_from_slice(&ek);
  out
}

/// Random ML-KEM-768 keypair alias for hybrid/PQ operations.
#[wasm_bindgen]
pub fn generate_pq_keys() -> Vec<u8> {
  mlkem768_keypair()
}

#[wasm_bindgen]
pub fn hybrid_envelope_fixed_header_len() -> usize {
  hybrid::HYBRID_ENVELOPE_FIXED_HEADER_LEN
}

#[wasm_bindgen]
pub fn hybrid_envelope_version() -> u8 {
  hybrid::HYBRID_ENVELOPE_VERSION_V1
}

#[wasm_bindgen]
pub fn hybrid_envelope_kdf_id() -> u8 {
  // Encryption always emits the current KDF id (v2). Decryption still accepts v1.
  hybrid::HYBRID_KDF_SHA3_256_TRANSCRIPT
}

#[wasm_bindgen]
pub fn hybrid_envelope_legacy_kdf_id() -> u8 {
  hybrid::HYBRID_KDF_SHA256
}

#[wasm_bindgen]
pub fn hybrid_envelope_kdf_id_supported(kdf_id: u8) -> bool {
  hybrid::is_supported_kdf_id(kdf_id)
}

#[wasm_bindgen]
pub fn hybrid_envelope_aead_id() -> u8 {
  hybrid::HYBRID_AEAD_XCHACHA20_POLY1305
}

#[wasm_bindgen]
pub fn hybrid_envelope_ecc_public_key_len() -> usize {
  x25519::PUBLIC_KEY_LEN
}

#[wasm_bindgen]
pub fn hybrid_envelope_pq_ciphertext_len() -> usize {
  mlkem768::CIPHERTEXT_LEN
}

#[wasm_bindgen]
pub fn hybrid_envelope_nonce_len() -> usize {
  aead::XCHACHA20_NONCE_LEN
}

#[wasm_bindgen]
pub fn encrypt_hybrid(
  sender_private_key: &[u8],
  recipient_public_key: &[u8],
  recipient_pq_public_key: &[u8],
  aad: &[u8],
  plaintext: &[u8],
) -> Result<Vec<u8>, JsValue> {
  hybrid::encrypt_hybrid(
    sender_private_key,
    recipient_public_key,
    recipient_pq_public_key,
    aad,
    plaintext,
  ).map_err(|e| JsValue::from_str(&e))
}

/// Emit a hybrid envelope with legacy KDF id = 1 (compatibility / migration tests).
#[wasm_bindgen]
pub fn encrypt_hybrid_v1_kdf(
  sender_private_key: &[u8],
  recipient_public_key: &[u8],
  recipient_pq_public_key: &[u8],
  aad: &[u8],
  plaintext: &[u8],
) -> Result<Vec<u8>, JsValue> {
  hybrid::encrypt_hybrid_v1_kdf(
    sender_private_key,
    recipient_public_key,
    recipient_pq_public_key,
    aad,
    plaintext,
  ).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn decrypt_hybrid(
  recipient_private_key: &[u8],
  recipient_pq_private_key: &[u8],
  aad: &[u8],
  envelope: &[u8],
) -> Result<Vec<u8>, JsValue> {
  hybrid::decrypt_hybrid(
    recipient_private_key,
    recipient_pq_private_key,
    aad,
    envelope,
  ).map_err(|e| JsValue::from_str(&e))
}
