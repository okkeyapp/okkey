use sha2::{Digest, Sha256};
use sha3::Sha3_256;

use crate::{
  aead, mlkem768,
  secret::{wipe_secret, SecretBytes},
  x25519,
};

pub const HYBRID_ENVELOPE_VERSION_V1: u8 = 1;
/// Legacy KDF: `SHA-256(domain || ss_x25519 || ss_mlkem || aad)`.
pub const HYBRID_KDF_SHA256: u8 = 1;
/// Transcript-bound KDF: `SHA3-256` over the full hybrid transcript (X-Wing style).
pub const HYBRID_KDF_SHA3_256_TRANSCRIPT: u8 = 2;
pub const HYBRID_AEAD_XCHACHA20_POLY1305: u8 = 1;

/// Domain separation label for KDF id = 1.
pub const HYBRID_KDF_V1_DOMAIN: &[u8] = b"okkey-hybrid-v1-key-derivation";
/// Domain separation label for KDF id = 2.
pub const HYBRID_KDF_V2_DOMAIN: &[u8] = b"okkey-hybrid-v2-sha3-256-transcript";

pub const HYBRID_ENVELOPE_FIXED_HEADER_LEN: usize =
  1 + 1 + 1 + 1 + x25519::PUBLIC_KEY_LEN + mlkem768::CIPHERTEXT_LEN + aead::XCHACHA20_NONCE_LEN;

#[derive(Debug, Clone)]
struct ParsedEnvelope<'a> {
  kdf_id: u8,
  ecc_ephemeral_public_key: &'a [u8],
  pq_ciphertext: &'a [u8],
  nonce: &'a [u8],
  ciphertext: &'a [u8],
}

/// Transcript inputs for hybrid KDF v2 (fixed-size fields + length-prefixed AAD).
#[derive(Debug, Clone, Copy)]
pub struct HybridKdfV2Transcript<'a> {
  pub ss_mlkem: &'a [u8],
  pub ss_x25519: &'a [u8],
  pub epk_x25519: &'a [u8],
  pub pk_x25519: &'a [u8],
  pub ct_mlkem: &'a [u8],
  pub pk_mlkem: &'a [u8],
  pub aad: &'a [u8],
}

fn reject_all_zero_x25519_shared_secret(ss_x25519: &[u8]) -> Result<(), String> {
  if ss_x25519.len() != x25519::PUBLIC_KEY_LEN {
    return Err("invalid ECC shared secret length".into());
  }
  if ss_x25519.iter().all(|byte| *byte == 0) {
    return Err("rejected all-zero X25519 shared secret".into());
  }
  Ok(())
}

/// Legacy KDF (id = 1): `SHA-256(domain || ss_x25519 || ss_mlkem || aad)`.
pub fn derive_hybrid_aead_key(ecc_shared_secret: &[u8], pq_shared_secret: &[u8], aad: &[u8]) -> Result<[u8; 32], String> {
  if ecc_shared_secret.len() != 32 {
    return Err("invalid ECC shared secret length".into());
  }
  if pq_shared_secret.len() != mlkem768::SHARED_SECRET_LEN {
    return Err("invalid PQ shared secret length".into());
  }
  let mut hasher = Sha256::new();
  hasher.update(HYBRID_KDF_V1_DOMAIN);
  hasher.update(ecc_shared_secret);
  hasher.update(pq_shared_secret);
  hasher.update(aad);
  let digest = hasher.finalize();
  let mut out = [0u8; 32];
  out.copy_from_slice(&digest);
  Ok(out)
}

/// KDF v2 (id = 2), X-Wing-style SHA3-256 over the full transcript:
///
/// ```text
/// SHA3-256(
///   domain ||
///   ss_mlkem ||          // 32 bytes
///   ss_x25519 ||         // 32 bytes
///   epk_x25519 ||        // 32 bytes
///   pk_x25519 ||         // 32 bytes
///   ct_mlkem ||          // 1088 bytes
///   pk_mlkem ||          // 1184 bytes
///   u32be(len(aad)) || aad
/// )
/// ```
///
/// Rejects an all-zero X25519 shared secret.
pub fn derive_hybrid_aead_key_v2(transcript: &HybridKdfV2Transcript<'_>) -> Result<[u8; 32], String> {
  reject_all_zero_x25519_shared_secret(transcript.ss_x25519)?;
  if transcript.ss_mlkem.len() != mlkem768::SHARED_SECRET_LEN {
    return Err("invalid PQ shared secret length".into());
  }
  if transcript.epk_x25519.len() != x25519::PUBLIC_KEY_LEN {
    return Err("invalid ephemeral X25519 public key length".into());
  }
  if transcript.pk_x25519.len() != x25519::PUBLIC_KEY_LEN {
    return Err("invalid recipient X25519 public key length".into());
  }
  if transcript.ct_mlkem.len() != mlkem768::CIPHERTEXT_LEN {
    return Err("invalid ML-KEM ciphertext length".into());
  }
  if transcript.pk_mlkem.len() != mlkem768::ENCAPSULATION_KEY_LEN {
    return Err("invalid ML-KEM encapsulation key length".into());
  }
  if transcript.aad.len() > u32::MAX as usize {
    return Err("aad too large".into());
  }

  let mut hasher = Sha3_256::new();
  hasher.update(HYBRID_KDF_V2_DOMAIN);
  hasher.update(transcript.ss_mlkem);
  hasher.update(transcript.ss_x25519);
  hasher.update(transcript.epk_x25519);
  hasher.update(transcript.pk_x25519);
  hasher.update(transcript.ct_mlkem);
  hasher.update(transcript.pk_mlkem);
  let aad_len = (transcript.aad.len() as u32).to_be_bytes();
  hasher.update(aad_len);
  hasher.update(transcript.aad);
  // `finalize()` already yields 32 bytes; avoid a zero-filled staging buffer so
  // static analysis does not treat the empty array as key material.
  Ok(hasher.finalize().into())
}

