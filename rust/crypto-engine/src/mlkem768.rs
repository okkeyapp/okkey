//! ML-KEM-768 (FIPS 203) key generation, encapsulation and decapsulation for the hybrid PQ leg.
//!
//! Every externally supplied key is validated before use:
//! - encapsulation keys pass the FIPS 203 §7.2 type and modulus checks;
//! - decapsulation keys pass the FIPS 203 §7.3 type and hash checks, plus the §7.2
//!   modulus check on the embedded encapsulation key.
use ml_kem::kem::{Decapsulate, Encapsulate};
use ml_kem::{Ciphertext, Encoded, EncodedSizeUser, KemCore, MlKem768, SharedKey};
use rand::rngs::OsRng;
use sha3::{Digest, Sha3_256};

type EncapsulationKey = <MlKem768 as KemCore>::EncapsulationKey;
type DecapsulationKey = <MlKem768 as KemCore>::DecapsulationKey;

/// Encoded ML-KEM-768 encapsulation key length (FIPS 203).
pub const ENCAPSULATION_KEY_LEN: usize = 1184;

/// Encoded ML-KEM-768 decapsulation key length (FIPS 203).
pub const DECAPSULATION_KEY_LEN: usize = 2400;

/// Encoded ML-KEM-768 ciphertext length (FIPS 203).
pub const CIPHERTEXT_LEN: usize = 1088;

/// Shared secret length for ML-KEM-768.
pub const SHARED_SECRET_LEN: usize = 32;

/// ML-KEM modulus `q`.
const MLKEM_Q: u16 = 3329;

/// `384 * k` for k = 3: the ByteEncode12 polynomial vector (`t_hat` in `ek`, `s_hat` in `dk`).
const POLY_VECTOR_BYTES: usize = 1152;

/// Layout of `dk = dk_pke || ek || H(ek) || z` (FIPS 203 Algorithm 16).
const DK_EK_START: usize = POLY_VECTOR_BYTES;
const DK_EK_END: usize = DK_EK_START + ENCAPSULATION_KEY_LEN;
const DK_HASH_END: usize = DK_EK_END + 32;

/// FIPS 203 §7.2 encapsulation key check: exact length and
/// `ByteEncode12(ByteDecode12(t_hat)) == t_hat`, i.e. every 12-bit coefficient is `< q`.
pub fn validate_encapsulation_key(encapsulation_key: &[u8]) -> Result<(), String> {
  if encapsulation_key.len() != ENCAPSULATION_KEY_LEN {
    return Err("invalid mlkem768 encapsulation key length".into());
  }
  let coefficients_in_range = encapsulation_key[..POLY_VECTOR_BYTES].chunks_exact(3).all(|b| {
    let c0 = u16::from(b[0]) | (u16::from(b[1] & 0x0f) << 8);
    let c1 = u16::from(b[1] >> 4) | (u16::from(b[2]) << 4);
    c0 < MLKEM_Q && c1 < MLKEM_Q
  });
  if !coefficients_in_range {
    return Err("invalid mlkem768 encapsulation key: coefficient out of range".into());
  }
  Ok(())
}

/// FIPS 203 §7.3 decapsulation key check: exact length and
/// `H(dk[384k..768k+32]) == dk[768k+32..768k+64]`, plus the §7.2 modulus check on the embedded `ek`.
pub fn validate_decapsulation_key(decapsulation_key: &[u8]) -> Result<(), String> {
  if decapsulation_key.len() != DECAPSULATION_KEY_LEN {
    return Err("invalid mlkem768 decapsulation key length".into());
  }
  let embedded_ek = &decapsulation_key[DK_EK_START..DK_EK_END];
  let expected_hash = Sha3_256::digest(embedded_ek);
  if expected_hash.as_slice() != &decapsulation_key[DK_EK_END..DK_HASH_END] {
    return Err("invalid mlkem768 decapsulation key: hash check failed".into());
  }
  validate_encapsulation_key(embedded_ek)
    .map_err(|_| "invalid mlkem768 decapsulation key: embedded encapsulation key out of range".to_string())
}

fn parse_encapsulation_key(encapsulation_key: &[u8]) -> Result<EncapsulationKey, String> {
  validate_encapsulation_key(encapsulation_key)?;
  let encoded: Encoded<EncapsulationKey> = encapsulation_key
    .try_into()
    .map_err(|_| "invalid mlkem768 encapsulation key bytes".to_string())?;
  Ok(EncapsulationKey::from_bytes(&encoded))
}

