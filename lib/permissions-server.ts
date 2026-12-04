import { cache } from "react";
import { unstable_cache } from "next/cache";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { permKey, type GroupPermissions, type GroupPermissionType } from "@/lib/permissions";
import type { Role } from "@/types";

export const GROUP_PERMISSIONS_CACHE_TAG = "group-permissions";

// Uses supabaseAdmin (service role, bypasses RLS) because group_permissions
// is readable only by `technical` (see 0047's RLS policy), but every
// authenticated request — regardless of the viewer's own role — needs to
// resolve whether IT has a given permission. Same pattern lib/push.ts
// already uses for cross-account lookups. Import ONLY from Server
// Components, Server Actions, or other server-only libs — never from
// lib/roles.ts or any "use client" file (see lib/permissions.ts's header
// comment for why that broke production once already).
//
// Cached across requests via unstable_cache (5-minute TTL + immediate
// `updateTag` in `actions/group-permissions.ts`), and wrapped in React's
// cache() so layout + page in the same request share one `Set` instance.
// Safe to cache globally: it takes no arguments and reads via the
// service-role client, so the result never depends on the caller's cookies
// or role.
const getCachedGroupPermissionKeys = unstable_cache(
  async (): Promise<string[]> => {
    const { data } = await supabaseAdmin
      .from("group_permissions")
      .select("manager_role, target_role, permission");
    return (data ?? []).map((r) =>
      permKey(r.manager_role as Role, r.target_role as Role, r.permission as GroupPermissionType)
    );
  },
  ["group-permissions"],
  { revalidate: 300, tags: [GROUP_PERMISSIONS_CACHE_TAG] }
);

export const getGroupPermissions = cache(async (): Promise<GroupPermissions> => {
  return new Set(await getCachedGroupPermissionKeys());
});
