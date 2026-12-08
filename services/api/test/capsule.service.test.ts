import assert from "node:assert/strict";
import test from "node:test";
import { CapsuleService, CapsuleServiceError } from "../src/capsule/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

test("createCapsule rejects disallowed crypto profile", async () => {
  const service = new CapsuleService({
    db: {
      transaction: async () => {
        throw new Error("db should not be called");
      },
      query: async () => {
        throw new Error("db should not be called");
      },
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
    },
    config: createTestApiConfig({
      allowedCryptoProfileVersions: [2],
    }),
  });

  await assert.rejects(
    () =>
      service.createCapsule("1000000000000000001", "1000000000000000003", {
        type: "item",
        encryptedPayload: {
          crypto_version: 1,
          algorithm: "opaque",
          payload: Buffer.from("cipher").toString("base64"),
          meta: {},
        },
      }),
    (err: unknown) =>
      err instanceof CapsuleServiceError && err.code === "CRYPTO_PROFILE_NOT_ALLOWED",
  );
});

test("createCapsule rejects unsafe key transport mode", async () => {
  const service = new CapsuleService({
    db: {
      transaction: async () => {
        throw new Error("db should not be called");
      },
      query: async () => {
        throw new Error("db should not be called");
      },
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
    },
    config: createTestApiConfig({
      allowedCryptoProfileVersions: [2],
    }),
  });

  await assert.rejects(
    () =>
      service.createCapsule("1000000000000000001", "1000000000000000003", {
        type: "item",
        keyTransportMode: "query",
        encryptedPayload: {
          crypto_version: 2,
          algorithm: "opaque",
          payload: Buffer.from("cipher").toString("base64"),
          meta: {},
        },
      }),
    (err: unknown) =>
      err instanceof CapsuleServiceError && err.code === "CAPSULE_UNSAFE_KEY_TRANSPORT",
  );
});

test("createCapsule rejects hybrid-KEM guest key transport (q2-5 claim-reduce)", async () => {
  const service = new CapsuleService({
    db: {
      transaction: async () => {
        throw new Error("db should not be called");
      },
      query: async () => {
        throw new Error("db should not be called");
      },
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
    },
    config: createTestApiConfig({
      allowedCryptoProfileVersions: [2],
    }),
  });

  await assert.rejects(
    () =>
      service.createCapsule("1000000000000000001", "1000000000000000003", {
        type: "item",
        keyTransportMode: "hybrid_ecc_pq_v1" as "fragment",
        encryptedPayload: {
          crypto_version: 2,
          algorithm: "opaque",
          payload: Buffer.from("cipher").toString("base64"),
          meta: {},
        },
      }),
    (err: unknown) =>
      err instanceof CapsuleServiceError && err.code === "CAPSULE_UNSAFE_KEY_TRANSPORT",
  );
});

test("openCapsule rejects unsafe key transport mode before storage access", async () => {
  const service = new CapsuleService({
    db: {
      transaction: async () => {
        throw new Error("db should not be called");
      },
      query: async () => {
        throw new Error("db should not be called");
      },
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
    },
    config: createTestApiConfig(),
  });

  await assert.rejects(
    () =>
      service.openCapsule(
        "1156820912149501",
        "127.0.0.1",
        undefined,
        undefined,
        "path",
      ),
    (err: unknown) =>
      err instanceof CapsuleServiceError && err.code === "CAPSULE_UNSAFE_KEY_TRANSPORT",
  );
});

test("openCapsule rejects non-UUID guestSessionId before storage access", async () => {
  const service = new CapsuleService({
    db: {
      transaction: async () => {
        throw new Error("db should not be called");
      },
      query: async () => {
        throw new Error("db should not be called");
      },
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
    },
    config: createTestApiConfig(),
  });

  await assert.rejects(
    () =>
      service.openCapsule(
        "1156820912149501",
        "127.0.0.1",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "guest-1730000000000-k3j8s2abcd",
      ),
    (err: unknown) =>
      err instanceof CapsuleServiceError && err.code === "INVALID_GUEST_SESSION_ID",
  );
});

test("createCapsule strict mode rejects actor without PQ capability", async () => {
  const service = new CapsuleService({
    db: {
      transaction: async () => {
        throw new Error("db should not be called");
      },
      query: async () => {
        throw new Error("db should not be called");
      },
    },
    users: {
      findById: async () => ({
        id: "1000000000000000003",
        email: "u1@okkey.local",
        publicKey: "pk",
        publicPqKey: null,
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
    },
    config: createTestApiConfig({
      allowedCryptoProfileVersions: [2],
      cryptoRolloutMode: "strict",
    }),
  });

  await assert.rejects(
    () =>
      service.createCapsule("1000000000000000001", "1000000000000000003", {
        type: "item",
        encryptedPayload: {
          crypto_version: 2,
          algorithm: "opaque",
          payload: Buffer.from("cipher").toString("base64"),
          meta: {},
        },
      }),
    (err: unknown) =>
      err instanceof CapsuleServiceError && err.code === "CRYPTO_CAPABILITY_REQUIRED",
  );
});

test("createCapsule compat mode continues when actor has no PQ capability", async () => {
  const service = new CapsuleService({
    db: {
      transaction: async () => {
        throw new Error("db called after capability check");
      },
      query: async () => {
        throw new Error("db called after capability check");
      },
    },
    users: {
      findById: async () => ({
        id: "1000000000000000003",
        email: "u1@okkey.local",
        publicKey: "pk",
        publicPqKey: null,
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
    },
    config: createTestApiConfig({
      allowedCryptoProfileVersions: [2],
      cryptoRolloutMode: "compat",
    }),
  });

  await assert.rejects(
    () =>
      service.createCapsule("1000000000000000001", "1000000000000000003", {
        type: "item",
        encryptedPayload: {
          crypto_version: 2,
          algorithm: "opaque",
          payload: Buffer.from("cipher").toString("base64"),
          meta: {},
        },
      }),
    (err: unknown) =>
      err instanceof Error && err.message === "db called after capability check",
  );
});
