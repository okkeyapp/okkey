import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type ResolvedAddress = { address: string; family?: number };
export type SmtpHostResolver = (host: string) => Promise<ResolvedAddress[]>;

export type SmtpHostGuardOptions = {
  /** Override DNS resolution (tests). */
  resolve?: SmtpHostResolver | undefined;
  /** Override the opt-in flag. Defaults to SMTP_ALLOW_PRIVATE_HOSTS. */
  allowPrivateHosts?: boolean | undefined;
};

export const SMTP_HOST_NOT_ALLOWED_CODE = "SMTP_HOST_NOT_ALLOWED";
export const SMTP_HOST_NOT_ALLOWED_MESSAGE = "smtp host address is not allowed";

export class SmtpHostNotAllowedError extends Error {
  readonly code = SMTP_HOST_NOT_ALLOWED_CODE;

  constructor() {
    super(SMTP_HOST_NOT_ALLOWED_MESSAGE);
    this.name = "SmtpHostNotAllowedError";
  }
}

/** True when SMTP_ALLOW_PRIVATE_HOSTS is "true" (case-insensitive) or "1". */
export function smtpAllowPrivateHostsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.SMTP_ALLOW_PRIVATE_HOSTS?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

function stripBrackets(host: string): string {
  const trimmed = host.trim();
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
}

function isBlockedIpv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  return a === 127 || a === 0 || (a === 169 && b === 254);
}

/** Expand an IPv6 literal into eight 16-bit groups, or null when malformed. */
function parseIpv6Groups(address: string): number[] | null {
  let text = address;
  const zone = text.indexOf("%");
  if (zone >= 0) {
    text = text.slice(0, zone);
  }
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".").map((part) => Number(part));
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null;
    }
    const hi = ((octets[0] as number) << 8) | (octets[1] as number);
    const lo = ((octets[2] as number) << 8) | (octets[3] as number);
    text = `${text.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) {
    return null;
  }
  const toGroups = (part: string): number[] | null => {
    if (part === "") {
      return [];
    }
    const groups: number[] = [];
    for (const piece of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) {
        return null;
      }
      groups.push(parseInt(piece, 16));
    }
    return groups;
  };
  const head = toGroups(halves[0] ?? "");
  if (!head) {
    return null;
  }
  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const rest = toGroups(halves[1] ?? "");
  if (!rest || head.length + rest.length > 7) {
    return null;
  }
  return [...head, ...new Array<number>(8 - head.length - rest.length).fill(0), ...rest];
}

function isBlockedIpv6(address: string): boolean {
  const groups = parseIpv6Groups(address);
  if (!groups) {
    return false;
  }
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number, number, number, number, number, number, number, number,
  ];
  // ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return true;
  }
  // fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // ::ffff:a.b.c.d (IPv4-mapped): check the embedded IPv4 address.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isBlockedIpv4(`${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`);
  }
  return false;
}

/** Classify a literal IP address (IPv4 or IPv6, optionally bracketed). */
export function isBlockedSmtpAddress(value: string): boolean {
  const address = stripBrackets(value);
  const family = isIP(address.split("%")[0] ?? address);
  if (family === 4) {
    return isBlockedIpv4(address);
  }
  if (family === 6) {
    return isBlockedIpv6(address);
  }
  return false;
}

const defaultResolve: SmtpHostResolver = async (host) =>
  lookup(host, { all: true, verbatim: true });

/**
 * Reject SMTP hosts that resolve to loopback, unspecified or link-local addresses.
 * DNS failures are ignored so normal connection error handling applies.
 */
export async function assertSmtpHostAllowed(
  host: string,
  options: SmtpHostGuardOptions = {},
): Promise<void> {
  const allowPrivate = options.allowPrivateHosts ?? smtpAllowPrivateHostsEnabled();
  if (allowPrivate) {
    return;
  }
  const name = stripBrackets(host);
  if (!name) {
    return;
  }
  let addresses: ResolvedAddress[];
  if (isIP(name.split("%")[0] ?? name) !== 0) {
    addresses = [{ address: name }];
  } else {
    try {
      addresses = await (options.resolve ?? defaultResolve)(name);
    } catch {
      return;
    }
  }
  if (addresses.some((entry) => isBlockedSmtpAddress(entry.address))) {
    throw new SmtpHostNotAllowedError();
  }
}
