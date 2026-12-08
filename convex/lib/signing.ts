// ---------------------------------------------------------------------------
// HMAC request signing, used in BOTH directions between Convex and n8n.
//
// What gets signed:   "<timestamp>.<METHOD>.<path>.<body>"
// Headers sent:       X-LendLoop-Timestamp: unix seconds
//                     X-LendLoop-Signature: hex HMAC-SHA256 of the string above
//
// Why the timestamp: a captured request can't be replayed later, because
// the receiver rejects anything older than MAX_SKEW_SECONDS.
// Why method + path: a signature for one endpoint can't be reused on another.
//
// The same algorithm is implemented in the n8n Code nodes
// (n8n/workflows/*.json). Keep them in step if you change it.
// ---------------------------------------------------------------------------

export const TIMESTAMP_HEADER = "X-LendLoop-Timestamp";
export const SIGNATURE_HEADER = "X-LendLoop-Signature";
export const MAX_SKEW_SECONDS = 5 * 60;

const encoder = new TextEncoder();

export function buildSigningString(
  timestamp: string,
  method: string,
  path: string,
  body: string,
): string {
  return `${timestamp}.${method.toUpperCase()}.${path}.${body}`;
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function signRequest(args: {
  secret: string;
  method: string;
  path: string;
  body: string;
  nowSeconds?: number;
}): Promise<{ timestamp: string; signature: string }> {
  const timestamp = String(args.nowSeconds ?? Math.floor(Date.now() / 1000));
  const signature = await hmacSha256Hex(
    args.secret,
    buildSigningString(timestamp, args.method, args.path, args.body),
  );
  return { timestamp, signature };
}

// Compares two strings without stopping at the first different character,
// so response timing doesn't leak how much of a guessed signature was right.
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export async function verifyRequest(args: {
  secret: string | undefined;
  method: string;
  path: string;
  body: string;
  timestamp: string | null;
  signature: string | null;
  nowSeconds?: number;
}): Promise<VerifyResult> {
  if (!args.secret) return { ok: false, reason: "Signing secret is not configured" };
  if (!args.timestamp || !args.signature) return { ok: false, reason: "Missing signature headers" };

  const timestampSeconds = Number(args.timestamp);
  if (!Number.isInteger(timestampSeconds)) return { ok: false, reason: "Bad timestamp" };

  const now = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestampSeconds) > MAX_SKEW_SECONDS) {
    return { ok: false, reason: "Request is too old or from the future" };
  }

  const expected = await hmacSha256Hex(
    args.secret,
    buildSigningString(args.timestamp, args.method, args.path, args.body),
  );
  if (!timingSafeEqual(expected, args.signature.toLowerCase())) {
    return { ok: false, reason: "Signature does not match" };
  }
  return { ok: true };
}
