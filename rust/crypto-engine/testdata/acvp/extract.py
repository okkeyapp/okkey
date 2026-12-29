#!/usr/bin/env python3
"""Regenerate the trimmed NIST ACVP vector files used by `src/acvp_tests.rs`.

Downloads `internalProjection.json` (prompt + expected results) from usnistgov/ACVP-Server at a
pinned commit and keeps only the ML-KEM-768 / ML-DSA-65 test groups (and fields) that the
crypto-engine wrappers exercise. Values are copied verbatim; nothing is recomputed.

Usage: python3 extract.py [commit]
"""
import json
import sys
import urllib.request
from pathlib import Path

REPO = "usnistgov/ACVP-Server"
COMMIT = sys.argv[1] if len(sys.argv) > 1 else "3adf0837732eab0f801b387692b2db2166687208"
OUT = Path(__file__).resolve().parent


def fetch(directory):
    path = f"gen-val/json-files/{directory}/internalProjection.json"
    url = f"https://raw.githubusercontent.com/{REPO}/{COMMIT}/{path}"
    with urllib.request.urlopen(url) as response:
        return path, json.load(response)


def trim(directory, out_name, select, fields):
    path, doc = fetch(directory)
    groups = []
    for group in doc["testGroups"]:
        if not select(group):
            continue
        header = {k: v for k, v in group.items() if k != "tests"}
        tests = [{k: t[k] for k in ["tcId", *fields] if k in t} for t in group["tests"]]
        groups.append({**header, "tests": tests})
    if not groups:
        raise SystemExit(f"no matching groups in {path}")
    result = {
        "source": {"repository": f"https://github.com/{REPO}", "commit": COMMIT, "path": path},
        "algorithm": doc["algorithm"],
        "mode": doc["mode"],
        "revision": doc["revision"],
        "vsId": doc["vsId"],
        "testGroups": groups,
    }
    (OUT / out_name).write_text(json.dumps(result, indent=1) + "\n")
    print(out_name, sum(len(g["tests"]) for g in groups), "tests")


def kem768(group):
    return group["parameterSet"] == "ML-KEM-768"


def dsa65_external_pure(group):
    return (
        group["parameterSet"] == "ML-DSA-65"
        and group.get("signatureInterface") == "external"
        and group.get("preHash") == "pure"
        and not group.get("externalMu", False)
        and group.get("cornerCase", "none") == "none"
    )


trim("ML-KEM-keyGen-FIPS203", "mlkem768_keygen.json", kem768, ["d", "z", "ek", "dk"])
trim(
    "ML-KEM-encapDecap-FIPS203",
    "mlkem768_encap_decap.json",
    kem768,
    ["testPassed", "reason", "ek", "dk", "m", "c", "k"],
)
trim(
    "ML-DSA-keyGen-FIPS204",
    "mldsa65_keygen.json",
    lambda g: g["parameterSet"] == "ML-DSA-65",
    ["seed", "pk", "sk"],
)
trim(
    "ML-DSA-sigGen-FIPS204",
    "mldsa65_siggen.json",
    dsa65_external_pure,
    ["sk", "message", "context", "rnd", "signature"],
)
trim(
    "ML-DSA-sigVer-FIPS204",
    "mldsa65_sigver.json",
    dsa65_external_pure,
    ["testPassed", "reason", "pk", "message", "context", "signature"],
)
