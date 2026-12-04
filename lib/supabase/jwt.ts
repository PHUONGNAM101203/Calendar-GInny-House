const AUTH_COOKIE_RE = /^(sb-[a-z0-9-]+-auth-token)(?:\.(\d+))?$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Mirrors `EXPIRY_MARGIN_MS` (3 * 30_000ms = 90_000ms) in `@supabase/auth-js`
// (`GoTrueClient.js`: `currentSession.expires_at * 1000 - Date.now() < EXPIRY_MARGIN_MS`).
export const SUPABASE_EXPIRY_MARGIN_MS = 90_000;

// Safety buffer ahead of `SUPABASE_EXPIRY_MARGIN_MS` so `proxy.ts` always
// refreshes the session BEFORE a Server Component render (which cannot write
// response cookies) could ever observe `< 90_000ms` remaining and trigger a
// cookie-swallowing refresh inside RSC.
export const PROXY_REFRESH_BUFFER_MS = 60_000;
export const DEFAULT_PROXY_LEEWAY_MS = SUPABASE_EXPIRY_MARGIN_MS + PROXY_REFRESH_BUFFER_MS;

export type ParsedSessionHint = {
  sub: string;
  /** Effective expiry timestamp (epoch seconds): min(jwt.exp, session.expires_at). */
  exp: number;
};

type CookieEntry = {
  name: string;
  value: string;
};

function expectedAuthCookieBaseName(supabaseUrl?: string): string | null {
  if (!supabaseUrl) return null;
  try {
    const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
    return projectRef ? `sb-${projectRef}-auth-token`.toLowerCase() : null;
  } catch {
    return null;
  }
}

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padding = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padding), "base64").toString("utf8");
}

function decodeSessionCookiePayload(raw: string): string | null {
  if (!raw) return null;
  try {
    if (raw.startsWith("base64-")) {
      return decodeBase64Url(raw.slice("base64-".length));
    }
    if (raw.startsWith("%7B") || raw.startsWith("%5B")) {
      return decodeURIComponent(raw);
    }
    return raw;
  } catch {
    return null;
  }
}

