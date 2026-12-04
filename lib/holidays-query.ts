import type { Holiday } from "@/types";

export type HolidaysQueryResult = PromiseLike<{
  data: unknown[] | null;
  error: { message: string } | null;
}>;

export type HolidaysQueryClient = {
  from: (table: "holidays") => {
    select: (columns: string) => {
      order: (column: string) => HolidaysQueryResult;
    };
  };
};

// Throws on any Supabase error or null payload so Next.js `unstable_cache`
// never caches a transient DB/PostgREST failure as `[]`.
export async function fetchHolidaysFromClient(client: HolidaysQueryClient): Promise<Holiday[]> {
  const { data, error } = await client
    .from("holidays")
    .select("id, name, start_date, end_date, half_day, start_time, note")
    .order("start_date");

  if (error) {
    throw new Error(`Failed to load holidays: ${error.message}`);
  }
  if (!data) {
    throw new Error("Failed to load holidays: empty response");
  }
  return data as Holiday[];
}
