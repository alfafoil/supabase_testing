import { supabase } from "./createClient";

const TABLE = "sales_report_block_lists";

/**
 * Fetch every row of sales_report_block_lists (newest first).
 * Row: { id, particulars, status, created_at, updated_at }
 */
export async function fetchBlockList() {
  const { data, error } = await supabase
    .from(TABLE)
    .select("id, particulars, status, created_at, updated_at")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Error fetching block list:", error);
    return { data: [], error };
  }
  return { data: data ?? [], error: null };
}

/** Normalise a customer name so matching ignores case and edge spaces. */
export const blockKey = (name) => (name || "").trim().toLowerCase();

/**
 * Names of customers whose status is "block", as a Set of blockKey() values.
 * Used to hide those customers from the report pages.
 */
export async function fetchBlockedNames() {
  const { data, error } = await supabase
    .from(TABLE)
    .select("particulars")
    .eq("status", "block");

  if (error) {
    console.error("Error fetching blocked customers:", error);
    return { data: new Set(), error };
  }
  return { data: new Set((data ?? []).map((r) => blockKey(r.particulars))), error: null };
}

/**
 * Distinct customer names (sales_report.particulars) for the dropdown.
 * Supabase returns at most 1000 rows per request, so page through the table.
 */
export async function fetchCustomerNames() {
  const PAGE = 1000;
  const names = new Set();

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("sales_report")
      .select("particulars")
      .range(from, from + PAGE - 1);

    if (error) {
      console.error("Error fetching customer names:", error);
      return { data: [], error };
    }

    for (const r of data ?? []) {
      const name = (r.particulars || "").trim();
      if (name) names.add(name);
    }
    if (!data || data.length < PAGE) break;
  }

  return { data: [...names].sort((a, b) => a.localeCompare(b)), error: null };
}

/**
 * Insert one block list entry.
 * payload: { particulars, status } where status is "block" or "active"
 */
export async function insertBlockListEntry({ particulars, status }) {
  const { data, error } = await supabase
    .from(TABLE)
    .insert([{ particulars: particulars.trim(), status }])
    .select();

  if (error) {
    console.error("Error inserting block list entry:", error);
    // 23505 = unique violation (same customer already in the list)
    if (error.code === "23505") {
      return { data: null, error: { ...error, message: "This customer is already in the block list." } };
    }
    return { data: null, error };
  }
  return { data: data?.[0] ?? null, error: null };
}

/**
 * Change the status of one entry. updated_at is refreshed by a database trigger.
 */
export async function updateBlockListStatus(id, status) {
  const { data, error } = await supabase
    .from(TABLE)
    .update({ status })
    .eq("id", id)
    .select();

  if (error) {
    console.error("Error updating block list status:", error);
    return { data: null, error };
  }
  return { data: data?.[0] ?? null, error: null };
}