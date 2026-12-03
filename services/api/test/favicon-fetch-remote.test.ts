import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import {
  bytesEqual,
  declaredImageEdgesAllowed,
  expandFaviconProbeUrls,
  extractIconCandidatesFromHtml,
  faviconLookupProbeUrls,
  hostsFromUrls,
  isAllowedFaviconFetchUrl,
  isDisallowedResolvedAddress,
  isHostSuitableForFaviconLookup,
  looksLikeImageBytes,
  MAX_FAVICON_RESPONSE_BYTES,
  MAX_FAVICON_SOURCE_EDGE_PX,
  orderHtmlIconCandidates,
  faviconProviderFetchesOnServer,
  parseFaviconProvider,
  registrableDomainFromHost,
  fetchRemoteFaviconBytes,
  fetchRemoteFaviconBytesFromUrls,
  setFaviconHostResolverForTests,
  setFaviconOutboundRequestForTests,
  type FaviconOutboundRequest,
} from "../src/favicon/fetch-remote.ts";

afterEach(() => {
  setFaviconHostResolverForTests(null);
  setFaviconOutboundRequestForTests(null);
});

function mockOutbound(
  handler: (url: URL, pinnedAddress: string) => {
    status: number;
    headers?: Record<string, string>;
    body?: Uint8Array | null;
  },
): { requested: Array<{ href: string; pinnedAddress: string }> } {
  const requested: Array<{ href: string; pinnedAddress: string }> = [];
  const request: FaviconOutboundRequest = async (url, options) => {
    requested.push({ href: url.href, pinnedAddress: options.pinned.address });
    const result = handler(url, options.pinned.address);
    const body = result.body ?? null;
    return {
      status: result.status,
      headers: result.headers ?? {},
      readBody: async (maxBytes) => {
        if (!body) {
          return new Uint8Array();
        }
        if (body.byteLength > maxBytes) {
          return null;
        }
        return body;
      },
    };
  };
  setFaviconOutboundRequestForTests(request);
  return { requested };
}

function pngBytes(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  bytes[2] = 0x4e;
  bytes[3] = 0x47;
  return bytes;
}

describe("hostsFromUrls", () => {
  test("returns hosts in URL list order", () => {
    assert.deepEqual(
      hostsFromUrls(["https://gog.ru", "https://google.com"]),
      ["gog.ru", "google.com"],
    );
  });

  test("skips unsuitable hosts but keeps order", () => {
    assert.deepEqual(
      hostsFromUrls(["http://localhost:3000", "https://google.com", "192.168.0.1"]),
      ["google.com"],
    );
  });

  test("skips localhost-like and IPv6 literal hosts", () => {
    assert.deepEqual(
      hostsFromUrls([
        "https://localhost.localdomain",
        "https://app.localhost",
        "http://[::1]/",
        "https://example.com",
      ]),
      ["example.com"],
    );
  });
});

describe("expandFaviconProbeUrls", () => {
  test("expands full URL → origin root → registrable domain root", () => {
    assert.deepEqual(expandFaviconProbeUrls("https://docs.github.com/en/get-started"), [
      "https://docs.github.com/en/get-started",
      "https://docs.github.com/",
      "https://github.com/",
    ]);
  });

  test("dedupes when host is already the registrable domain", () => {
    assert.deepEqual(expandFaviconProbeUrls("https://github.com/okkeyapp/okkey"), [
      "https://github.com/okkeyapp/okkey",
      "https://github.com/",
    ]);
  });

  test("handles multi-part public suffixes", () => {
    assert.deepEqual(expandFaviconProbeUrls("https://foo.bar.co.uk/path"), [
      "https://foo.bar.co.uk/path",
      "https://foo.bar.co.uk/",
      "https://bar.co.uk/",
    ]);
  });
});

describe("registrableDomainFromHost", () => {
  test("returns eTLD+1", () => {
    assert.equal(registrableDomainFromHost("docs.github.com"), "github.com");
    assert.equal(registrableDomainFromHost("login.microsoftonline.com"), "microsoftonline.com");
    assert.equal(registrableDomainFromHost("github.com"), "github.com");
  });
});

