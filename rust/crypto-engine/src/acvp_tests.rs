//! NIST ACVP reference vectors for the ML-KEM-768 (FIPS 203) and ML-DSA-65 (FIPS 204) wrappers.
//!
//! Source: https://github.com/usnistgov/ACVP-Server at commit
//! 3adf0837732eab0f801b387692b2db2166687208, files
//! `gen-val/json-files/{ML-KEM-keyGen-FIPS203, ML-KEM-encapDecap-FIPS203, ML-DSA-keyGen-FIPS204,
//! ML-DSA-sigGen-FIPS204, ML-DSA-sigVer-FIPS204}/internalProjection.json`.
//! `testdata/acvp/extract.py` keeps only the ML-KEM-768 / ML-DSA-65 groups the wrappers support
//! (ML-DSA: external interface, pure, no external mu) and copies values verbatim.
use crate::{mlkem768, sign};
use serde_json::Value;
use std::path::PathBuf;

fn load(name: &str) -> Value {
  let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("testdata/acvp").join(name);
  let raw = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
  serde_json::from_str(&raw).expect("parse ACVP vector file")
}

fn groups(doc: &Value) -> &Vec<Value> {
  doc["testGroups"].as_array().expect("testGroups")
}

fn tests(group: &Value) -> &Vec<Value> {
  group["tests"].as_array().expect("tests")
}

fn bytes(test: &Value, field: &str) -> Vec<u8> {
  let value = test[field].as_str().unwrap_or_else(|| panic!("tc {} missing {field}", test["tcId"]));
  hex::decode(value).unwrap_or_else(|e| panic!("tc {} field {field}: {e}", test["tcId"]))
}

fn flag(value: &Value, field: &str) -> bool {
  value[field].as_bool().unwrap_or_else(|| panic!("missing boolean {field}"))
}

fn text<'a>(value: &'a Value, field: &str) -> &'a str {
  value[field].as_str().unwrap_or_else(|| panic!("missing string {field}"))
}

fn group_by_function<'a>(doc: &'a Value, function: &str) -> &'a Value {
  groups(doc)
    .iter()
    .find(|g| g["function"] == function)
    .unwrap_or_else(|| panic!("no {function} group"))
}

#[test]
fn mlkem768_keygen_matches_acvp() {
  let doc = load("mlkem768_keygen.json");
  let mut count = 0;
  for group in groups(&doc) {
    assert_eq!(text(group, "parameterSet"), "ML-KEM-768");
    for test in tests(group) {
      let (dk, ek) = mlkem768::acvp::keygen(&bytes(test, "d"), &bytes(test, "z")).expect("keygen");
      assert_eq!(ek, bytes(test, "ek"), "tc {} ek", test["tcId"]);
      assert_eq!(dk, bytes(test, "dk"), "tc {} dk", test["tcId"]);
      mlkem768::validate_encapsulation_key(&ek).expect("generated ek passes §7.2");
      mlkem768::validate_decapsulation_key(&dk).expect("generated dk passes §7.3");
      count += 1;
    }
  }
  assert_eq!(count, 25);
}

#[test]
fn mlkem768_encapsulation_matches_acvp() {
  let doc = load("mlkem768_encap_decap.json");
  let group = group_by_function(&doc, "encapsulation");
  assert_eq!(tests(group).len(), 25);
  for test in tests(group) {
    let (c, k) = mlkem768::acvp::encapsulate(&bytes(test, "ek"), &bytes(test, "m")).expect("encapsulate");
    assert_eq!(c, bytes(test, "c"), "tc {} c", test["tcId"]);
    assert_eq!(k, bytes(test, "k"), "tc {} k", test["tcId"]);
    let decapsulated = mlkem768::decapsulate_shared_secret(&bytes(test, "dk"), &c).expect("decapsulate");
    assert_eq!(decapsulated, k, "tc {} decapsulated k", test["tcId"]);
  }
}

/// Includes modified ciphertexts: FIPS 203 implicit rejection must return the vector's `K_bar`.
#[test]
fn mlkem768_decapsulation_matches_acvp() {
  let doc = load("mlkem768_encap_decap.json");
  let group = group_by_function(&doc, "decapsulation");
  let cases = tests(group);
  assert_eq!(cases.len(), 10);
  assert!(cases.iter().any(|t| !flag(t, "testPassed")), "expected modified-ciphertext cases");
  for test in cases {
    let k = mlkem768::decapsulate_shared_secret(&bytes(test, "dk"), &bytes(test, "c")).expect("decapsulate");
    assert_eq!(k, bytes(test, "k"), "tc {} ({})", test["tcId"], text(test, "reason"));
  }
}

