import { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  fetchBlockList,
  fetchCustomerNames,
  insertBlockListEntry,
  updateBlockListStatus,
} from "../supabase/sales_report_block_lists";

/* ---------------- helpers ---------------- */

const STATUS_STYLES = {
  block: "bg-rose-50 text-rose-600 ring-1 ring-rose-200",
  active: "bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200",
};

const STATUS_LABELS = { block: "Blocked", active: "Active" };

const formatDate = (iso) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

const norm = (s) => (s || "").trim().toLowerCase();

/* ---------------- small components ---------------- */

function StatusBadge({ status }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
        STATUS_STYLES[status] || "bg-slate-100 text-slate-500 ring-1 ring-slate-200"
      }`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {STATUS_LABELS[status] || status}
    </span>
  );
}

/** single-select dropdown with a search box */
function SearchableSelect({ value, options, onChange, placeholder, loading }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const shown = search.trim()
    ? options.filter((o) => o.toLowerCase().includes(search.trim().toLowerCase()))
    : options;

  const pick = (opt) => {
    onChange(opt);
    setOpen(false);
    setSearch("");
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-left text-sm transition-colors ${
          open ? "border-orange-400" : "border-slate-200 hover:border-slate-300"
        }`}
      >
        <span className={`truncate ${value ? "text-slate-800" : "text-slate-400"}`}>
          {value || (loading ? "Loading customers…" : placeholder)}
        </span>
        <svg
          className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <>
          {/* click-away backdrop */}
          <div className="fixed inset-0 z-[60]" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full z-[70] mt-1.5 w-full rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="border-b border-slate-100 p-2">
              <input
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer…"
                className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 placeholder-slate-400 outline-none focus:border-orange-400"
              />
            </div>
            <div className="max-h-56 overflow-y-auto p-1.5 [scrollbar-width:thin]">
              {shown.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-slate-400">No match.</p>
              ) : (
                shown.map((opt) => (
                  <button
                    type="button"
                    key={opt}
                    onClick={() => pick(opt)}
                    className={`block w-full truncate rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-orange-50 ${
                      opt === value ? "bg-orange-50 font-medium text-orange-700" : "text-slate-700"
                    }`}
                    title={opt}
                  >
                    {opt}
                  </button>
                ))
              )}
            </div>
            <div className="border-t border-slate-100 px-2.5 py-1.5 text-[10px] text-slate-400">
              {shown.length} of {options.length} customers
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------------- main component ---------------- */