fn derive_key_for_kdf(
  kdf_id: u8,
  ecc_shared_secret: &[u8],
  pq_shared_secret: &[u8],
  epk_x25519: &[u8],
  pk_x25519: &[u8],
  ct_mlkem: &[u8],
  pk_mlkem: &[u8],
  aad: &[u8],
) -> Result<[u8; 32], String> {
  match kdf_id {
    HYBRID_KDF_SHA256 => {
      reject_all_zero_x25519_shared_secret(ecc_shared_secret)?;
      derive_hybrid_aead_key(ecc_shared_secret, pq_shared_secret, aad)
    }
    HYBRID_KDF_SHA3_256_TRANSCRIPT => derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      ss_mlkem: pq_shared_secret,
      ss_x25519: ecc_shared_secret,
      epk_x25519,
      pk_x25519,
      ct_mlkem,
      pk_mlkem,
      aad,
    }),
    _ => Err("unsupported hybrid KDF id".into()),
  }
}

fn seal_hybrid_envelope(
  kdf_id: u8,
  recipient_public_key: &[u8],
  recipient_pq_public_key: &[u8],
  aad: &[u8],
  plaintext: &[u8],
) -> Result<Vec<u8>, String> {
  if plaintext.is_empty() {
    return Err("plaintext cannot be empty".into());
  }
  if recipient_public_key.len() != x25519::PUBLIC_KEY_LEN {
    return Err("invalid recipient X25519 public key length".into());
  }
  if recipient_pq_public_key.len() != mlkem768::ENCAPSULATION_KEY_LEN {
    return Err("invalid recipient ML-KEM encapsulation key length".into());
  }

  let (ecc_ephemeral_private_key, ecc_ephemeral_public_key) = x25519::generate_keypair();
  // Drop wipes the ephemeral private key and both shared secrets on success and on `?`.
  let ecc_ephemeral_private_key = SecretBytes::new(ecc_ephemeral_private_key);
  let ecc_shared_secret = SecretBytes::new(x25519::derive_shared_secret(
    ecc_ephemeral_private_key.as_slice(),
    recipient_public_key,
  )?);
  let (pq_ciphertext, pq_shared_secret) =
    mlkem768::encapsulate_shared_secret(recipient_pq_public_key)?;
  let pq_shared_secret = SecretBytes::new(pq_shared_secret);
  let mut key = derive_key_for_kdf(
    kdf_id,
    ecc_shared_secret.as_slice(),
    pq_shared_secret.as_slice(),
    &ecc_ephemeral_public_key,
    recipient_public_key,
    &pq_ciphertext,
    recipient_pq_public_key,
    aad,
  )?;
  let nonce = aead::generate_nonce(aead::XCHACHA20_NONCE_LEN);
  let ciphertext = match aead::encrypt(
    aead::AeadAlg::XChaCha20Poly1305,
    &key,
    &nonce,
    aad,
    plaintext,
  ) {
    Ok(ciphertext) => ciphertext,
    Err(error) => {
      wipe_secret(&mut key);
      return Err(error);
    }
  };
  wipe_secret(&mut key);

  let mut out = Vec::with_capacity(HYBRID_ENVELOPE_FIXED_HEADER_LEN + ciphertext.len());
  out.push(HYBRID_ENVELOPE_VERSION_V1);
  out.push(kdf_id);
  out.push(HYBRID_AEAD_XCHACHA20_POLY1305);
  out.push(0);
  out.extend_from_slice(&ecc_ephemeral_public_key);
  out.extend_from_slice(&pq_ciphertext);
  out.extend_from_slice(&nonce);
  out.extend_from_slice(&ciphertext);
  Ok(out)
}

