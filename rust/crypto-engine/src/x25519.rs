use rand::rngs::OsRng;
use rand::RngCore;
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroize;

pub const PRIVATE_KEY_LEN: usize = 32;
pub const PUBLIC_KEY_LEN: usize = 32;

pub fn generate_keypair() -> (Vec<u8>, Vec<u8>) {
  // Fill via rand 0.8 OsRng: x25519-dalek 3 expects rand_core 0.10 for random_from_rng.
  let mut sk = [0u8; PRIVATE_KEY_LEN];
  OsRng.fill_bytes(&mut sk);
  let secret = StaticSecret::from(sk);
  sk.zeroize();
  let public = PublicKey::from(&secret);
  (secret.to_bytes().to_vec(), public.as_bytes().to_vec())
}

pub fn public_key_from_private(private_key: &[u8]) -> Result<Vec<u8>, String> {
  let mut sk: [u8; PRIVATE_KEY_LEN] = private_key
    .try_into()
    .map_err(|_| "invalid private key")?;
  let secret = StaticSecret::from(sk);
  sk.zeroize();
  let public = PublicKey::from(&secret);
  Ok(public.as_bytes().to_vec())
}

pub fn derive_shared_secret(private_key: &[u8], peer_public_key: &[u8]) -> Result<Vec<u8>, String> {
  let mut sk: [u8; PRIVATE_KEY_LEN] = private_key
    .try_into()
    .map_err(|_| "invalid private key")?;
  let pk: [u8; PUBLIC_KEY_LEN] = peer_public_key.try_into().map_err(|_| "invalid public key")?;
  // `[u8; 32]` is Copy, so the local array still holds the scalar after `from`.
  let secret = StaticSecret::from(sk);
  sk.zeroize();
  let peer_public = PublicKey::from(pk);
  let shared = secret.diffie_hellman(&peer_public);
  Ok(shared.as_bytes().to_vec())
}
