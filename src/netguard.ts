import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// `detect` fetches arbitrary careers URLs. Refuse anything that is not a plain public web address, so a crafted
// URL (or a redirect) cannot make this tool call localhost, a private network or a cloud metadata endpoint.
//
// Known limit: DNS is resolved here and again by fetch, so a hostile DNS server could answer differently the
// second time (rebinding). Acceptable for a CLI that only the owner runs on URLs they chose.

function ipv4ToInts(ip: string): number[] | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  const n = p.map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN));
  return n.every((x) => x >= 0 && x <= 255) ? n : null;
}

function isPublicV4(ip: string): boolean {
  const n = ipv4ToInts(ip);
  if (!n) return false;
  const [a, b, c] = n as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false; // this-network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, incl. cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && c === 0) return false; // IETF protocol assignments
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** Parse an IPv6 address into 8 hextets, or null. Handles "::" and an embedded dotted IPv4 tail. */
function parseV6(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0]!; // drop zone id
  let tail: number[] = [];
  const dot = s.lastIndexOf(".");
  if (dot !== -1) {
    const colon = s.lastIndexOf(":");
    const v4 = ipv4ToInts(s.slice(colon + 1));
    if (!v4) return null;
    tail = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    s = s.slice(0, colon + 1) + "0:0";
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN)));
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return null;
  const all = halves.length === 1 ? head : [...head, ...Array(fill).fill(0), ...rest];
  if (all.some((x) => Number.isNaN(x))) return null;
  if (tail.length) {
    all[6] = tail[0]!;
    all[7] = tail[1]!;
  }
  return all;
}

function isPublicV6(ip: string): boolean {
  const h = parseV6(ip);
  if (!h) return false;
  const embeddedV4 = `${h[6]! >> 8}.${h[6]! & 255}.${h[7]! >> 8}.${h[7]! & 255}`;
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return isPublicV4(embeddedV4); // ::ffff:a.b.c.d
  if (h.slice(0, 6).every((x) => x === 0)) return false; // ::, ::1, and IPv4-compatible
  if (h[0] === 0x64 && h[1] === 0xff9b) return isPublicV4(embeddedV4); // NAT64 64:ff9b::/96
  if ((h[0]! & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((h[0]! & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((h[0]! & 0xff00) === 0xff00) return false; // multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false; // documentation
  if (h[0] === 0x2002) return false; // 6to4 can embed private v4 targets
  return true;
}

export function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  return v === 4 ? isPublicV4(ip) : v === 6 ? isPublicV6(ip) : false;
}

export type Resolver = (host: string) => Promise<string[]>;
export const dnsResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** Throws unless `url` is a plain http(s) URL on the default port whose host resolves only to public addresses. */
export async function assertPublicUrl(url: string, resolve: Resolver = dnsResolver): Promise<URL> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`not a valid URL: ${url}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`blocked: only http(s) URLs are allowed (${u.protocol})`);
  if (u.username || u.password) throw new Error("blocked: URLs with embedded credentials are not allowed");
  if (u.port && u.port !== "80" && u.port !== "443") throw new Error(`blocked: non-standard port ${u.port}`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addrs.length === 0) throw new Error(`could not resolve ${host}`);
  const bad = addrs.find((a) => !isPublicIp(a));
  if (bad) throw new Error(`blocked: ${host} resolves to a non-public address (${bad})`);
  return u;
}