export default function BlockList() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);

  const [customers, setCustomers] = useState([]);
  const [customersLoading, setCustomersLoading] = useState(true);

  const [search, setSearch] = useState("");

  // add card
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ particulars: "", status: "block" });
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);

  // inline status edit
  const [editingId, setEditingId] = useState(null);
  const [editStatus, setEditStatus] = useState("block");
  const [updating, setUpdating] = useState(false);

  /* load the block list and the customer names once */
  useEffect(() => {
    (async () => {
      setLoading(true);
      const { data, error } = await fetchBlockList();
      if (error) setErrorMsg(error.message || "Failed to load the block list.");
      setItems(data);
      setLoading(false);
    })();

    (async () => {
      setCustomersLoading(true);
      const { data, error } = await fetchCustomerNames();
      if (error) setErrorMsg((cur) => cur || error.message || "Failed to load customers.");
      setCustomers(data);
      setCustomersLoading(false);
    })();
  }, []);

  /* customers that are not already in the block list */
  const availableCustomers = useMemo(() => {
    const taken = new Set(items.map((i) => norm(i.particulars)));
    return customers.filter((c) => !taken.has(norm(c)));
  }, [customers, items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? items.filter((i) => i.particulars.toLowerCase().includes(q)) : items;
  }, [items, search]);

  const blockedCount = items.filter((i) => i.status === "block").length;

  /* ---------- add ---------- */

  const openAdd = () => {
    setForm({ particulars: "", status: "block" });
    setFormError(null);
    setShowAdd(true);
  };

  const closeAdd = () => {
    if (saving) return;
    setShowAdd(false);
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!form.particulars) {
      setFormError("Please select a customer.");
      return;
    }
    setSaving(true);
    setFormError(null);
    const { data, error } = await insertBlockListEntry(form);
    setSaving(false);

    if (error) {
      setFormError(error.message || "Failed to add the customer.");
      return;
    }
    setItems((cur) => [data, ...cur]);
    setShowAdd(false);
  };

  /* ---------- edit status ---------- */

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditStatus(item.status);
    setErrorMsg(null);
  };

  const cancelEdit = () => {
    if (updating) return;
    setEditingId(null);
  };

  const saveEdit = async (item) => {
    if (editStatus === item.status) {
      setEditingId(null);
      return;
    }
    setUpdating(true);
    const { data, error } = await updateBlockListStatus(item.id, editStatus);
    setUpdating(false);

    if (error) {
      setErrorMsg(error.message || "Failed to update the status.");
      return;
    }
    setItems((cur) => cur.map((i) => (i.id === item.id ? { ...i, ...data } : i)));
    setEditingId(null);
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      {/* header */}
      <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="h-5 w-1 rounded-full bg-rose-500" />
          <h2 className="font-semibold text-slate-800">Block List</h2>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600">
            {items.length}
          </span>
          <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-600">
            {blockedCount} blocked
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search list…"
            className="w-44 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 placeholder-slate-400 outline-none focus:border-orange-400"
          />
          <button
            onClick={openAdd}
            className="flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-gradient-to-r from-orange-600 to-orange-500 px-3.5 py-1.5 text-xs font-medium text-white shadow shadow-orange-600/30 transition-all hover:brightness-110"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            Add
          </button>
        </div>
      </div>

      {/* error banner */}
      <AnimatePresence>
        {errorMsg && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="overflow-hidden border-b border-rose-100 bg-rose-50 px-5 py-2.5 text-sm text-rose-600"
          >
            {errorMsg}
          </motion.div>
        )}
      </AnimatePresence>

      {/* list */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="bg-slate-50">
            <tr className="border-b border-slate-200">
              {["Particulars", "Status", "Updated", "Action"].map((h) => (
                <th
                  key={h}
                  className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 5 }).map((_, r) => (
                <tr key={r} className="border-b border-slate-100">
                  {Array.from({ length: 4 }).map((__, c) => (
                    <td key={c} className="px-4 py-3.5">
                      <div
                        className="h-3.5 animate-pulse rounded-full bg-slate-200"
                        style={{ width: `${50 + ((r + c) % 4) * 12}%` }}
                      />
                    </td>
                  ))}
                </tr>
              ))
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-5 py-14 text-center text-slate-400">
                  {items.length === 0
                    ? "No customers in the block list yet. Use Add to create the first entry."
                    : "No entries match your search."}
                </td>
              </tr>
            ) : (
              filtered.map((item, i) => {
                const isEditing = editingId === item.id;
                return (
                  <motion.tr
                    key={item.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: Math.min(i, 10) * 0.02, duration: 0.25, ease: "easeOut" }}
                    className="border-b border-slate-100 odd:bg-slate-50/50 hover:bg-orange-50/50"
                  >
                    <td className="max-w-[320px] truncate px-4 py-3 font-medium text-slate-700" title={item.particulars}>
                      {item.particulars}
                    </td>
                    <td className="px-4 py-3">
                      {isEditing ? (
                        <select
                          value={editStatus}
                          onChange={(e) => setEditStatus(e.target.value)}
                          disabled={updating}
                          className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 outline-none focus:border-orange-400"
                        >
                          <option value="block">Block</option>
                          <option value="active">Active</option>
                        </select>
                      ) : (
                        <StatusBadge status={item.status} />
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                      {formatDate(item.updated_at)}
                    </td>
                    <td className="px-4 py-3">
                      {isEditing ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => saveEdit(item)}
                            disabled={updating}
                            className="rounded-lg bg-emerald-500 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-emerald-600 disabled:opacity-50"
                          >
                            {updating ? "Saving…" : "Save"}
                          </button>
                          <button
                            onClick={cancelEdit}
                            disabled={updating}
                            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => startEdit(item)}
                          className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-orange-400 hover:text-orange-600"
                        >
                          <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536M9 13l6.768-6.768a2.5 2.5 0 013.536 3.536L12.536 16.536 8 18l1-5z" />
                          </svg>
                          Edit
                        </button>
                      )}
                    </td>
                  </motion.tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* add card */}
      <AnimatePresence>
        {showAdd && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={closeAdd}
          >
            <motion.form
              onSubmit={handleAdd}
              onClick={(e) => e.stopPropagation()}
              initial={{ opacity: 0, y: 24, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.97 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
            >
              <h3 className="text-lg font-semibold text-slate-800">Add to Block List</h3>
              <p className="mt-1 text-xs text-slate-500">
                Pick a customer from the sales report. Customers already in the list are hidden.
              </p>

              <div className="mt-5 space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">Particulars</label>
                  <SearchableSelect
                    value={form.particulars}
                    options={availableCustomers}
                    onChange={(v) => setForm((f) => ({ ...f, particulars: v }))}
                    placeholder="Select a customer"
                    loading={customersLoading}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">Status</label>
                  <select
                    value={form.status}
                    onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
                    className="w-full cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-orange-400"
                  >
                    <option value="block">Block</option>
                    <option value="active">Active</option>
                  </select>
                </div>

                {formError && (
                  <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-600">
                    {formError}
                  </p>
                )}
              </div>

              <div className="mt-6 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={closeAdd}
                  disabled={saving}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2 text-sm font-medium text-white shadow shadow-orange-600/30 transition-all hover:brightness-110 disabled:opacity-50"
                >
                  {saving ? "Adding…" : "Add"}
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}