/// Encrypt with the current hybrid KDF (id = 2).
pub fn encrypt_hybrid(
  _sender_private_key: &[u8],
  recipient_public_key: &[u8],
  recipient_pq_public_key: &[u8],
  aad: &[u8],
  plaintext: &[u8],
) -> Result<Vec<u8>, String> {
  seal_hybrid_envelope(
    HYBRID_KDF_SHA3_256_TRANSCRIPT,
    recipient_public_key,
    recipient_pq_public_key,
    aad,
    plaintext,
  )
}

/// Encrypt with legacy KDF id = 1 (compatibility / tests only).
pub fn encrypt_hybrid_v1_kdf(
  _sender_private_key: &[u8],
  recipient_public_key: &[u8],
  recipient_pq_public_key: &[u8],
  aad: &[u8],
  plaintext: &[u8],
) -> Result<Vec<u8>, String> {
  seal_hybrid_envelope(
    HYBRID_KDF_SHA256,
    recipient_public_key,
    recipient_pq_public_key,
    aad,
    plaintext,
  )
}

pub fn decrypt_hybrid(
  recipient_private_key: &[u8],
  recipient_pq_private_key: &[u8],
  aad: &[u8],
  envelope: &[u8],
) -> Result<Vec<u8>, String> {
  let parsed = parse_envelope(envelope)?;
  // Caller-owned recipient private keys are not wiped. Shared secrets and the
  // derived AEAD key are. Drop covers the `?` paths below.
  let ecc_shared_secret = SecretBytes::new(x25519::derive_shared_secret(
    recipient_private_key,
    parsed.ecc_ephemeral_public_key,
  )?);
  let pq_shared_secret = SecretBytes::new(mlkem768::decapsulate_shared_secret(
    recipient_pq_private_key,
    parsed.pq_ciphertext,
  )?);
  let recipient_pk_x25519 = x25519::public_key_from_private(recipient_private_key)?;
  let recipient_pk_mlkem = mlkem768::encapsulation_key_from_decapsulation_key(recipient_pq_private_key)?;
  let mut key = derive_key_for_kdf(
    parsed.kdf_id,
    ecc_shared_secret.as_slice(),
    pq_shared_secret.as_slice(),
    parsed.ecc_ephemeral_public_key,
    &recipient_pk_x25519,
    parsed.pq_ciphertext,
    &recipient_pk_mlkem,
    aad,
  )?;
  let opened = match aead::decrypt(
    aead::AeadAlg::XChaCha20Poly1305,
    &key,
    parsed.nonce,
    aad,
    parsed.ciphertext,
  ) {
    Ok(plaintext) => plaintext,
    Err(error) => {
      wipe_secret(&mut key);
      return Err(error);
    }
  };
  wipe_secret(&mut key);
  Ok(opened)
}

fn parse_envelope(envelope: &[u8]) -> Result<ParsedEnvelope<'_>, String> {
  if envelope.len() < HYBRID_ENVELOPE_FIXED_HEADER_LEN + 16 {
    return Err("hybrid envelope too short".into());
  }
  if envelope[0] != HYBRID_ENVELOPE_VERSION_V1 {
    return Err("unsupported hybrid envelope version".into());
  }
  let kdf_id = envelope[1];
  if kdf_id != HYBRID_KDF_SHA256 && kdf_id != HYBRID_KDF_SHA3_256_TRANSCRIPT {
    return Err("unsupported hybrid KDF id".into());
  }
  if envelope[2] != HYBRID_AEAD_XCHACHA20_POLY1305 {
    return Err("unsupported hybrid AEAD id".into());
  }

  let ecc_start = 4;
  let ecc_end = ecc_start + x25519::PUBLIC_KEY_LEN;
  let pq_end = ecc_end + mlkem768::CIPHERTEXT_LEN;
  let nonce_end = pq_end + aead::XCHACHA20_NONCE_LEN;

  Ok(ParsedEnvelope {
    kdf_id,
    ecc_ephemeral_public_key: &envelope[ecc_start..ecc_end],
    pq_ciphertext: &envelope[ecc_end..pq_end],
    nonce: &envelope[pq_end..nonce_end],
    ciphertext: &envelope[nonce_end..],
  })
}

pub fn is_supported_kdf_id(kdf_id: u8) -> bool {
  kdf_id == HYBRID_KDF_SHA256 || kdf_id == HYBRID_KDF_SHA3_256_TRANSCRIPT
}

#[cfg(test)]
mod tests {
  use super::*;
  use hex::decode as hex_decode;

  #[test]
  fn derive_hybrid_aead_key_kat() {
    let ecc = [0u8; 32];
    let pq = [0x11u8; 32];
    let aad = b"okkey-hybrid-test-aad";
    let expected = hex_decode("085ab54423a95fa2ecfad189cea6da4d99704a13105f795d641c96781bbde83f").unwrap();
    let out = derive_hybrid_aead_key(&ecc, &pq, aad).expect("derive");
    assert_eq!(out.as_slice(), expected.as_slice());
  }

