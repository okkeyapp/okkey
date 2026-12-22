use ed25519_dalek::{SecretKey, Signature, Signer, SigningKey, Verifier, VerifyingKey};
use ml_dsa::{
  signature::rand_core as ml_dsa_rand_core,
  EncodedVerifyingKey, ExpandedSigningKey, Keypair as MlDsaKeypair, MlDsa65, Signature as MlDsaSignature,
  SigningKey as MlDsaSigningKey, VerifyingKey as MlDsaVerifyingKey,
};
use rand::rngs::OsRng;
use rand::RngCore;
use sha2::{Digest, Sha256};

pub const HYBRID_SIGNATURE_CONTEXT_MAX_LEN: usize = 255;
pub const HYBRID_SIGNATURE_SIGNER_PQ_KEY_MAX_LEN: usize = 4096;
pub const ED25519_SIGNATURE_LEN: usize = 64;
pub const MLDSA65_SEED_LEN: usize = 32;
/// FIPS 204 ML-DSA-65 public key (`pk`) length.
pub const MLDSA65_PUBLIC_KEY_LEN: usize = 1952;
/// FIPS 204 ML-DSA-65 signature length.
pub const MLDSA65_SIGNATURE_LEN: usize = 3309;
pub const HYBRID_SIGNATURE_V2_LEN: usize = ED25519_SIGNATURE_LEN + MLDSA65_SIGNATURE_LEN;
const HYBRID_SIGNATURE_DOMAIN_TAG: &[u8] = b"okkey-hybrid-signature-v1";
const HYBRID_SIGNATURE_DOMAIN_TAG_V2: &[u8] = b"okkey-hybrid-signature-v2";

pub fn generate_keypair() -> (Vec<u8>, Vec<u8>) {
  let mut sk_bytes = [0u8; 32];
  OsRng.fill_bytes(&mut sk_bytes);
  let signing_key = SigningKey::from_bytes(&sk_bytes);
  let verify_key = signing_key.verifying_key();
  (signing_key.to_bytes().to_vec(), verify_key.to_bytes().to_vec())
}

pub fn public_key(seed: &[u8]) -> Result<Vec<u8>, String> {
  let seed: SecretKey = seed.try_into().map_err(|_| "invalid private key")?;
  let signing_key = SigningKey::from_bytes(&seed);
  Ok(signing_key.verifying_key().to_bytes().to_vec())
}

pub fn sign(private_key: &[u8], message: &[u8]) -> Result<Vec<u8>, String> {
  let private_key: SecretKey = private_key.try_into().map_err(|_| "invalid private key")?;
  let signing_key = SigningKey::from_bytes(&private_key);
  let signature: Signature = signing_key.sign(message);
  Ok(signature.to_bytes().to_vec())
}

pub fn verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, String> {
  let verifying_key = VerifyingKey::from_bytes(public_key.try_into().map_err(|_| "invalid public key")?)
    .map_err(|e| e.to_string())?;
  let signature_bytes: [u8; ED25519_SIGNATURE_LEN] =
    signature.try_into().map_err(|_| "invalid signature")?;
  let signature = Signature::from_bytes(&signature_bytes);
  Ok(verifying_key.verify(message, &signature).is_ok())
}

fn build_hybrid_message_v1(
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
) -> Result<Vec<u8>, String> {
  if signer_pq_public_key.is_empty() {
    return Err("invalid signer pq public key".to_string());
  }
  if signer_pq_public_key.len() > HYBRID_SIGNATURE_SIGNER_PQ_KEY_MAX_LEN {
    return Err("signer pq public key too large".to_string());
  }
  if context.is_empty() {
    return Err("invalid hybrid signature context".to_string());
  }
  if context.len() > HYBRID_SIGNATURE_CONTEXT_MAX_LEN {
    return Err("hybrid signature context too large".to_string());
  }

  let mut payload_hash = Sha256::new();
  payload_hash.update(message);
  let payload_hash = payload_hash.finalize();

  let mut preimage = Vec::with_capacity(
    HYBRID_SIGNATURE_DOMAIN_TAG.len()
      + 1
      + context.len()
      + 2
      + signer_pq_public_key.len()
      + payload_hash.len(),
  );
  preimage.extend_from_slice(HYBRID_SIGNATURE_DOMAIN_TAG);
  preimage.push(context.len() as u8);
  preimage.extend_from_slice(context);
  preimage.extend_from_slice(&(signer_pq_public_key.len() as u16).to_be_bytes());
  preimage.extend_from_slice(signer_pq_public_key);
  preimage.extend_from_slice(payload_hash.as_slice());

  let mut digest = Sha256::new();
  digest.update(preimage);
  Ok(digest.finalize().to_vec())
}

