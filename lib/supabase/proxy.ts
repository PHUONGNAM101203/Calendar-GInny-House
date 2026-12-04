import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  isTokenFreshEnoughToSkipProxyRefresh,
  parseSupabaseSessionCookie,
} from "@/lib/supabase/jwt";

// /quen-mat-khau và /auth/callback phải công khai: người quên mật khẩu theo
// định nghĩa là người CHƯA đăng nhập được. Thiếu /auth/callback thì liên kết
// trong email bị đá về /login trước khi kịp đổi mã lấy phiên, và tính năng
// chết lặng mà không báo gì.
const PUBLIC_PATHS = ["/", "/login", "/register", "/quen-mat-khau", "/auth/callback"];

// Every route under `app/(app)/` renders through `app/(app)/layout.tsx`, which
// unconditionally awaits `requireProfile()` → `supabase.auth.getUser()`.
const PROTECTED_APP_PREFIXES = [
  "/calendar",
  "/attendance",
  "/leave",
  "/swaps",
  "/manager",
  "/account",
];

function isProtectedAppPath(pathname: string): boolean {
  return PROTECTED_APP_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const { pathname } = request.nextUrl;
  const isPublicPath = PUBLIC_PATHS.includes(pathname);

  // Self-hosted Supabase signs access tokens with HS256 (empty JWKS), so
  // `supabase.auth.getClaims()` always falls back to a network `GET /auth/v1/user`.
  // On protected `app/(app)/*` routes where the access token still has >90s
  // before expiry (no refresh needed), skip that duplicate GoTrue round-trip
  // and let `app/(app)/layout.tsx`'s `requireProfile()` → `getUser()` perform
  // the real cryptographic check against GoTrue immediately after.
  //
  // Expired/near-expiry tokens, missing cookies, and public paths (which may
  // redirect authenticated users to `/calendar`) still go through `getClaims()`
  // so token refresh and redirects keep working identically.
  if (isProtectedAppPath(pathname)) {
    const hint = parseSupabaseSessionCookie(
      request.cookies.getAll(),
      process.env.NEXT_PUBLIC_SUPABASE_URL
    );
    if (hint && isTokenFreshEnoughToSkipProxyRefresh(hint.exp)) {
      return response;
    }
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