describe("extractIconCandidatesFromHtml", () => {
  test("parses icon and apple-touch-icon link tags", () => {
    const html = `
      <html><head>
        <link rel="stylesheet" href="/app.css">
        <link rel="shortcut icon" href="/legacy.ico">
        <link rel="icon" type="image/png" sizes="32x32" href="/icon-32.png">
        <link rel="apple-touch-icon" sizes="180x180" href="https://cdn.example.com/apple.png">
      </head></html>
    `;
    const candidates = extractIconCandidatesFromHtml(html, "https://example.com/login");
    assert.deepEqual(
      candidates.map((c) => c.href),
      [
        "https://example.com/legacy.ico",
        "https://example.com/icon-32.png",
        "https://cdn.example.com/apple.png",
      ],
    );
  });
});

describe("isHostSuitableForFaviconLookup", () => {
  test("rejects literals and local names", () => {
    assert.equal(isHostSuitableForFaviconLookup("127.0.0.1"), false);
    assert.equal(isHostSuitableForFaviconLookup("10.0.0.1"), false);
    assert.equal(isHostSuitableForFaviconLookup("::1"), false);
    assert.equal(isHostSuitableForFaviconLookup("[::1]"), false);
    assert.equal(isHostSuitableForFaviconLookup("localhost"), false);
    assert.equal(isHostSuitableForFaviconLookup("localhost.localdomain"), false);
    assert.equal(isHostSuitableForFaviconLookup("foo.localhost"), false);
    assert.equal(isHostSuitableForFaviconLookup("printer.local"), false);
  });

  test("accepts public-looking hostnames", () => {
    assert.equal(isHostSuitableForFaviconLookup("example.com"), true);
    assert.equal(isHostSuitableForFaviconLookup("sub.example.co.uk"), true);
  });
});

describe("isDisallowedResolvedAddress", () => {
  test("rejects loopback, private, link-local, and ULA", () => {
    assert.equal(isDisallowedResolvedAddress("127.0.0.1"), true);
    assert.equal(isDisallowedResolvedAddress("10.0.0.1"), true);
    assert.equal(isDisallowedResolvedAddress("192.168.1.1"), true);
    assert.equal(isDisallowedResolvedAddress("172.16.0.1"), true);
    assert.equal(isDisallowedResolvedAddress("169.254.169.254"), true);
    assert.equal(isDisallowedResolvedAddress("100.64.0.1"), true);
    assert.equal(isDisallowedResolvedAddress("::1"), true);
    assert.equal(isDisallowedResolvedAddress("fe80::1"), true);
    assert.equal(isDisallowedResolvedAddress("fd12:3456:789a::1"), true);
    assert.equal(isDisallowedResolvedAddress("fc00::1"), true);
  });

  test("rejects benchmarking, multicast, reserved, NAT64, and 6to4 ranges", () => {
    assert.equal(isDisallowedResolvedAddress("198.18.0.1"), true);
    assert.equal(isDisallowedResolvedAddress("198.19.255.255"), true);
    assert.equal(isDisallowedResolvedAddress("224.0.0.1"), true);
    assert.equal(isDisallowedResolvedAddress("239.1.2.3"), true);
    assert.equal(isDisallowedResolvedAddress("240.0.0.1"), true);
    assert.equal(isDisallowedResolvedAddress("255.255.255.255"), true);
    assert.equal(isDisallowedResolvedAddress("64:ff9b::c000:201"), true);
    assert.equal(isDisallowedResolvedAddress("2002:cb00:7100::1"), true);
    assert.equal(isDisallowedResolvedAddress("::ffff:198.18.0.1"), true);
  });

  test("allows public addresses", () => {
    assert.equal(isDisallowedResolvedAddress("93.184.216.34"), false);
    assert.equal(isDisallowedResolvedAddress("8.8.8.8"), false);
    assert.equal(isDisallowedResolvedAddress("198.20.0.1"), false);
    assert.equal(isDisallowedResolvedAddress("2001:4860:4860::8888"), false);
  });
});