pub fn hybrid_sign_v1(
  private_key: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
) -> Result<Vec<u8>, String> {
  let hybrid_message = build_hybrid_message_v1(signer_pq_public_key, context, message)?;
  sign(private_key, &hybrid_message)
}

pub fn hybrid_verify_v1(
  public_key: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
  signature: &[u8],
) -> Result<bool, String> {
  let hybrid_message = build_hybrid_message_v1(signer_pq_public_key, context, message)?;
  verify(public_key, &hybrid_message, signature)
}

fn mldsa_seed(bytes: &[u8]) -> Result<ml_dsa::Seed, String> {
  ml_dsa::Seed::try_from(bytes).map_err(|_| "invalid ml-dsa seed".to_string())
}

fn mldsa_signing_key(seed: &[u8]) -> Result<MlDsaSigningKey<MlDsa65>, String> {
  Ok(MlDsaSigningKey::<MlDsa65>::from_seed(&mldsa_seed(seed)?))
}

/// Adapts OS CSPRNG (`rand` 0.8 / `getrandom`) to `ml-dsa`'s `rand_core` 0.10 `TryCryptoRng`.
struct MlDsaOsRng;

impl ml_dsa_rand_core::TryRng for MlDsaOsRng {
  type Error = core::convert::Infallible;

  fn try_next_u32(&mut self) -> Result<u32, Self::Error> {
    let mut bytes = [0u8; 4];
    OsRng.fill_bytes(&mut bytes);
    Ok(u32::from_le_bytes(bytes))
  }

  fn try_next_u64(&mut self) -> Result<u64, Self::Error> {
    let mut bytes = [0u8; 8];
    OsRng.fill_bytes(&mut bytes);
    Ok(u64::from_le_bytes(bytes))
  }

  fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), Self::Error> {
    OsRng.fill_bytes(dest);
    Ok(())
  }
}

impl ml_dsa_rand_core::TryCryptoRng for MlDsaOsRng {}

fn encode_mldsa65_signature(signature: MlDsaSignature<MlDsa65>) -> Result<Vec<u8>, String> {
  let encoded = signature.encode();
  if encoded.as_slice().len() != MLDSA65_SIGNATURE_LEN {
    return Err("unexpected ml-dsa signature length".to_string());
  }
  Ok(encoded.as_slice().to_vec())
}

pub fn mldsa65_public_key(seed: &[u8]) -> Result<Vec<u8>, String> {
  let signing_key = mldsa_signing_key(seed)?;
  Ok(MlDsaKeypair::verifying_key(&signing_key).encode().as_slice().to_vec())
}

pub fn mldsa65_generate_keypair() -> Result<(Vec<u8>, Vec<u8>), String> {
  let mut seed = [0u8; MLDSA65_SEED_LEN];
  OsRng.fill_bytes(&mut seed);
  let public_key = mldsa65_public_key(&seed)?;
  Ok((seed.to_vec(), public_key))
}

fn check_mldsa_context(context: &[u8]) -> Result<(), String> {
  if context.len() > HYBRID_SIGNATURE_CONTEXT_MAX_LEN {
    return Err("ml-dsa context too large".to_string());
  }
  Ok(())
}

/// FIPS 204 ML-DSA.Sign (hedged): `rnd` is drawn once from `rng`.
fn mldsa65_sign_hedged_with_rng<R: ml_dsa_rand_core::TryCryptoRng + ?Sized>(
  signing_key: &ExpandedSigningKey<MlDsa65>,
  message: &[u8],
  context: &[u8],
  rng: &mut R,
) -> Result<Vec<u8>, String> {
  check_mldsa_context(context)?;
  let signature = signing_key
    .sign_randomized(message, context, rng)
    .map_err(|_| "ml-dsa hedged sign failed".to_string())?;
  encode_mldsa65_signature(signature)
}

/// FIPS 204 ML-DSA.Sign (deterministic variant, `rnd` = 0^32).
fn mldsa65_sign_deterministic_expanded(
  signing_key: &ExpandedSigningKey<MlDsa65>,
  message: &[u8],
  context: &[u8],
) -> Result<Vec<u8>, String> {
  check_mldsa_context(context)?;
  let signature = signing_key
    .sign_deterministic(message, context)
    .map_err(|_| "ml-dsa deterministic sign failed".to_string())?;
  encode_mldsa65_signature(signature)
}