#[test]
fn mlkem768_encapsulation_key_check_matches_acvp() {
  let doc = load("mlkem768_encap_decap.json");
  let group = group_by_function(&doc, "encapsulationKeyCheck");
  let mut rejected = 0;
  for test in tests(group) {
    let ek = bytes(test, "ek");
    let expected_valid = flag(test, "testPassed");
    let reason = text(test, "reason");
    assert_eq!(mlkem768::validate_encapsulation_key(&ek).is_ok(), expected_valid, "tc {} ({reason})", test["tcId"]);
    assert_eq!(
      mlkem768::encapsulate_shared_secret(&ek).is_ok(),
      expected_valid,
      "tc {} encapsulate ({reason})",
      test["tcId"]
    );
    if !expected_valid {
      rejected += 1;
    }
  }
  assert_eq!(rejected, 5);
}

#[test]
fn mlkem768_decapsulation_key_check_matches_acvp() {
  let doc = load("mlkem768_encap_decap.json");
  let group = group_by_function(&doc, "decapsulationKeyCheck");
  let mut rejected = 0;
  for test in tests(group) {
    let dk = bytes(test, "dk");
    let expected_valid = flag(test, "testPassed");
    let reason = text(test, "reason");
    assert_eq!(mlkem768::validate_decapsulation_key(&dk).is_ok(), expected_valid, "tc {} ({reason})", test["tcId"]);
    assert_eq!(
      mlkem768::encapsulation_key_from_decapsulation_key(&dk).is_ok(),
      expected_valid,
      "tc {} import ({reason})",
      test["tcId"]
    );
    let ciphertext = [0u8; mlkem768::CIPHERTEXT_LEN];
    assert_eq!(
      mlkem768::decapsulate_shared_secret(&dk, &ciphertext).is_ok(),
      expected_valid,
      "tc {} decapsulate ({reason})",
      test["tcId"]
    );
    if !expected_valid {
      rejected += 1;
    }
  }
  assert_eq!(rejected, 5);
}

#[test]
fn mldsa65_keygen_matches_acvp() {
  let doc = load("mldsa65_keygen.json");
  let mut count = 0;
  for group in groups(&doc) {
    assert_eq!(text(group, "parameterSet"), "ML-DSA-65");
    for test in tests(group) {
      let (pk, sk) = sign::acvp::keygen(&bytes(test, "seed")).expect("keygen");
      assert_eq!(pk, bytes(test, "pk"), "tc {} pk", test["tcId"]);
      assert_eq!(sk, bytes(test, "sk"), "tc {} sk", test["tcId"]);
      count += 1;
    }
  }
  assert_eq!(count, 25);
}

#[test]
fn mldsa65_siggen_matches_acvp() {
  let doc = load("mldsa65_siggen.json");
  let mut deterministic = 0;
  let mut hedged = 0;
  for group in groups(&doc) {
    assert_eq!(text(group, "parameterSet"), "ML-DSA-65");
    let is_deterministic = flag(group, "deterministic");
    for test in tests(group) {
      let rnd = (!is_deterministic).then(|| bytes(test, "rnd"));
      let signature = sign::acvp::sign(
        &bytes(test, "sk"),
        &bytes(test, "message"),
        &bytes(test, "context"),
        rnd.as_deref(),
      )
      .expect("sign");
      assert_eq!(signature.len(), sign::MLDSA65_SIGNATURE_LEN);
      assert_eq!(signature, bytes(test, "signature"), "tc {} signature", test["tcId"]);
      if is_deterministic {
        deterministic += 1;
      } else {
        hedged += 1;
      }
    }
  }
  assert_eq!((deterministic, hedged), (15, 15));
}

#[test]
fn mldsa65_sigver_matches_acvp() {
  let doc = load("mldsa65_sigver.json");
  let mut count = 0;
  for group in groups(&doc) {
    assert_eq!(text(group, "parameterSet"), "ML-DSA-65");
    for test in tests(group) {
      let verified = sign::mldsa65_verify_with_context(
        &bytes(test, "pk"),
        &bytes(test, "message"),
        &bytes(test, "signature"),
        &bytes(test, "context"),
      )
      .expect("verify");
      assert_eq!(verified, flag(test, "testPassed"), "tc {} ({})", test["tcId"], text(test, "reason"));
      count += 1;
    }
  }
  assert_eq!(count, 15);
}

/// Deterministic signatures with an empty context must match the public seed-based wrapper.
#[test]
fn mldsa65_seed_wrappers_agree_with_expanded_key_path() {
  let doc = load("mldsa65_keygen.json");
  let test = &tests(&groups(&doc)[0])[0];
  let seed = bytes(test, "seed");
  let message = b"okkey acvp cross-check";
  let from_seed = sign::mldsa65_sign_deterministic(&seed, message).expect("seed sign");
  let from_sk = sign::acvp::sign(&bytes(test, "sk"), message, &[], None).expect("sk sign");
  assert_eq!(from_seed, from_sk);
  assert!(sign::mldsa65_verify(&bytes(test, "pk"), message, &from_seed).expect("verify"));
}