describe("isAllowedFaviconFetchUrl", () => {
  test("allows default http/https ports only", () => {
    assert.equal(isAllowedFaviconFetchUrl(new URL("https://example.com/favicon.ico")), true);
    assert.equal(isAllowedFaviconFetchUrl(new URL("http://example.com/favicon.ico")), true);
    assert.equal(isAllowedFaviconFetchUrl(new URL("https://example.com:443/favicon.ico")), true);
    assert.equal(isAllowedFaviconFetchUrl(new URL("http://example.com:80/favicon.ico")), true);
    assert.equal(isAllowedFaviconFetchUrl(new URL("https://example.com:8443/favicon.ico")), false);
    assert.equal(isAllowedFaviconFetchUrl(new URL("http://example.com:8080/favicon.ico")), false);
  });
});

describe("bytesEqual", () => {
  test("compares byte arrays", () => {
    const a = new Uint8Array([1, 2, 3]);
    assert.equal(bytesEqual(a, a), true);
    assert.equal(bytesEqual(a, new Uint8Array([1, 2, 3])), true);
    assert.equal(bytesEqual(a, new Uint8Array([1, 2])), false);
  });
});

describe("parseFaviconProvider", () => {
  test("unset or blank defaults to direct", () => {
    assert.equal(parseFaviconProvider(undefined), "direct");
    assert.equal(parseFaviconProvider(""), "direct");
    assert.equal(parseFaviconProvider("   "), "direct");
    assert.equal(faviconProviderFetchesOnServer("direct"), true);
  });

  test("explicit off disables server fetch", () => {
    assert.equal(parseFaviconProvider("off"), "off");
    assert.equal(parseFaviconProvider("OFF"), "off");
    assert.equal(faviconProviderFetchesOnServer("off"), false);
    assert.equal(faviconProviderFetchesOnServer("client"), false);
  });

  test("explicit direct and google opt in to a server fetch", () => {
    assert.equal(parseFaviconProvider("direct"), "direct");
    assert.equal(parseFaviconProvider("DIRECT"), "direct");
    assert.equal(parseFaviconProvider(" direct "), "direct");
    assert.equal(parseFaviconProvider("google"), "google");
    assert.equal(faviconProviderFetchesOnServer("direct"), true);
    assert.equal(faviconProviderFetchesOnServer("google"), true);
  });

  test("accepts client as a non-fetching mode", () => {
    assert.equal(parseFaviconProvider("client"), "client");
    assert.equal(parseFaviconProvider("Client"), "client");
  });

  test("rejects unknown values", () => {
    assert.throws(() => parseFaviconProvider("yandex"), /FAVICON_PROVIDER/);
  });
});

describe("fetchRemoteFaviconBytes default provider", () => {
  test("client does not contact the website", async () => {
    let called = false;
    setFaviconHostResolverForTests(async () => {
      called = true;
      throw new Error("dns should not run");
    });
    setFaviconOutboundRequestForTests(async () => {
      called = true;
      throw new Error("fetch should not run");
    });
    const client = await fetchRemoteFaviconBytesFromUrls(["https://example.com/login"], {
      provider: "client",
    });
    assert.equal(client.status, "absent");
    assert.equal(called, false);
  });

  test("omitted provider defaults to direct and contacts the website", async () => {
    let called = false;
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    setFaviconOutboundRequestForTests(async () => {
      called = true;
      return {
        status: 404,
        headers: {},
        readBody: async () => new Uint8Array(),
      };
    });
    const omitted = await fetchRemoteFaviconBytes("example.com");
    assert.equal(omitted.status, "absent");
    assert.equal(called, true);
  });
});

