import {
  lookup as dnsLookup,
  type LookupAddress,
  type LookupOptions,
} from "node:dns";
import { isIP } from "node:net";

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6Tokens(raw: string, allowIpv4Tail: boolean): number[] | null {
  if (!raw) return [];
  const tokens = raw.split(":");
  const groups: number[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] ?? "";
    if (!token) return null;
    if (token.includes(".")) {
      if (!allowIpv4Tail || index !== tokens.length - 1) return null;
      const octets = parseIpv4(token);
      if (!octets) return null;
      const [a, b, c, d] = octets;
      groups.push((a << 8) | b, (c << 8) | d);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

function parseIpv6(address: string): number[] | null {
  const normalized = address.toLowerCase();
  if (!normalized || normalized.includes("%")) return null;
  const compressed = normalized.split("::");
  if (compressed.length > 2) return null;
  if (compressed.length === 2) {
    const head = parseIpv6Tokens(compressed[0] ?? "", false);
    const tail = parseIpv6Tokens(compressed[1] ?? "", true);
    if (!head || !tail) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    return [...head, ...(Array<number>(missing).fill(0) as number[]), ...tail];
  }
  const groups = parseIpv6Tokens(normalized, true);
  if (!groups || groups.length !== 8) return null;
  return groups;
}

function embeddedIpv4(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function isPrivateIpv6(groups: number[]): boolean {
  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = groups;
  // ::/96, ::1 and :: bleiben gesperrt; IPv4-gemappte Adressen nur mit öffentlicher IPv4.
  if (
    first === 0 &&
    second === 0 &&
    third === 0 &&
    fourth === 0 &&
    fifth === 0
  ) {
    if (sixth === 0xffff) return isPrivateIpv4(embeddedIpv4(seventh, eighth));
    return true;
  }
  // IPv4-translated (::ffff:0:0:0/96) wird vorsorglich ebenfalls gesperrt.
  if (
    first === 0 &&
    second === 0 &&
    third === 0 &&
    fourth === 0 &&
    fifth === 0xffff
  )
    return true;
  if ((first & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // Link-Local fe80::/10
  if ((first & 0xffc0) === 0xfec0) return true; // Site-Local fec0::/10
  if ((first & 0xff00) === 0xff00) return true; // Multicast ff00::/8
  if (first === 0x0100 && second === 0 && third === 0 && fourth === 0)
    return true; // Discard 100::/64
  if (first === 0x2001 && second === 0x0db8) return true; // Dokumentation
  if (first === 0x2001 && second === 0x0002 && third === 0) return true; // Benchmarking
  if (
    first === 0x2001 &&
    ((second & 0xfff0) === 0x0010 || (second & 0xfff0) === 0x0020)
  )
    return true; // ORCHID
  if (first === 0x2001 && second === 0x0000) return true; // Teredo
  if (first === 0x2002) return true; // 6to4
  if (first === 0x0064 && second === 0xff9b) return true; // NAT64
  if (first === 0x3fff && (second & 0xf000) === 0) return true; // Dokumentation
  return false;
}

/**
 * Fail-closed address guard aligned with the companion webhook guard
 * (services/alerts/src/deliver.js). Invalid or non-IP input is treated as private.
 */
export function isPrivateAddress(address: string): boolean {
  if (typeof address !== "string") return true;
  const version = isIP(address);
  if (version === 4) {
    const octets = parseIpv4(address);
    return octets ? isPrivateIpv4(octets) : true;
  }
  if (version === 6) {
    const groups = parseIpv6(address);
    return groups ? isPrivateIpv6(groups) : true;
  }
  return true;
}

export function isPublicAddress(address: string): boolean {
  return !isPrivateAddress(address);
}

export interface DnsAddress {
  address: string;
  family: number;
}

export interface PublicLookupOptions {
  family?: number | "IPv4" | "IPv6";
  hints?: number;
  all?: boolean;
}

export type DnsAddressResolver = (
  hostname: string,
  options: {
    family?: number | "IPv4" | "IPv6";
    hints?: number;
    all: true;
    verbatim: true;
  },
  callback: (
    error: NodeJS.ErrnoException | null,
    addresses: DnsAddress[],
  ) => void,
) => void;

function defaultAddressResolver(
  hostname: string,
  options: {
    family?: number | "IPv4" | "IPv6";
    hints?: number;
    all: true;
    verbatim: true;
  },
  callback: (
    error: NodeJS.ErrnoException | null,
    addresses: DnsAddress[],
  ) => void,
): void {
  dnsLookup(hostname, options, callback);
}

function lookupError(code: string, message: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * Creates the socket-level lookup used for the actual outbound connection.
 * Resolution and validation happen in the same lookup call, so a DNS answer
 * cannot change between a separate preflight check and the connection. Any
 * private, internal or invalid result blocks the entire connection.
 */
export function createPublicLookup(
  resolver: DnsAddressResolver = defaultAddressResolver,
): (
  hostname: string,
  options: LookupOptions | number,
  callback: LookupCallback,
) => void {
  return (hostname, options, callback) => {
    const requested: PublicLookupOptions =
      typeof options === "number" ? { family: options } : options;
    const all = requested.all === true;
    resolver(
      hostname,
      {
        family: requested.family,
        hints: requested.hints,
        all: true,
        verbatim: true,
      },
      (error, addresses) => {
        if (error) {
          callback(error, "");
          return;
        }
        if (!addresses.length) {
          callback(
            lookupError("ENOTFOUND", "DNS-Auflösung lieferte keine Adressen."),
            "",
          );
          return;
        }
        if (addresses.some((entry) => !isPublicAddress(entry.address))) {
          callback(
            lookupError(
              "EACCES",
              "Verbindung zu privaten oder internen Adressen blockiert.",
            ),
            "",
          );
          return;
        }
        if (all) {
          callback(null, addresses);
          return;
        }
        const first = addresses[0];
        if (!first) {
          callback(
            lookupError("ENOTFOUND", "DNS-Auflösung lieferte keine Adressen."),
            "",
          );
          return;
        }
        callback(null, first.address, first.family);
      },
    );
  };
}

export const publicAddressLookup = createPublicLookup();
