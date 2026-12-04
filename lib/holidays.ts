import { unstable_cache } from "next/cache";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { fetchHolidaysFromClient } from "@/lib/holidays-query";
import type { Holiday } from "@/types";

export const HOLIDAYS_CACHE_TAG = "holidays";

// Public Vietnamese holidays are display-only, identical for every authenticated
// user (`holidays_select_authenticated` is `USING (true)`), and never gate any
// permission or business rule. Short 60s TTL keeps multi-replica staleness
// bounded to at most 1 minute (with `updateTag` clearing the local replica
// immediately on edit), while `fetchHolidaysFromClient` throws on DB errors so
// `unstable_cache` never caches a transient failure as `[]`.
//
// Callers must still sit behind `requireProfile()` before calling this.
export const getHolidays = unstable_cache(
  async (): Promise<Holiday[]> => fetchHolidaysFromClient(supabaseAdmin),
  ["holidays"],
  { revalidate: 60, tags: [HOLIDAYS_CACHE_TAG] }
);