describe("looksLikeImageBytes", () => {
  test("detects PNG magic", () => {
    const png = new Uint8Array(32);
    png[0] = 0x89;
    png[1] = 0x50;
    png[2] = 0x4e;
    png[3] = 0x47;
    assert.equal(looksLikeImageBytes(png), true);
  });

  test("rejects HTML and tiny payloads", () => {
    const html = new TextEncoder().encode("<!DOCTYPE html><html></html>");
    assert.equal(looksLikeImageBytes(html), false);
    assert.equal(looksLikeImageBytes(new Uint8Array([0x89, 0x50])), false);
  });
});

describe("fetchRemoteFaviconBytes provider=off", () => {
  test("returns absent without network", async () => {
    assert.deepEqual(await fetchRemoteFaviconBytes("example.com", { provider: "off" }), {
      status: "absent",
    });
    assert.deepEqual(
      await fetchRemoteFaviconBytesFromUrls(["https://example.com"], { provider: "off" }),
      { status: "absent" },
    );
  });
});

describe("fetchRemoteFaviconBytes provider=direct", () => {
  test("direct provider requests the site origin with pinned address", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const { requested } = mockOutbound((url) => {
      if (url.pathname === "/" || url.pathname === "") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode("<html><head></head></html>"),
        };
      }
      return {
        status: 200,
        headers: { "content-type": "text/html" },
        body: new TextEncoder().encode("not-an-image"),
      };
    });

    await fetchRemoteFaviconBytes("example.com", { provider: "direct" });

    assert.ok(requested.length > 0);
    for (const entry of requested) {
      assert.match(entry.href, /^https:\/\/example\.com\//);
      assert.doesNotMatch(entry.href, /google\.com/i);
      assert.equal(entry.pinnedAddress, "93.184.216.34");
    }
  });

  test("reads link rel=icon from the full page URL before well-known paths", async () => {
    setFaviconHostResolverForTests(async (hostname) => {
      if (hostname === "cdn.example.com" || hostname === "example.com") {
        return ["93.184.216.34"];
      }
      return ["8.8.8.8"];
    });
    const icon = pngBytes(96);
    const { requested } = mockOutbound((url) => {
      if (url.href === "https://login.example.com/common") {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: new TextEncoder().encode(
            `<html><head><link rel="shortcut icon" href="https://cdn.example.com/fav.ico"></head></html>`,
          ),
        };
      }
      if (url.href === "https://cdn.example.com/fav.ico") {
        return {
          status: 200,
          headers: { "content-type": "image/x-icon" },
          body: icon,
        };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytesFromUrls(["https://login.example.com/common"], {
      provider: "direct",
    });
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(result.bytes.byteLength, 96);
    }
    assert.ok(requested.some((entry) => entry.href === "https://login.example.com/common"));
    assert.ok(requested.some((entry) => entry.href === "https://cdn.example.com/fav.ico"));
    assert.ok(!requested.some((entry) => entry.href.endsWith("/favicon.ico")));
  });

  test("falls back to registrable domain root when subdomain has no icon", async () => {
    setFaviconHostResolverForTests(async (hostname) => {
      if (hostname === "api.github.com" || hostname === "github.com") {
        return ["140.82.112.3"];
      }
      return ["8.8.8.8"];
    });
    const icon = pngBytes(80);
    const { requested } = mockOutbound((url) => {
      if (url.hostname === "api.github.com") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode("<html></html>"),
        };
      }
      if (url.href === "https://github.com/" || url.pathname === "/") {
        if (url.hostname === "github.com" && (url.pathname === "/" || url.pathname === "")) {
          return {
            status: 200,
            headers: { "content-type": "text/html" },
            body: new TextEncoder().encode("<html></html>"),
          };
        }
      }
      if (url.href === "https://github.com/favicon.ico") {
        return {
          status: 200,
          headers: { "content-type": "image/png" },
          body: icon,
        };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytesFromUrls(["https://api.github.com/repos"], {
      provider: "direct",
    });
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(result.bytes.byteLength, 80);
    }
    assert.ok(requested.some((entry) => entry.href === "https://api.github.com/repos"));
    assert.ok(requested.some((entry) => entry.href === "https://github.com/favicon.ico"));
  });

  test("tries subsequent URL fields after the first field fails", async () => {
    setFaviconHostResolverForTests(async (hostname) => {
      if (hostname === "no-such-host.invalid") {
        return ["198.18.0.1"];
      }
      return ["93.184.216.34"];
    });
    const icon = pngBytes(72);
    mockOutbound((url) => {
      if (url.hostname === "docs.github.com" && url.pathname === "/favicon.ico") {
        return {
          status: 200,
          headers: { "content-type": "image/png" },
          body: icon,
        };
      }
      if (url.hostname === "docs.github.com") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode("<html></html>"),
        };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytesFromUrls(
      ["https://no-such-host.invalid/x", "https://docs.github.com/en"],
      { provider: "direct" },
    );
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(result.bytes.byteLength, 72);
    }
  });

  test("skips hosts that resolve to disallowed addresses", async () => {
    setFaviconHostResolverForTests(async () => ["127.0.0.1"]);
    const { requested } = mockOutbound(() => ({ status: 404 }));

    const result = await fetchRemoteFaviconBytes("127.0.0.1.nip.io", { provider: "direct" });
    assert.equal(result.status, "absent");
    assert.deepEqual(requested, []);
  });

  test("skips hosts that resolve to benchmarking range addresses", async () => {
    setFaviconHostResolverForTests(async () => ["198.18.0.1"]);
    const { requested } = mockOutbound(() => ({ status: 200, body: pngBytes() }));

    const result = await fetchRemoteFaviconBytes("lab.example.com", { provider: "direct" });
    assert.equal(result.status, "absent");
    assert.deepEqual(requested, []);
  });

  test("does not follow redirects to disallowed hosts", async () => {
    setFaviconHostResolverForTests(async (hostname) => {
      if (hostname === "example.com") {
        return ["93.184.216.34"];
      }
      if (hostname === "127.0.0.1.nip.io") {
        return ["127.0.0.1"];
      }
      return ["8.8.8.8"];
    });

    const { requested } = mockOutbound((url) => {
      if (url.href === "https://example.com/favicon.ico") {
        return {
          status: 302,
          headers: { location: "https://127.0.0.1.nip.io/favicon.ico" },
        };
      }
      // Other candidate paths / hop targets: no usable icon body.
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytes("example.com", { provider: "direct" });
    assert.equal(result.status, "absent");
    assert.ok(requested.some((entry) => entry.href === "https://example.com/favicon.ico"));
    assert.ok(!requested.some((entry) => entry.href.includes("127.0.0.1.nip.io")));
  });

  test("rejects non-default ports on redirect targets", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);

    const { requested } = mockOutbound((url) => {
      if (url.href === "https://example.com/favicon.ico") {
        return {
          status: 302,
          headers: { location: "https://example.com:8443/secret.ico" },
        };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytes("example.com", { provider: "direct" });
    assert.equal(result.status, "absent");
    assert.ok(requested.some((entry) => entry.href === "https://example.com/favicon.ico"));
    assert.ok(!requested.some((entry) => entry.href.includes(":8443")));
  });

  test("rejects oversized response bodies", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const oversized = pngBytes(MAX_FAVICON_RESPONSE_BYTES + 1);

    const { requested } = mockOutbound(() => ({
      status: 200,
      headers: { "content-type": "image/png" },
      body: oversized,
    }));

    const result = await fetchRemoteFaviconBytes("example.com", { provider: "direct" });
    assert.equal(result.status, "absent");
    assert.ok(requested.length > 0);
  });

  test("accepts image bytes within the size limit", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const icon = pngBytes(128);

    mockOutbound((url) => {
      if (url.pathname === "/favicon.ico") {
        return {
          status: 200,
          headers: { "content-type": "image/png" },
          body: icon,
        };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytes("example.com", { provider: "direct" });
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(result.bytes.byteLength, 128);
    }
  });

  test("DNS failure is unavailable, not absent", async () => {
    setFaviconHostResolverForTests(async () => {
      throw new Error("ENOTFOUND");
    });
    const { requested } = mockOutbound(() => ({ status: 200, body: pngBytes() }));

    const result = await fetchRemoteFaviconBytesFromUrls(["https://down.example.com"], {
      provider: "direct",
    });
    assert.equal(result.status, "unavailable");
    assert.deepEqual(requested, []);
  });

  test("connection errors are unavailable, not absent", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    setFaviconOutboundRequestForTests(async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    });

    const result = await fetchRemoteFaviconBytesFromUrls(["https://refused.example.com"], {
      provider: "direct",
    });
    assert.equal(result.status, "unavailable");
  });

  test("HTTP 5xx is unavailable, not absent", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    mockOutbound(() => ({ status: 503, headers: { "content-type": "text/plain" }, body: new Uint8Array() }));

    const result = await fetchRemoteFaviconBytesFromUrls(["https://broken.example.com"], {
      provider: "direct",
    });
    assert.equal(result.status, "unavailable");
  });

  test("reachable site with no icon is absent", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    mockOutbound((url) => {
      if (url.pathname === "/" || url.pathname === "") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode("<html><head></head></html>"),
        };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytesFromUrls(["https://no-icon.example.com"], {
      provider: "direct",
    });
    assert.equal(result.status, "absent");
  });
});