fn parse_decapsulation_key(decapsulation_key: &[u8]) -> Result<DecapsulationKey, String> {
  validate_decapsulation_key(decapsulation_key)?;
  let encoded: Encoded<DecapsulationKey> = decapsulation_key
    .try_into()
    .map_err(|_| "invalid mlkem768 decapsulation key bytes".to_string())?;
  Ok(DecapsulationKey::from_bytes(&encoded))
}

fn encode_keypair(dk: &DecapsulationKey, ek: &EncapsulationKey) -> (Vec<u8>, Vec<u8>) {
  let dkb = dk.as_bytes().to_vec();
  let ekb = ek.as_bytes().to_vec();
  debug_assert_eq!(dkb.len(), DECAPSULATION_KEY_LEN);
  debug_assert_eq!(ekb.len(), ENCAPSULATION_KEY_LEN);
  (dkb, ekb)
}

/// Generate a new ML-KEM-768 keypair using OS RNG.
pub fn generate_keypair() -> (Vec<u8>, Vec<u8>) {
  let mut rng = OsRng;
  let (dk, ek) = MlKem768::generate(&mut rng);
  encode_keypair(&dk, &ek)
}

pub fn encapsulate_shared_secret(encapsulation_key: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
  let key = parse_encapsulation_key(encapsulation_key)?;
  let mut rng = OsRng;
  let (ciphertext, shared_secret): (Ciphertext<MlKem768>, SharedKey<MlKem768>) = key
    .encapsulate(&mut rng)
    .map_err(|_| "mlkem768 encapsulation failed".to_string())?;
  Ok((ciphertext.to_vec(), shared_secret.to_vec()))
}

pub fn decapsulate_shared_secret(decapsulation_key: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
  if ciphertext.len() != CIPHERTEXT_LEN {
    return Err("invalid mlkem768 ciphertext length".into());
  }
  let key = parse_decapsulation_key(decapsulation_key)?;
  let encoded_ciphertext: Ciphertext<MlKem768> = ciphertext
    .try_into()
    .map_err(|_| "invalid mlkem768 ciphertext bytes".to_string())?;
  key.decapsulate(&encoded_ciphertext)
    .map(|secret| secret.to_vec())
    .map_err(|_| "mlkem768 decapsulation failed".to_string())
}

/// Recover the encapsulation key encoded inside an ML-KEM-768 decapsulation key.
pub fn encapsulation_key_from_decapsulation_key(decapsulation_key: &[u8]) -> Result<Vec<u8>, String> {
  let key = parse_decapsulation_key(decapsulation_key)?;
  Ok(key.encapsulation_key().as_bytes().to_vec())
}

/// Deterministic entrypoints for NIST ACVP vectors. Test builds only: production paths always
/// draw `d`, `z` and `m` from the OS RNG.
#[cfg(test)]
pub(crate) mod acvp {
  use super::*;
  use ml_kem::{EncapsulateDeterministic, B32};

  fn b32(bytes: &[u8], name: &str) -> Result<B32, String> {
    B32::try_from(bytes).map_err(|_| format!("invalid mlkem768 {name} length"))
  }

  /// ML-KEM.KeyGen_internal(d, z) -> (dk, ek).
  pub(crate) fn keygen(d: &[u8], z: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let (dk, ek) = MlKem768::generate_deterministic(&b32(d, "d")?, &b32(z, "z")?);
    Ok(encode_keypair(&dk, &ek))
  }