/// Default ML-DSA-65 signing: FIPS 204 hedged (randomized) mode with fresh CSPRNG `rnd`.
///
/// Wire format matches deterministic signatures; verification uses [`mldsa65_verify`].
pub fn mldsa65_sign(seed: &[u8], message: &[u8]) -> Result<Vec<u8>, String> {
  let signing_key = mldsa_signing_key(seed)?;
  mldsa65_sign_hedged_with_rng(signing_key.expanded_key(), message, &[], &mut MlDsaOsRng)
}

/// Optional FIPS 204 deterministic ML-DSA.Sign (`rnd` all zeros), empty context.
///
/// Intended for NIST ACVP / test vectors. Production paths should use [`mldsa65_sign`].
pub fn mldsa65_sign_deterministic(seed: &[u8], message: &[u8]) -> Result<Vec<u8>, String> {
  mldsa65_sign_deterministic_with_context(seed, message, &[])
}

/// Optional FIPS 204 deterministic ML-DSA.Sign with an explicit context string.
///
/// Context must be at most 255 bytes (FIPS 204). Production paths should use [`mldsa65_sign`].
pub fn mldsa65_sign_deterministic_with_context(
  seed: &[u8],
  message: &[u8],
  context: &[u8],
) -> Result<Vec<u8>, String> {
  let signing_key = mldsa_signing_key(seed)?;
  mldsa65_sign_deterministic_expanded(signing_key.expanded_key(), message, context)
}

/// FIPS 204 ML-DSA.Verify with an empty context string.
pub fn mldsa65_verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, String> {
  mldsa65_verify_with_context(public_key, message, signature, &[])
}

/// FIPS 204 ML-DSA.Verify with an explicit context string (at most 255 bytes).
pub fn mldsa65_verify_with_context(
  public_key: &[u8],
  message: &[u8],
  signature: &[u8],
  context: &[u8],
) -> Result<bool, String> {
  check_mldsa_context(context)?;
  if public_key.len() != MLDSA65_PUBLIC_KEY_LEN {
    return Err("invalid ml-dsa public key".to_string());
  }
  if signature.len() != MLDSA65_SIGNATURE_LEN {
    return Ok(false);
  }
  let encoded_key = EncodedVerifyingKey::<MlDsa65>::try_from(public_key)
    .map_err(|_| "invalid ml-dsa public key".to_string())?;
  let verifying_key = MlDsaVerifyingKey::<MlDsa65>::decode(&encoded_key);
  let parsed = match MlDsaSignature::<MlDsa65>::try_from(signature) {
    Ok(signature) => signature,
    Err(_) => return Ok(false),
  };
  Ok(verifying_key.verify_with_context(message, context, &parsed))
}

fn build_hybrid_message_v2(
  signer_pq_public_key: &[u8],
  signer_mldsa_public_key: &[u8],
  context: &[u8],
  message: &[u8],
) -> Result<Vec<u8>, String> {
  if signer_pq_public_key.is_empty() {
    return Err("invalid signer pq public key".to_string());
  }
  if signer_pq_public_key.len() > HYBRID_SIGNATURE_SIGNER_PQ_KEY_MAX_LEN {
    return Err("signer pq public key too large".to_string());
  }
  if signer_mldsa_public_key.len() != MLDSA65_PUBLIC_KEY_LEN {
    return Err("invalid signer ml-dsa public key".to_string());
  }
  if context.is_empty() {
    return Err("invalid hybrid signature context".to_string());
  }
  if context.len() > HYBRID_SIGNATURE_CONTEXT_MAX_LEN {
    return Err("hybrid signature context too large".to_string());
  }

  let mut payload_hash = Sha256::new();
  payload_hash.update(message);
  let payload_hash = payload_hash.finalize();

  let mut preimage = Vec::with_capacity(
    HYBRID_SIGNATURE_DOMAIN_TAG_V2.len()
      + 1
      + context.len()
      + 2
      + signer_pq_public_key.len()
      + 2
      + signer_mldsa_public_key.len()
      + payload_hash.len(),
  );
  preimage.extend_from_slice(HYBRID_SIGNATURE_DOMAIN_TAG_V2);
  preimage.push(context.len() as u8);
  preimage.extend_from_slice(context);
  preimage.extend_from_slice(&(signer_pq_public_key.len() as u16).to_be_bytes());
  preimage.extend_from_slice(signer_pq_public_key);
  preimage.extend_from_slice(&(signer_mldsa_public_key.len() as u16).to_be_bytes());
  preimage.extend_from_slice(signer_mldsa_public_key);
  preimage.extend_from_slice(payload_hash.as_slice());

  let mut digest = Sha256::new();
  digest.update(preimage);
  Ok(digest.finalize().to_vec())
}

