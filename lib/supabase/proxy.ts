import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  isTokenFreshEnoughToSkipProxyRefresh,
  parseSupabaseSessionCookie,
  shouldProactivelyRefreshInProxy,
} from "@/lib/supabase/jwt";

// /quen-mat-khau và /auth/callback phải công khai: người quên mật khẩu theo
// định nghĩa là người CHƯA đăng nhập được. Thiếu /auth/callback thì liên kết
// trong email bị đá về /login trước khi kịp đổi mã lấy phiên, và tính năng
// chết lặng mà không báo gì.
const PUBLIC_PATHS = ["/", "/login", "/register", "/quen-mat-khau", "/auth/callback"];

// Exact allowlist of routes rendered under `app/(app)/layout.tsx` (which
// unconditionally awaits `requireProfile()` → `supabase.auth.getUser()`).
// Exact matching (not prefix matching) ensures unknown 404 paths such as
// `/calendar/nonexistent` still run the proxy gate and redirect unauthenticated
// or forged-cookie requests to `/login`.
const PROTECTED_APP_PATHS = new Set([
  "/calendar",
  "/attendance",
  "/attendance/explain",
  "/leave",
  "/swaps",
  "/manager",
  "/account",
]);

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const { pathname } = request.nextUrl;
  const isPublicPath = PUBLIC_PATHS.includes(pathname);
  const isProtectedAppPath = PROTECTED_APP_PATHS.has(pathname);

  // Self-hosted Supabase signs access tokens with HS256 (empty JWKS), so
  // `supabase.auth.getClaims()` always falls back to a network `GET /auth/v1/user`.
  // On exact protected `app/(app)/*` routes where the access token still has
  // strictly >150s remaining (90s `@supabase/auth-js` EXPIRY_MARGIN_MS + 60s
  // safety buffer, compared in milliseconds), skip that duplicate GoTrue
  // round-trip and let `app/(app)/layout.tsx`'s `requireProfile()` → `getUser()`
  // perform the real cryptographic check against GoTrue immediately after.
  //
  // Inside the `[90s, 150s]` pre-margin window, proactively call
  // `refreshSession()` here (where response cookies CAN be written) so RSC
  // receives a fresh 1h token and never races `< 90s` and swallows cookies.
  // Expired/near-expiry (<90s) tokens, missing cookies, unknown paths, and
  // public paths still go through `getClaims()` identically to before.
  const hint = isProtectedAppPath
    ? parseSupabaseSessionCookie(
        request.cookies.getAll(),
        process.env.NEXT_PUBLIC_SUPABASE_URL
      )
    : null;
  const nowMs = Date.now();

  if (isProtectedAppPath && hint && isTokenFreshEnoughToSkipProxyRefresh(hint.exp, nowMs)) {
    return response;
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  if (isProtectedAppPath && hint && shouldProactivelyRefreshInProxy(hint.exp, nowMs)) {
    const { data: refreshed } = await supabase.auth.refreshSession();
    if (refreshed.session) {
      return response;
    }
  }

  const { data: claimsData } = await supabase.auth.getClaims();
  const user = claimsData?.claims ?? null;

  if (!user && !isPublicPath) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    const redirect = NextResponse.redirect(url);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }

  if (user && (isPublicPath || pathname === "/")) {
    const url = request.nextUrl.clone();
    url.pathname = "/calendar";
    const redirect = NextResponse.redirect(url);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }

  return response;
}
