import { unstable_cache } from "next/cache";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { Holiday } from "@/types";

export const HOLIDAYS_CACHE_TAG = "holidays";

// Public Vietnamese holidays are identical for every authenticated user
// (`holidays_select_authenticated` is `USING (true)`) and change only a few
// times a year. Cached across requests with a 5-minute TTL (short enough for
// multi-replica consistency) and immediately invalidated via `updateTag` in
// `actions/holidays.ts`.
//
// Callers must still sit behind `requireProfile()` before calling this.
export const getHolidays = unstable_cache(
  async (): Promise<Holiday[]> => {
    const { data } = await supabaseAdmin
      .from("holidays")
      .select("id, name, start_date, end_date, half_day, start_time, note")
      .order("start_date");
    return (data as Holiday[]) ?? [];
  },
  ["holidays"],
  { revalidate: 300, tags: [HOLIDAYS_CACHE_TAG] }
);