/// Ed25519 signature (64 bytes) followed by an ML-DSA-65 signature.
/// Both signatures cover the same v2 digest. Verification requires both.
pub fn hybrid_sign_v2(
  ed25519_private_key: &[u8],
  mldsa_seed: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
) -> Result<Vec<u8>, String> {
  let mldsa_public_key = mldsa65_public_key(mldsa_seed)?;
  let digest = build_hybrid_message_v2(signer_pq_public_key, &mldsa_public_key, context, message)?;
  let ed25519_signature = sign(ed25519_private_key, &digest)?;
  let mldsa_signature = mldsa65_sign(mldsa_seed, &digest)?;
  let mut out = Vec::with_capacity(HYBRID_SIGNATURE_V2_LEN);
  out.extend_from_slice(&ed25519_signature);
  out.extend_from_slice(&mldsa_signature);
  Ok(out)
}

pub fn hybrid_verify_v2(
  ed25519_public_key: &[u8],
  mldsa_public_key: &[u8],
  signer_pq_public_key: &[u8],
  context: &[u8],
  message: &[u8],
  signature: &[u8],
) -> Result<bool, String> {
  if signature.len() != HYBRID_SIGNATURE_V2_LEN {
    return Ok(false);
  }
  let digest = build_hybrid_message_v2(signer_pq_public_key, mldsa_public_key, context, message)?;
  let ed25519_ok = verify(
    ed25519_public_key,
    &digest,
    &signature[..ED25519_SIGNATURE_LEN],
  )?;
  if !ed25519_ok {
    return Ok(false);
  }
  mldsa65_verify(
    mldsa_public_key,
    &digest,
    &signature[ED25519_SIGNATURE_LEN..],
  )
}

/// Deterministic entrypoints for NIST ACVP vectors. Test builds only: production signing always
/// starts from a 32-byte seed and draws `rnd` from the OS RNG.
#[cfg(test)]
pub(crate) mod acvp {
  use super::*;
  use ml_dsa::ExpandedSigningKeyBytes;

  /// Yields a fixed 32-byte `rnd` so the hedged signing path can be replayed against vectors.
  struct FixedRnd([u8; 32]);

  impl ml_dsa_rand_core::TryRng for FixedRnd {
    type Error = core::convert::Infallible;

    fn try_next_u32(&mut self) -> Result<u32, Self::Error> {
      unreachable!("ml-dsa draws rnd with fill_bytes")
    }

    fn try_next_u64(&mut self) -> Result<u64, Self::Error> {
      unreachable!("ml-dsa draws rnd with fill_bytes")
    }

    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), Self::Error> {
      assert_eq!(dest.len(), self.0.len(), "ml-dsa rnd must be 32 bytes");
      dest.copy_from_slice(&self.0);
      Ok(())
    }
  }

  impl ml_dsa_rand_core::TryCryptoRng for FixedRnd {}

  #[allow(deprecated)]
  fn decode_expanded(sk: &[u8]) -> Result<ExpandedSigningKey<MlDsa65>, String> {
    let bytes = ExpandedSigningKeyBytes::<MlDsa65>::try_from(sk)
      .map_err(|_| "invalid ml-dsa expanded signing key length".to_string())?;
    Ok(ExpandedSigningKey::<MlDsa65>::from_expanded(&bytes))
  }

  /// ML-DSA.KeyGen_internal(xi) -> (pk, sk) through the production seed wrappers.
  #[allow(deprecated)]
  pub(crate) fn keygen(xi: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let public_key = mldsa65_public_key(xi)?;
    let sk = mldsa_signing_key(xi)?.expanded_key().to_expanded();
    Ok((public_key, sk.as_slice().to_vec()))
  }

  /// External/pure ML-DSA.Sign from an expanded `sk`. `rnd = None` selects the deterministic variant.
  pub(crate) fn sign(sk: &[u8], message: &[u8], context: &[u8], rnd: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let signing_key = decode_expanded(sk)?;
    match rnd {
      None => mldsa65_sign_deterministic_expanded(&signing_key, message, context),
      Some(rnd) => {
        let rnd: [u8; 32] = rnd.try_into().map_err(|_| "invalid ml-dsa rnd length".to_string())?;
        mldsa65_sign_hedged_with_rng(&signing_key, message, context, &mut FixedRnd(rnd))
      }
    }
  }
}