  /// ML-KEM.Encaps_internal(ek, m) -> (c, K), behind the same §7.2 validation as production.
  pub(crate) fn encapsulate(encapsulation_key: &[u8], m: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let key = parse_encapsulation_key(encapsulation_key)?;
    let (ciphertext, shared_secret): (Ciphertext<MlKem768>, SharedKey<MlKem768>) = key
      .encapsulate_deterministic(&b32(m, "m")?)
      .map_err(|_| "mlkem768 encapsulation failed".to_string())?;
    Ok((ciphertext.to_vec(), shared_secret.to_vec()))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn keypair_lengths_match_constants() {
    let (dk, ek) = generate_keypair();
    assert_eq!(dk.len(), DECAPSULATION_KEY_LEN);
    assert_eq!(ek.len(), ENCAPSULATION_KEY_LEN);
  }

  #[test]
  fn encapsulate_decapsulate_roundtrip() {
    let (dk, ek) = generate_keypair();
    let (ct, ss_send) = encapsulate_shared_secret(&ek).expect("encapsulate");
    let ss_recv = decapsulate_shared_secret(&dk, &ct).expect("decapsulate");
    assert_eq!(ss_send, ss_recv);
    assert_eq!(ct.len(), CIPHERTEXT_LEN);
    assert_eq!(ss_send.len(), SHARED_SECRET_LEN);
  }

  #[test]
  fn encapsulation_key_roundtrips_from_decapsulation_key() {
    let (dk, ek) = generate_keypair();
    let recovered = encapsulation_key_from_decapsulation_key(&dk).expect("ek from dk");
    assert_eq!(recovered, ek);
  }

  #[test]
  fn generated_keys_pass_validation() {
    let (dk, ek) = generate_keypair();
    validate_encapsulation_key(&ek).expect("ek valid");
    validate_decapsulation_key(&dk).expect("dk valid");
  }

  fn set_first_coefficient(key: &mut [u8], offset: usize, value: u16) {
    key[offset] = (value & 0xff) as u8;
    key[offset + 1] = (key[offset + 1] & 0xf0) | ((value >> 8) as u8 & 0x0f);
  }

  #[test]
  fn encapsulation_key_coefficient_equal_to_q_is_rejected() {
    let (_, mut ek) = generate_keypair();
    set_first_coefficient(&mut ek, 0, MLKEM_Q);
    assert!(validate_encapsulation_key(&ek).is_err());
    assert!(encapsulate_shared_secret(&ek).is_err());
  }

  #[test]
  fn encapsulation_key_coefficient_q_minus_one_is_accepted() {
    let (_, mut ek) = generate_keypair();
    set_first_coefficient(&mut ek, 0, MLKEM_Q - 1);
    validate_encapsulation_key(&ek).expect("q - 1 is in range");
    encapsulate_shared_secret(&ek).expect("encapsulate");
  }

  #[test]
  fn encapsulation_key_rho_is_not_range_checked() {
    let (_, mut ek) = generate_keypair();
    for byte in &mut ek[POLY_VECTOR_BYTES..] {
      *byte = 0xff;
    }
    validate_encapsulation_key(&ek).expect("rho is an arbitrary seed");
  }

  #[test]
  fn encapsulation_key_wrong_length_is_rejected() {
    let (_, ek) = generate_keypair();
    assert!(encapsulate_shared_secret(&ek[..ENCAPSULATION_KEY_LEN - 1]).is_err());
    let mut long = ek.clone();
    long.push(0);
    assert!(encapsulate_shared_secret(&long).is_err());
  }

  #[test]
  fn decapsulation_key_modified_hash_is_rejected() {
    let (mut dk, ek) = generate_keypair();
    let (ct, _) = encapsulate_shared_secret(&ek).expect("encapsulate");
    dk[DK_EK_END] ^= 0x01;
    assert!(validate_decapsulation_key(&dk).is_err());
    assert!(decapsulate_shared_secret(&dk, &ct).is_err());
    assert!(encapsulation_key_from_decapsulation_key(&dk).is_err());
  }

  #[test]
  fn decapsulation_key_modified_embedded_ek_is_rejected() {
    let (mut dk, _) = generate_keypair();
    dk[DK_EK_START + 5] ^= 0x01;
    assert!(validate_decapsulation_key(&dk).is_err());
  }

  #[test]
  fn decapsulation_key_out_of_range_embedded_ek_is_rejected_even_with_matching_hash() {
    let (mut dk, _) = generate_keypair();
    set_first_coefficient(&mut dk, DK_EK_START, 0x0fff);
    let hash = Sha3_256::digest(&dk[DK_EK_START..DK_EK_END]);
    dk[DK_EK_END..DK_HASH_END].copy_from_slice(&hash);
    let error = validate_decapsulation_key(&dk).expect_err("must reject");
    assert!(error.contains("embedded encapsulation key"));
  }

  #[test]
  fn decapsulation_key_wrong_length_is_rejected() {
    let (dk, ek) = generate_keypair();
    let (ct, _) = encapsulate_shared_secret(&ek).expect("encapsulate");
    assert!(decapsulate_shared_secret(&dk[..DECAPSULATION_KEY_LEN - 1], &ct).is_err());
    let mut long = dk.clone();
    long.push(0);
    assert!(decapsulate_shared_secret(&long, &ct).is_err());
  }
}