describe("favicon candidate and lookup order", () => {
  test("orders apple-touch and sizes links by largest edge, then favicon.ico, then SVG", () => {
    const ordered = orderHtmlIconCandidates([
      { href: "https://example.com/favicon.ico", rel: "shortcut icon", sizes: "" },
      { href: "https://example.com/16.png", rel: "icon", sizes: "16x16" },
      { href: "https://example.com/32.png", rel: "icon", sizes: "32x32" },
      { href: "https://example.com/apple.png", rel: "apple-touch-icon", sizes: "180x180" },
      { href: "https://example.com/512.png", rel: "icon", sizes: "512x512" },
      { href: "https://example.com/icon.svg", rel: "icon", sizes: "any" },
    ]);
    assert.deepEqual(
      ordered.map((candidate) => candidate.href),
      [
        "https://example.com/512.png",
        "https://example.com/apple.png",
        "https://example.com/32.png",
        "https://example.com/16.png",
        "https://example.com/favicon.ico",
        "https://example.com/icon.svg",
      ],
    );
  });

  test("treats an unsized apple-touch icon as larger than a 32px link", () => {
    const ordered = orderHtmlIconCandidates([
      { href: "https://example.com/32.png", rel: "icon", sizes: "32x32" },
      { href: "https://example.com/apple.png", rel: "apple-touch-icon", sizes: "" },
    ]);
    assert.equal(ordered[0]?.href, "https://example.com/apple.png");
  });

  test("walks full URL, subdomain root, domain root, then the next website URL field", () => {
    assert.deepEqual(
      faviconLookupProbeUrls([
        "https://docs.github.com/en/start",
        "https://login.example.co.uk/app",
      ]),
      [
        "https://docs.github.com/en/start",
        "https://docs.github.com/",
        "https://github.com/",
        "https://login.example.co.uk/app",
        "https://login.example.co.uk/",
        "https://example.co.uk/",
      ],
    );
  });

  test("fetches probes in lookup order", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const urls = ["https://docs.github.com/en/start", "https://login.example.co.uk/app"];
    const { requested } = mockOutbound(() => ({ status: 404 }));
    const result = await fetchRemoteFaviconBytesFromUrls(urls, { provider: "direct" });
    assert.equal(result.status, "absent");
    const probes = faviconLookupProbeUrls(urls);
    const seen = requested.map((entry) => entry.href).filter((href) => probes.includes(href));
    assert.deepEqual(seen, probes);
  });

  test("fetches the 512px icon before smaller links and favicon.ico", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const large = pngBytes(220);
    const { requested } = mockOutbound((url) => {
      if (url.href === "https://icons.example.com/") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode(`<html><head>
            <link rel="icon" href="/favicon.ico">
            <link rel="icon" sizes="16x16" href="/16.png">
            <link rel="icon" sizes="32x32" href="/32.png">
            <link rel="apple-touch-icon" sizes="180x180" href="/apple.png">
            <link rel="icon" sizes="512x512" href="/512.png">
          </head></html>`),
        };
      }
      if (url.pathname === "/512.png") {
        return { status: 200, headers: { "content-type": "image/png" }, body: large };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytesFromUrls(["https://icons.example.com/"], { provider: "direct" });
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(result.bytes.byteLength, large.byteLength);
    }
    assert.ok(requested.some((entry) => entry.href === "https://icons.example.com/512.png"));
    assert.ok(!requested.some((entry) => entry.href.endsWith("/favicon.ico")));
    assert.ok(!requested.some((entry) => entry.href.endsWith("/16.png")));
  });

  test("prefers apple-touch-icon.png over /favicon.ico when the page has no link tags", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const apple = pngBytes(180);
    const ico = pngBytes(64);
    const { requested } = mockOutbound((url) => {
      if (url.pathname === "/" || url.pathname === "") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode("<html><head></head></html>"),
        };
      }
      if (url.pathname === "/apple-touch-icon.png") {
        return { status: 200, headers: { "content-type": "image/png" }, body: apple };
      }
      if (url.pathname === "/favicon.ico") {
        return { status: 200, headers: { "content-type": "image/x-icon" }, body: ico };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytes("example.com", { provider: "direct" });
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(result.bytes.byteLength, apple.byteLength);
    }
    const appleAt = requested.findIndex((entry) => entry.href.endsWith("/apple-touch-icon.png"));
    const icoAt = requested.findIndex((entry) => entry.href.endsWith("/favicon.ico"));
    assert.ok(appleAt >= 0);
    assert.equal(icoAt, -1);
  });

  test("returns an SVG document when the site has no raster icon", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><script>alert(1)</script><rect width="32" height="32"/></svg>',
    );
    const { requested } = mockOutbound((url) => {
      if (url.pathname === "/" || url.pathname === "") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode(
            '<html><head><link rel="icon" type="image/svg+xml" href="/icon.svg"></head></html>',
          ),
        };
      }
      if (url.pathname === "/icon.svg") {
        return { status: 200, headers: { "content-type": "image/svg+xml" }, body: svg };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytesFromUrls(["https://svg-only.example.com/"], { provider: "direct" });
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(bytesEqual(result.bytes, svg), true);
    }
    assert.ok(!requested.some((entry) => entry.href.endsWith("/favicon.ico")));
  });

  test("skips a PNG whose header claims an edge above the source limit", async () => {
    setFaviconHostResolverForTests(async () => ["93.184.216.34"]);
    const bomb = new Uint8Array(64);
    bomb.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(bomb.buffer);
    view.setUint32(8, 13);
    bomb.set([0x49, 0x48, 0x44, 0x52], 12);
    view.setUint32(16, MAX_FAVICON_SOURCE_EDGE_PX + 1);
    view.setUint32(20, MAX_FAVICON_SOURCE_EDGE_PX + 1);
    const ok = pngBytes(96);
    assert.equal(declaredImageEdgesAllowed(bomb), false);
    assert.equal(declaredImageEdgesAllowed(ok), true);

    mockOutbound((url) => {
      if (url.pathname === "/" || url.pathname === "") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: new TextEncoder().encode(
            '<html><head><link rel="icon" sizes="512x512" href="/big.png"><link rel="icon" sizes="32x32" href="/ok.png"></head></html>',
          ),
        };
      }
      if (url.pathname === "/big.png") {
        return { status: 200, headers: { "content-type": "image/png" }, body: bomb };
      }
      if (url.pathname === "/ok.png") {
        return { status: 200, headers: { "content-type": "image/png" }, body: ok };
      }
      return { status: 404 };
    });

    const result = await fetchRemoteFaviconBytesFromUrls(["https://edges.example.com/"], { provider: "direct" });
    assert.equal(result.status, "found");
    if (result.status === "found") {
      assert.equal(result.bytes.byteLength, ok.byteLength);
    }
  });
});