  #[test]
  fn derive_hybrid_aead_key_v2_kat() {
    let ss_mlkem = [0x11u8; 32];
    let ss_x25519 = [0x22u8; 32];
    let epk = [0x33u8; 32];
    let pk_x = [0x44u8; 32];
    let ct = [0x55u8; mlkem768::CIPHERTEXT_LEN];
    let pk_m = [0x66u8; mlkem768::ENCAPSULATION_KEY_LEN];
    let aad = b"okkey-hybrid-v2-kat-aad";
    let out = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      ss_mlkem: &ss_mlkem,
      ss_x25519: &ss_x25519,
      epk_x25519: &epk,
      pk_x25519: &pk_x,
      ct_mlkem: &ct,
      pk_mlkem: &pk_m,
      aad,
    })
    .expect("derive v2");
    let expected =
      hex_decode("636bb200e0ae6a7db05c75326bc7f9c7fbada932c83163f9b460a78546dca262").unwrap();
    assert_eq!(out.as_slice(), expected.as_slice());
  }

  #[test]
  fn derive_hybrid_aead_key_v2_empty_aad_kat() {
    let out = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      ss_mlkem: &[0x11u8; 32],
      ss_x25519: &[0x22u8; 32],
      epk_x25519: &[0x33u8; 32],
      pk_x25519: &[0x44u8; 32],
      ct_mlkem: &[0x55u8; mlkem768::CIPHERTEXT_LEN],
      pk_mlkem: &[0x66u8; mlkem768::ENCAPSULATION_KEY_LEN],
      aad: b"",
    })
    .expect("derive v2 empty aad");
    let expected =
      hex_decode("bc7d916c06901bdbac9d7ddc7c66f8f554d38df6e1dd0d568dcea4a8401fb529").unwrap();
    assert_eq!(out.as_slice(), expected.as_slice());
  }

  #[test]
  fn derive_hybrid_aead_key_v2_rejects_all_zero_x25519_ss() {
    let err = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      ss_mlkem: &[0x11u8; 32],
      ss_x25519: &[0u8; 32],
      epk_x25519: &[0x33u8; 32],
      pk_x25519: &[0x44u8; 32],
      ct_mlkem: &[0x55u8; mlkem768::CIPHERTEXT_LEN],
      pk_mlkem: &[0x66u8; mlkem768::ENCAPSULATION_KEY_LEN],
      aad: b"aad",
    })
    .expect_err("must reject all-zero X25519 shared secret");
    assert!(err.contains("all-zero"));
  }

  #[test]
  fn derive_hybrid_aead_key_v2_binds_transcript_fields() {
    let base = HybridKdfV2Transcript {
      ss_mlkem: &[0x11u8; 32],
      ss_x25519: &[0x22u8; 32],
      epk_x25519: &[0x33u8; 32],
      pk_x25519: &[0x44u8; 32],
      ct_mlkem: &[0x55u8; mlkem768::CIPHERTEXT_LEN],
      pk_mlkem: &[0x66u8; mlkem768::ENCAPSULATION_KEY_LEN],
      aad: b"aad",
    };
    let base_key = derive_hybrid_aead_key_v2(&base).expect("base");

    let mut epk_tampered = [0x33u8; 32];
    epk_tampered[0] ^= 0x01;
    let epk_key = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      epk_x25519: &epk_tampered,
      ..base
    })
    .expect("epk");
    assert_ne!(base_key, epk_key);

    let mut ct_tampered = [0x55u8; mlkem768::CIPHERTEXT_LEN];
    ct_tampered[0] ^= 0x01;
    let ct_key = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      ct_mlkem: &ct_tampered,
      ..base
    })
    .expect("ct");
    assert_ne!(base_key, ct_key);

    let mut pk_x_tampered = [0x44u8; 32];
    pk_x_tampered[0] ^= 0x01;
    let pk_x_key = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      pk_x25519: &pk_x_tampered,
      ..base
    })
    .expect("pk_x");
    assert_ne!(base_key, pk_x_key);

    let mut pk_m_tampered = [0x66u8; mlkem768::ENCAPSULATION_KEY_LEN];
    pk_m_tampered[0] ^= 0x01;
    let pk_m_key = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      pk_mlkem: &pk_m_tampered,
      ..base
    })
    .expect("pk_m");
    assert_ne!(base_key, pk_m_key);

    let aad_key = derive_hybrid_aead_key_v2(&HybridKdfV2Transcript {
      aad: b"aad-tampered",
      ..base
    })
    .expect("aad");
    assert_ne!(base_key, aad_key);
  }
}
