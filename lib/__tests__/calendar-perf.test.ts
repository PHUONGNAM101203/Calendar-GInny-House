import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isTokenFreshEnoughToSkipProxyRefresh,
  parseSupabaseSessionCookie,
} from "@/lib/supabase/jwt";
import { permKey, scopePermissionsForRole } from "@/lib/permissions";
import {
  canApproveLeaveFor,
  canApproveShiftRequestFor,
  canApproveSwapRequestFor,
  canCreateShiftFor,
  canManageAttendanceFor,
} from "@/lib/roles";

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

function encodeBase64Session(session: Record<string, unknown>): string {
  return "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url");
}

describe("parseSupabaseSessionCookie", () => {
  const validSub = "5e3716f7-ba6e-487f-bbf5-4236af929b3b";

  it("parses a single base64-prefixed @supabase/ssr cookie", () => {
    const jwt = makeJwt({ sub: validSub, exp: 1800000000, role: "authenticated" });
    const value = encodeBase64Session({ access_token: jwt, refresh_token: "r" });
    const parsed = parseSupabaseSessionCookie([
      { name: "cal_compact", value: "0" },
      { name: "sb-sb-calendar-auth-token", value },
    ]);
    assert.deepEqual(parsed, { sub: validSub, exp: 1800000000 });
  });

  it("reassembles chunked cookies in index order regardless of input order", () => {
    const jwt = makeJwt({ sub: validSub, exp: 1800000123 });
    const full = encodeBase64Session({ access_token: jwt, refresh_token: "long-refresh-token" });
    const c0 = full.slice(0, 40);
    const c1 = full.slice(40, 90);
    const c2 = full.slice(90);

    const parsed = parseSupabaseSessionCookie([
      { name: "sb-sb-calendar-auth-token.2", value: c2 },
      { name: "sb-sb-calendar-auth-token.0", value: c0 },
      { name: "sb-sb-calendar-auth-token.1", value: c1 },
    ]);
    assert.deepEqual(parsed, { sub: validSub, exp: 1800000123 });
  });

  it("returns null when chunk indices have a gap", () => {
    const jwt = makeJwt({ sub: validSub, exp: 1800000123 });
    const full = encodeBase64Session({ access_token: jwt });
    const parsed = parseSupabaseSessionCookie([
      { name: "sb-sb-calendar-auth-token.0", value: full.slice(0, 40) },
      { name: "sb-sb-calendar-auth-token.2", value: full.slice(40) },
    ]);
    assert.equal(parsed, null);
  });

  it("parses plain JSON and URI-encoded JSON session cookies", () => {
    const jwt = makeJwt({ sub: validSub, exp: 1800000200 });
    const rawJson = JSON.stringify({ access_token: jwt });
    assert.deepEqual(
      parseSupabaseSessionCookie([{ name: "sb-local-auth-token", value: rawJson }]),
      { sub: validSub, exp: 1800000200 }
    );
    assert.deepEqual(
      parseSupabaseSessionCookie([
        { name: "sb-local-auth-token", value: encodeURIComponent(rawJson) },
      ]),
      { sub: validSub, exp: 1800000200 }
    );
  });

  it("rejects non-UUID sub, missing exp, malformed payload, or absent cookie", () => {
    assert.equal(parseSupabaseSessionCookie([]), null);
    assert.equal(
      parseSupabaseSessionCookie([{ name: "sb-x-auth-token", value: "base64-not-json" }]),
      null
    );
    assert.equal(
      parseSupabaseSessionCookie([
        {
          name: "sb-x-auth-token",
          value: encodeBase64Session({ access_token: makeJwt({ sub: "not-a-uuid", exp: 1800000000 }) }),
        },
      ]),
      null
    );
    assert.equal(
      parseSupabaseSessionCookie([
        {
          name: "sb-x-auth-token",
          value: encodeBase64Session({ access_token: makeJwt({ sub: validSub }) }),
        },
      ]),
      null
    );
  });

  it("scopes to the matching project cookie when multiple Supabase cookies exist", () => {
    const otherSub = "11111111-1111-4111-8111-111111111111";
    const cookies = [
      {
        name: "sb-sb-elanchy-auth-token",
        value: encodeBase64Session({
          access_token: makeJwt({ sub: otherSub, exp: 1800000001 }),
        }),
      },
      {
        name: "sb-sb-calendar-auth-token",
        value: encodeBase64Session({
          access_token: makeJwt({ sub: validSub, exp: 1800000999 }),
        }),
      },
    ];
    assert.equal(parseSupabaseSessionCookie(cookies), null);
    assert.deepEqual(
      parseSupabaseSessionCookie(cookies, "https://sb-calendar.103-82-135-157.sslip.io"),
      { sub: validSub, exp: 1800000999 }
    );
  });
});

describe("isTokenFreshEnoughToSkipProxyRefresh", () => {
  it("requires strictly more than leeway seconds before expiry", () => {
    assert.equal(isTokenFreshEnoughToSkipProxyRefresh(1091, 1000, 90), true);
    assert.equal(isTokenFreshEnoughToSkipProxyRefresh(1090, 1000, 90), false);
    assert.equal(isTokenFreshEnoughToSkipProxyRefresh(999, 1000, 90), false);
  });
});

describe("scopePermissionsForRole", () => {
  const full = new Set([
    permKey("coo", "customer_care", "approve_leave"),
    permKey("coo", "customer_care", "create_shift"),
    permKey("coo", "operations_staff", "approve_swap"),
    permKey("coo", "customer_care", "approve_swap"),
    permKey("hr", "student_affairs", "approve_shift_request"),
    permKey("training_director", "teacher", "manage_attendance"),
  ]);

  it("keeps only entries for the viewer role while preserving all role predicates", () => {
    const cooScoped = scopePermissionsForRole(full, "coo");
    assert.equal(cooScoped.size, 4);
    assert.equal(canApproveLeaveFor("coo", "customer_care", cooScoped), true);
    assert.equal(canCreateShiftFor("coo", "customer_care", cooScoped), true);
    assert.equal(
      canApproveSwapRequestFor("coo", "customer_care", "operations_staff", cooScoped),
      true
    );
    assert.equal(canApproveShiftRequestFor("coo", "student_affairs", cooScoped), false);
  });

  it("returns empty set for ceo/technical/front-line roles without breaking ceo/technical overrides", () => {
    const ceoScoped = scopePermissionsForRole(full, "ceo");
    assert.equal(ceoScoped.size, 0);
    assert.equal(canApproveLeaveFor("ceo", "teacher", ceoScoped), true);
    assert.equal(canCreateShiftFor("ceo", "teacher", ceoScoped), true);
    assert.equal(canManageAttendanceFor("ceo", "teacher", ceoScoped), true);

    const techScoped = scopePermissionsForRole(full, "technical");
    assert.equal(techScoped.size, 0);
    assert.equal(canCreateShiftFor("technical", "teacher", techScoped), true);
    assert.equal(canManageAttendanceFor("technical", "teacher", techScoped), true);
    assert.equal(canApproveLeaveFor("technical", "teacher", techScoped), false);

    const teacherScoped = scopePermissionsForRole(full, "teacher");
    assert.equal(teacherScoped.size, 0);
    assert.equal(canCreateShiftFor("teacher", "teacher", teacherScoped), false);
  });
});
