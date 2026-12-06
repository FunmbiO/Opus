import { request as httpsRequest, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";

/**
 * Fetching a web address the user typed in (a calendar feed), from a server that sits inside their private network.
 * The danger is being talked into reading something that is only reachable from in here: the router, another container,
 * the cloud metadata address, a Tailscale device. So: https only, no passwords in the address, every address the name
 * resolves to must be public (checked at the moment of connecting, so a name that changes its answer cannot sneak
 * through), redirects are followed by hand and each hop is checked again, and the answer is size and time limited.
 */

export class UnsafeUrl extends Error {}

const v4 = (ip: string): number[] | null => {
  const p = ip.split(".").map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
};

/** True only for an address on the public internet. Anything private, local, shared, multicast or reserved is false. */
export function isPublicIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b, c] = v4(ip)!;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b! >= 64 && b! <= 127) return false;     // shared address space, which Tailscale uses
    if (a === 169 && b === 254) return false;                   // link local, including cloud metadata
    if (a === 172 && b! >= 16 && b! <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    if (a! >= 224) return false;                                // multicast and reserved
    return true;
  }
  if (kind === 6) {
    const lower = ip.toLowerCase().split("%")[0]!;
    const mapped = /^(?:0{0,4}:){0,5}(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower) ?? /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPublicIp(mapped[1]!);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (hex) { const hi = parseInt(hex[1]!, 16), lo = parseInt(hex[2]!, 16); return isPublicIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
    if (lower === "::" || lower === "::1") return false;
    const first = parseInt(lower.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return false;              // unique local
    if ((first & 0xffc0) === 0xfe80) return false;              // link local
    if ((first & 0xff00) === 0xff00) return false;              // multicast
    if (lower.startsWith("64:ff9b:")) return false;             // NAT64 can reach IPv4 private space
    if (lower.startsWith("2001:db8:")) return false;
    return true;
  }
  return false;
}

/** Looks the name up, and refuses unless every answer is public. Used as the connection's own lookup. */
export function safeLookup(
  host: string, options: unknown, cb: (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void,
  resolver: typeof dnsLookup = dnsLookup,
) {
  const all = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
  resolver(host, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as unknown as { address: string; family: number }[];
    if (list.length === 0 || list.some((a) => !isPublicIp(a.address))) return cb(new UnsafeUrl("That address points inside a private network, so Opus will not fetch it."));
    if (all) return cb(null, list);
    return cb(null, list[0]!.address, list[0]!.family);
  });
}

/** The first checks on a typed address. Returns the cleaned https URL. */
export function checkUrl(raw: string): URL {
  const text = raw.trim().replace(/^webcal:\/\//i, "https://");
  let u: URL;
  try { u = new URL(text); } catch { throw new UnsafeUrl("That is not a web address."); }
  if (u.protocol !== "https:") throw new UnsafeUrl("The address must start with https://");
  if (u.username || u.password) throw new UnsafeUrl("Leave the username and password out of the address.");
  if (u.port && u.port !== "443") throw new UnsafeUrl("Only the normal https port is allowed.");
  if (isIP(u.hostname.replace(/^\[|\]$/g, "")) && !isPublicIp(u.hostname.replace(/^\[|\]$/g, ""))) throw new UnsafeUrl("That address points inside a private network, so Opus will not fetch it.");
  if (!u.hostname.includes(".") && !isIP(u.hostname.replace(/^\[|\]$/g, ""))) throw new UnsafeUrl("That does not look like a public web address.");
  if (/(^|\.)(localhost|local|internal|lan|home|ts\.net)$/i.test(u.hostname)) throw new UnsafeUrl("That address is only reachable from inside a private network.");
  return u;
}

export interface Transport { (url: URL, opts: RequestOptions, done: (res: IncomingMessage) => void): { on(ev: "error", cb: (e: Error) => void): unknown; end(): void; destroy(e?: Error): void } }
const realTransport: Transport = (url, opts, done) => httpsRequest(url, opts, done) as never;

export interface Fetched { status: number; text: string; finalUrl: string }

/** GET with the protections above. Redirects are followed by hand, at most 3, each one checked again. */
export async function safeGet(raw: string, o: { maxBytes?: number; timeoutMs?: number; transport?: Transport; resolver?: typeof dnsLookup } = {}): Promise<Fetched> {
  const maxBytes = o.maxBytes ?? 2_000_000, timeoutMs = o.timeoutMs ?? 10_000;
  const transport = o.transport ?? realTransport;
  let url = checkUrl(raw);
  for (let hop = 0; hop <= 3; hop++) {
    const res = await new Promise<{ status: number; location: string | null; text: string }>((resolve, reject) => {
      const req = transport(url, {
        method: "GET", timeout: timeoutMs, headers: { "user-agent": "Opus calendar sync", accept: "text/calendar, text/plain, */*;q=0.1" },
        lookup: ((h: string, opts: unknown, cb: never) => safeLookup(h, opts, cb, o.resolver)) as never,
      }, (r) => {
        const status = r.statusCode ?? 0;
        if (status >= 300 && status < 400) { r.resume(); return resolve({ status, location: String(r.headers.location ?? "") || null, text: "" }); }
        const declared = Number(r.headers["content-length"] ?? 0);
        if (declared > maxBytes) { r.destroy(); return reject(new UnsafeUrl("That file is too large.")); }
        const chunks: Buffer[] = []; let size = 0;
        r.on("data", (c: Buffer) => { size += c.length; if (size > maxBytes) { r.destroy(); reject(new UnsafeUrl("That file is too large.")); } else chunks.push(c); });
        r.on("end", () => resolve({ status, location: null, text: Buffer.concat(chunks).toString("utf8") }));
        r.on("error", reject);
      });
      req.on("error", reject);
      (req as unknown as { on(ev: string, cb: () => void): void }).on("timeout", () => req.destroy(new Error("The address took too long to answer.")));
      req.end();
    });
    if (res.location) {
      if (hop === 3) throw new UnsafeUrl("Too many redirects.");
      url = checkUrl(new URL(res.location, url).toString());
      continue;
    }
    return { status: res.status, text: res.text, finalUrl: url.toString() };
  }
  throw new UnsafeUrl("Too many redirects.");
}