function extractSessionFields(
  payloadJson: string
): { accessToken: string; sessionExpiresAt: number | null } | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (typeof parsed === "string") return { accessToken: parsed, sessionExpiresAt: null };
    if (Array.isArray(parsed) && typeof parsed[0] === "string") {
      return { accessToken: parsed[0], sessionExpiresAt: null };
    }
    if (parsed && typeof parsed === "object" && "access_token" in parsed) {
      const obj = parsed as { access_token?: unknown; expires_at?: unknown };
      if (typeof obj.access_token !== "string") return null;
      const sessionExpiresAt =
        typeof obj.expires_at === "number" && Number.isFinite(obj.expires_at)
          ? obj.expires_at
          : null;
      return { accessToken: obj.access_token, sessionExpiresAt };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Reads `{ sub, exp }` from the `@supabase/ssr` auth cookie WITHOUT verifying
 * the cryptographic signature.
 *
 * SECURITY: NEVER use this as an authorization or authentication boundary.
 * It exists strictly for two non-security performance hints:
 *   1. In `lib/supabase/proxy.ts`, to skip the redundant network `getClaims()`
 *      round-trip (self-hosted GoTrue signs with HS256 and serves empty JWKS,
 *      so `getClaims()` always falls back to `GET /auth/v1/user`) on exact
 *      protected `app/(app)/*` routes when the token still has comfortably
 *      more than `DEFAULT_PROXY_LEEWAY_MS` (150s) before expiry.
 *      `app/(app)/layout.tsx` immediately calls `requireProfile()` →
 *      `supabase.auth.getUser()`, which remains the real auth gate.
 *   2. In `lib/auth.ts`, to fire `profiles` lookup in parallel with
 *      `supabase.auth.getUser()`. The speculative row is discarded unless
 *      `getUser()` succeeds AND `user.id === hint.sub`.
 */
export function parseSupabaseSessionCookie(
  cookies: readonly CookieEntry[],
  supabaseUrl?: string
): ParsedSessionHint | null {
  const expectedBase = expectedAuthCookieBaseName(supabaseUrl);
  const groups = new Map<
    string,
    { singleValue: string | null; chunks: { index: number; value: string }[] }
  >();

  for (const cookie of cookies) {
    const match = AUTH_COOKIE_RE.exec(cookie.name);
    if (!match) continue;
    const baseName = match[1].toLowerCase();
    if (expectedBase && baseName !== expectedBase) continue;
    let group = groups.get(baseName);
    if (!group) {
      group = { singleValue: null, chunks: [] };
      groups.set(baseName, group);
    }
    if (match[2] === undefined) {
      group.singleValue = cookie.value;
    } else {
      group.chunks.push({ index: Number(match[2]), value: cookie.value });
    }
  }

  // If no explicit supabaseUrl was provided and multiple projects' auth cookies
  // are present, bail out rather than guessing which project's session to read.
  if (groups.size !== 1) return null;
  const { singleValue, chunks } = [...groups.values()][0];

  let combined: string | null = null;
  if (singleValue !== null) {
    combined = singleValue;
  } else if (chunks.length > 0) {
    chunks.sort((a, b) => a.index - b.index);
    // Require contiguous chunks starting from 0 so a truncated cookie never
    // produces a half-decoded token.
    for (let i = 0; i < chunks.length; i++) {
      if (chunks[i].index !== i) return null;
    }
    combined = chunks.map((c) => c.value).join("");
  }

  if (!combined) return null;

  const decoded = decodeSessionCookiePayload(combined);
  if (!decoded) return null;

  const sessionFields = extractSessionFields(decoded);
  if (!sessionFields) return null;

  const parts = sessionFields.accessToken.split(".");
  if (parts.length !== 3) return null;

  try {
    const claims: unknown = JSON.parse(decodeBase64Url(parts[1]));
    if (!claims || typeof claims !== "object") return null;
    const { sub, exp } = claims as { sub?: unknown; exp?: unknown };
    if (typeof sub !== "string" || !UUID_RE.test(sub)) return null;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
    // Use the earlier of jwt.exp and session.expires_at so proxy never skips a
    // refresh that `@supabase/auth-js`'s `currentSession.expires_at` check
    // would trigger inside RSC.
    const effectiveExp =
      sessionFields.sessionExpiresAt !== null
        ? Math.min(exp, sessionFields.sessionExpiresAt)
        : exp;
    return { sub, exp: effectiveExp };
  } catch {
    return null;
  }
}

/**
 * Returns true only when `expSec` has strictly more than `leewayMs` (default
 * 150_000ms = 90s `@supabase/auth-js` EXPIRY_MARGIN_MS + 60s buffer) left in
 * millisecond precision (no `Math.floor` second truncation).
 */
export function isTokenFreshEnoughToSkipProxyRefresh(
  expSec: number,
  nowMs: number = Date.now(),
  leewayMs: number = DEFAULT_PROXY_LEEWAY_MS
): boolean {
  return expSec * 1000 - nowMs > leewayMs;
}

/**
 * Returns true when a token has entered proxy's pre-refresh window
 * `[SUPABASE_EXPIRY_MARGIN_MS, leewayMs]` (default `[90s, 150s]` remaining):
 * `@supabase/auth-js`'s `getClaims()` would NOT refresh yet at e.g. 90.5s,
 * creating a race where RSC crosses `< 90s` milliseconds later and swallows
 * the refreshed cookie. Proactively calling `refreshSession()` in proxy closes
 * that window completely.
 */
export function shouldProactivelyRefreshInProxy(
  expSec: number,
  nowMs: number = Date.now(),
  leewayMs: number = DEFAULT_PROXY_LEEWAY_MS
): boolean {
  const remainingMs = expSec * 1000 - nowMs;
  return remainingMs >= SUPABASE_EXPIRY_MARGIN_MS && remainingMs <= leewayMs;
}
