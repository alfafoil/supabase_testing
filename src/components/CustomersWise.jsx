import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import CustomerInfoCard from "./CustomerInfoCard";
import { fetchMdFollowupLists, fetchFollowupDetails, nameKey } from "../supabase/mdFollowupSummary";
import { fetchBlockedNames, blockKey } from "../supabase/sales_report_block_lists";

/* ---------------- constants / helpers ---------------- */

const MONTHS = {
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
};

/** "Apr-23" -> sortable number 2304 */
const monthSortKey = (my) => {
  if (!my) return 0;
  const [m, y] = my.split("-");
  return (2000 + parseInt(y, 10)) * 100 + (MONTHS[m] || 0);
};

/** "Aug-26" -> absolute month index (for last-N-months maths) */
const monthIndex = (my) => {
  if (!my) return null;
  const [m, y] = my.split("-");
  if (!MONTHS[m]) return null;
  return (2000 + parseInt(y, 10)) * 12 + (MONTHS[m] - 1);
};

/** "Aug-26" -> "2026-Aug" (column header format, like the sheet) */
const monthLabel = (my) => {
  const [m, y] = my.split("-");
  return `20${y}-${m}`;
};

/** current Indian financial year (Apr–Mar) of a date, e.g. "2026-2027" */
const fyOfDate = (d) =>
  d.getMonth() + 1 >= 4
    ? `${d.getFullYear()}-${d.getFullYear() + 1}`
    : `${d.getFullYear() - 1}-${d.getFullYear()}`;

/** full Indian-format amount, no decimals */
const inr0 = (n) => Math.round(Number(n) || 0).toLocaleString("en-IN");

/* Possible date field names on the sales rows; the first one found is used */
const SALE_DATE_FIELDS = ["date", "voucher_date", "sale_date", "txn_date"];

const saleDateOf = (r) => {
  for (const f of SALE_DATE_FIELDS) {
    if (r[f]) {
      const d = new Date(r[f]);
      if (!isNaN(d)) return d;
    }
  }
  return null;
};

/** any date value -> dd-mm-yyyy, or "—" when empty or invalid */
const fmtDate = (v) => {
  if (!v) return "—";
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d)) return String(v);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${d.getFullYear()}`;
};

/** the sheet's conditional-format rules -> a color name */
const cellColor = (v, baseline) => {
  if (v == null) return "red";
  const ratio = v / baseline;
  if (ratio > 0.8) return "green";
  if (ratio < 0.5) return "blue";
  return "yellow";
};

const COLOR_CLS = {
  green: "bg-emerald-200/80 font-semibold text-emerald-900",
  yellow: "bg-yellow-100 font-semibold text-yellow-800",
  blue: "bg-blue-400/70 font-semibold text-blue-950", // deeper blue — clearly different from green
  red: "bg-rose-200/80 text-rose-400",
};

/* Color Wise chips — Red ("no sale") is intentionally NOT here anymore;
   it has its own dedicated filter (with its own "Apply On" scope) right
   under the color legend, since it needs to be checked independently of
   Green/Yellow/Blue. */
const COLOR_FILTERS = [
  { key: "green", label: "Green", dot: "bg-emerald-400" },
  { key: "yellow", label: "Yellow", dot: "bg-yellow-400" },
  { key: "blue", label: "Blue", dot: "bg-blue-600" },
];

/* which month column a scope-based filter (Color Wise, or the dedicated
   Red filter) is applied on — each option maps to ONE column: current =
   1st (newest) column, previous = 2nd column, third = 3rd column.
   Selecting several means the condition must hold in ALL of them. */
const SCOPE_OPTIONS = ["current", "previous", "third"];
const SCOPE_LABELS = {
  current: "Current Month (1st column)",
  previous: "Previous Month (2nd column)",
  third: "3rd Month (3rd column)",
};
const DEFAULT_SCOPE = ["current"];
const SCOPE_COL = { current: 0, previous: 1, third: 2 };

/* the four trailing-month summary columns — each is the MAXIMUM of any
   single month's total debit within its range (not a sum), relative to
   today, EXCLUDING the current (in-progress) month:
     Last 4 Month : month -1 .. month -4
     5-8 Month    : month -5 .. month -8
     9-12 Month   : month -9 .. month -12
     Last 1 Year  : month -1 .. month -12
   (Last 1 Year is also the baseline for the Green/Yellow/Blue/Red color
   coding of the month cells — see statsByName below) */
const SPECIAL_COL_OPTIONS = ["lastYear", "last4", "m5to8", "m9to12"];
const SPECIAL_COL_LABELS = {
  lastYear: "Last 1 Year",
  last4: "Last 4 Month",
  m5to8: "5-8 Month",
  m9to12: "9-12 Month",
};

const OPERATION_OPTIONS = [
  { key: "more", label: "More Than" },
  { key: "less", label: "Less Than" },
  { key: "equal", label: "Equal To" },
  { key: "between", label: "In Between" },
];

/* Rank On — which summary figure decides the Rank column / row order.
   Defaults to LAST 1 YEAR, matching the existing behavior. */
const RANK_ON_OPTIONS = ["total", "yyTotal", "allTimeTotal", "lastYear"];
const RANK_ON_LABELS = {
  total: "FY TOTAL",
  yyTotal: "YY TOTAL",
  allTimeTotal: "GRAND TOTAL",
  lastYear: "LAST 1 YEAR",
};
const DEFAULT_RANK_ON = "lastYear";

const LAKH = 100000;

/* ---------------- reusable multi-select dropdown (checkboxes) ---------------- */

function MultiSelectDropdown({ label, options, selected, onToggle, onClear, searchable = false, formatOption = (o) => o, emptyText }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const shown =
    searchable && search.trim()
      ? options.filter((o) => o.toLowerCase().includes(search.trim().toLowerCase()))
      : options;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-all ${
          selected.length
            ? "border-orange-300 bg-orange-50 text-orange-700"
            : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
        }`}
      >
        {label}
        {selected.length > 0 && (
          <span className="rounded-full bg-orange-500 px-1.5 text-[10px] font-bold text-white">
            {selected.length}
          </span>
        )}
        <svg
          className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <>
          {/* click-away backdrop */}
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white shadow-xl">
            {searchable && (
              <div className="border-b border-slate-100 p-2">
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Search ${label.toLowerCase()}…`}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 placeholder-slate-400 outline-none focus:border-orange-400"
                />
              </div>
            )}
            <div className="max-h-56 overflow-y-auto p-1.5 [scrollbar-width:thin]">
              {shown.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-slate-400">No match.</p>
              ) : (
                shown.map((opt) => (
                  <label
                    key={opt}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-slate-700 hover:bg-orange-50"
                  >
                    <input
                      type="checkbox"
                      checked={selected.includes(opt)}
                      onChange={() => onToggle(opt)}
                      className="h-3.5 w-3.5 shrink-0 accent-orange-500"
                    />
                    <span className="truncate" title={formatOption(opt)}>{formatOption(opt)}</span>
                  </label>
                ))
              )}
            </div>
            <div className="flex items-center justify-between border-t border-slate-100 px-2.5 py-1.5">
              <span className="text-[10px] text-slate-400">
                {selected.length ? `${selected.length} selected` : emptyText || `All ${label.toLowerCase()}`}
              </span>
              <button
                onClick={onClear}
                className="text-[11px] font-medium text-orange-600 hover:text-orange-700"
              >
                Clear
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------------- component ---------------- */

/**
 * CustomersWise — customer × month pivot of debit amounts
 * (like the "Customer Wise Summary" sheet: one row per customer,
 * one column per month, newest month first, frozen customer column).
 *
 * Props:
 *  - rows    : array from fetchSalesReport() -> { particulars, debit, month_year, salesman_name, fy, ... }
 *  - loading : boolean (optional)
 */
export default function CustomersWise({ rows: allRows = [], loading: dataLoading = false, onRefresh }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [exportType, setExportType] = useState("excel"); // "excel" | "pdf" — default Excel
  const [pageSize, setPageSize] = useState(25); // default 25 per page

  /* customers whose status is "block" in sales_report_block_lists are hidden
     from this whole page (grid, ranking, totals, dropdowns and export) */
  const [blockedKeys, setBlockedKeys] = useState(new Set());
  const [blockedReady, setBlockedReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchBlockedNames().then(({ data }) => {
      if (cancelled) return;
      setBlockedKeys(data);
      setBlockedReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = useMemo(
    () =>
      blockedKeys.size
        ? allRows.filter((r) => !blockedKeys.has(blockKey(r.particulars)))
        : allRows,
    [allRows, blockedKeys]
  );
  const loading = dataLoading || !blockedReady;

  /* "i" button -> Additional Information card: which customer's card is open */
  const [infoCustomer, setInfoCustomer] = useState(null);

  /* the two quick filters "Today's Followup" and "Client Followed By Me":
     each list = { count, names } read from sales_inqury_master (names = company names) */
  const [mdLists, setMdLists] = useState({
    followed: { count: 0, names: new Set() },
    today: { count: 0, names: new Set() },
    missed: { count: 0, names: new Set() },
  });
  const [mdReload, setMdReload] = useState(0); // bump to re-fetch after the card saves / unfollows
  const [todayOnly, setTodayOnly] = useState(false);
  const [mineOnly, setMineOnly] = useState(false);
  const [missedOnly, setMissedOnly] = useState(false);
  const [mdError, setMdError] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetchMdFollowupLists()
      .then((lists) => {
        if (cancelled) return;
        setMdLists(lists);
        setMdError("");
      })
      .catch((err) => {
        console.error("MD followup summary failed:", err);
        if (!cancelled) setMdError(err?.message || "request failed");
      });
    return () => {
      cancelled = true;
    };
  }, [mdReload]);

  /* filters */
  const [colorFilter, setColorFilter] = useState([]); // [] = all colors (Green/Yellow/Blue only)
  const [colorScope, setColorScope] = useState(DEFAULT_SCOPE); // which months the color filter checks
  const [salesmanFilter, setSalesmanFilter] = useState([]); // [] = all salesmen
  const [fyFilter, setFyFilter] = useState([]); // [] = all financial years
  const [custSelected, setCustSelected] = useState([]); // [] = all customers
  const [monthSelected, setMonthSelected] = useState([]); // [] = all month columns

  /* dedicated Red ("no sale") filter — separate from Color Wise so its
     month scope can be set independently */
  const [redFilter, setRedFilter] = useState(false);
  const [redScope, setRedScope] = useState(DEFAULT_SCOPE);

  /* Special Filter — number filter on the 4 trailing-month summary columns.
     "Apply On" defaults to Last 1 Year; the filter itself only activates
     once an Operation + value are also chosen. */
  const [specialOp, setSpecialOp] = useState("more"); // "" | "more" | "less" | "equal" | "between" — defaults to "More Than"
  const [specialCols, setSpecialCols] = useState(["lastYear"]); // subset of SPECIAL_COL_OPTIONS
  const [specialValue, setSpecialValue] = useState(""); // lakhs, for more/less/equal
  const [specialFrom, setSpecialFrom] = useState(""); // lakhs, for between
  const [specialTo, setSpecialTo] = useState(""); // lakhs, for between

  /* Rank On — decides which figure (Last 1 Year or Grand Total) the Rank
     column / row order is based on. Defaults to Last 1 Year. */
  const [rankOn, setRankOn] = useState(DEFAULT_RANK_ON);

  /* default the FY filter to the current financial year, once, as soon as
     the data actually contains it — mirrors the Sales Report page's default */
  const didInitFy = useRef(false);
  useEffect(() => {
    if (didInitFy.current || !rows.length) return;
    didInitFy.current = true;
    const defFy = fyOfDate(new Date());
    if (rows.some((r) => r.fy === defFy)) setFyFilter([defFy]);
  }, [rows]);

  /* Salesman / FY option lists — always the FULL universe, unaffected by
     any currently-selected filter (so the dropdowns never shrink on you) */
  const salesmanOptions = useMemo(() => {
    const set = new Set(rows.map((r) => r.salesman_name).filter(Boolean));
    return [...set].sort();
  }, [rows]);

  const fyOptions = useMemo(() => {
    const set = new Set(rows.map((r) => r.fy).filter(Boolean));
    return [...set].sort();
  }, [rows]);

  const toggleSalesman = (name) =>
    setSalesmanFilter((cur) =>
      cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]
    );

  const toggleFy = (fy) =>
    setFyFilter((cur) =>
      cur.includes(fy) ? cur.filter((f) => f !== fy) : [...cur, fy]
    );

  /* rows used for the main grid (month columns + pivot cells): Salesman
     AND FY both narrow this */
  const gridRows = useMemo(() => {
    return rows.filter((r) => {
      if (salesmanFilter.length && !salesmanFilter.includes(r.salesman_name)) return false;
      if (fyFilter.length && !fyFilter.includes(r.fy)) return false;
      return true;
    });
  }, [rows, salesmanFilter, fyFilter]);

  /* rows used for the Last 1 Year / Last 4 Month / 5-8 / 9-12 / Grand Total
     summary columns: Salesman narrows these too, but FY never does — those
     columns always look at the true, unfiltered trailing months */
  const statsRows = useMemo(() => {
    if (!salesmanFilter.length) return rows;
    return rows.filter((r) => salesmanFilter.includes(r.salesman_name));
  }, [rows, salesmanFilter]);

  /* month columns present in the (Salesman + FY filtered) data — newest first */
  const monthCols = useMemo(() => {
    const set = new Set(gridRows.map((r) => r.month_year).filter(Boolean));
    return [...set].sort((a, b) => monthSortKey(b) - monthSortKey(a));
  }, [gridRows]);

  /* pivot: one row per customer (particulars), one cell per month —
     built from gridRows so Salesman/FY narrow the grid itself; also
     tracks the set of salesmen who sold to this customer, for export.
     "total" here is the sum over gridRows, i.e. it already respects both
     the Salesman filter AND the FY filter — this is what "FY TOTAL"
     below is built from, so selecting one or more FYs in the FY dropdown
     sums exactly those FY(s) into FY TOTAL. */
  const customersBase = useMemo(() => {
    const map = new Map();
    for (const r of gridRows) {
      const name = (r.particulars || "Unknown").trim();
      if (!map.has(name)) map.set(name, { name, total: 0, months: {}, salesmen: new Set() });
      const c = map.get(name);
      const amt = Number(r.debit) || 0;
      c.total += amt;
      if (r.month_year) c.months[r.month_year] = (c.months[r.month_year] || 0) + amt;
      if (r.salesman_name) c.salesmen.add(r.salesman_name.trim());
    }
    return map;
  }, [gridRows]);

  /* summary stats (GRAND TOTAL / Last 1 Year / Last 4 Month / 5-8 / 9-12 /
     YY TOTAL + baseline, where baseline = Last 1 Year), always relative to today, from statsRows —
     deliberately independent of the FY filter (and of which months happen
     to be on screen) */
  const statsByName = useMemo(() => {
    // step 1: per-customer, per-month totals (a customer can have several
    // rows landing in the same month) — the four trailing-month summary
    // columns then take the MAX across the months inside their range, not
    // a sum; GRAND TOTAL is the sum across every month, all-time
    const monthSums = new Map(); // name -> Map(month_year -> sum)
    for (const r of statsRows) {
      const name = (r.particulars || "Unknown").trim();
      if (!r.month_year) continue;
      if (!monthSums.has(name)) monthSums.set(name, new Map());
      const m = monthSums.get(name);
      m.set(r.month_year, (m.get(r.month_year) || 0) + (Number(r.debit) || 0));
    }

    const nowD = new Date();
    const nowIdx = nowD.getFullYear() * 12 + nowD.getMonth();

    const map = new Map();
    for (const [name, monthMap] of monthSums.entries()) {
      let last4 = 0, m5to8 = 0, m9to12 = 0, lastYear = 0, allTimeTotal = 0, yyTotal = 0;

      for (const [my, sum] of monthMap.entries()) {
        allTimeTotal += sum;

        const idx = monthIndex(my);
        if (idx == null) continue;
        const diff = nowIdx - idx; // 1 = last month, 2 = two months ago, …

        // the four displayed columns — maximum single month within range
        if (diff >= 1 && diff <= 12) lastYear = Math.max(lastYear, sum);
        if (diff >= 1 && diff <= 4) last4 = Math.max(last4, sum);
        if (diff >= 5 && diff <= 8) m5to8 = Math.max(m5to8, sum);
        if (diff >= 9 && diff <= 12) m9to12 = Math.max(m9to12, sum);

        // YY TOTAL — the SUM of every month from month -1 to month -12
        // (the same window as Last 1 Year), vs. Last 1 Year's MAX single
        // month in that same window — so YY TOTAL is the true trailing-
        // 12-month sales total, always relative to today
        if (diff >= 1 && diff <= 12) yyTotal += sum;

      }

      // baseline for the Green / Yellow / Blue / Red color coding is the
      // "Last 1 Year" column value itself (max single month, month -1 .. -12)
      map.set(name, {
        last4, m5to8, m9to12, lastYear, allTimeTotal, yyTotal,
        baseline: lastYear === 0 ? 1 : lastYear,
      });
    }
    return map;
  }, [statsRows]);

  /* merge grid pivot + stats into the final per-customer rows, then RANK
     them by the figure chosen in "Rank On" (defaults to LAST 1 YEAR, can
     be switched to FY TOTAL / YY TOTAL / GRAND TOTAL) — rank 1 = highest,
     rank 2 = next highest, and so on — and sort the rows in that same
     ascending-rank order. Each entry keeps "total" (from customersBase,
     i.e. the FY-filtered grid total) as-is — that's what FY TOTAL
     displays. */
  const customers = useMemo(() => {
    const list = [...customersBase.values()].map((c) => {
      const s = statsByName.get(c.name) || {
        last4: 0, m5to8: 0, m9to12: 0, lastYear: 0, allTimeTotal: 0, yyTotal: 0, baseline: 1,
      };
      return {
        ...c,
        last4: s.last4,
        m5to8: s.m5to8,
        m9to12: s.m9to12,
        lastYear: s.lastYear,
        allTimeTotal: s.allTimeTotal,
        yyTotal: s.yyTotal,
        baseline: s.baseline,
      };
    });
    list.sort((a, b) => (b[rankOn] || 0) - (a[rankOn] || 0));
    list.forEach((c, i) => {
      c.rank = i + 1;
    });
    return list;
  }, [customersBase, statsByName, rankOn]);

  /* counts shown next to the legend (client counts from sales_inqury_master):
       Today's Followup        = clients whose md_next_followup_date is today
       Client Followed By Me   = clients whose md_followup_by is not empty */
  const followupCounts = { today: mdLists.today.count, mine: mdLists.followed.count, missed: mdLists.missed.count };

  /* debugging aid: company names from those lists that are not in this table
     (no sales in the selected FY / salesman, or a different spelling) */
  useEffect(() => {
    const inTable = new Set(customers.map((c) => nameKey(c.name)));
    const missing = (list) => [...list.names].filter((n) => !inTable.has(n));
    const mine = missing(mdLists.followed);
    const today = missing(mdLists.today);
    if (!mdLists.followed.count && !mdLists.today.count) return;
    console.info(
      `[MD followup] followed: ${mdLists.followed.count} clients (${mine.length} not in table), ` +
        `today: ${mdLists.today.count} clients (${today.length} not in table)`,
      { notInTable: { followed: mine, today } }
    );
  }, [mdLists, customers]);

  /* the month columns the Color Wise filter checks, from the scope dropdown
     (current -> 1st column, previous -> 2nd, third -> 3rd);
     if the user unchecks everything, fall back to the current month */
  const scopedMonths = useMemo(() => {
    const set = new Set();
    for (const key of colorScope) {
      const my = monthCols[SCOPE_COL[key]];
      if (my) set.add(my);
    }
    if (set.size === 0 && monthCols[0]) set.add(monthCols[0]);
    return [...set];
  }, [colorScope, monthCols]);

  /* the month columns the dedicated Red ("no sale") filter checks — same
     idea as scopedMonths above, but with its own independent scope state */
  const redScopedMonths = useMemo(() => {
    const set = new Set();
    for (const key of redScope) {
      const my = monthCols[SCOPE_COL[key]];
      if (my) set.add(my);
    }
    if (set.size === 0 && monthCols[0]) set.add(monthCols[0]);
    return [...set];
  }, [redScope, monthCols]);

  /* is the Special Filter actually configured enough to apply? */
  const specialActive =
    specialOp &&
    specialCols.length > 0 &&
    (specialOp === "between"
      ? specialFrom.trim() !== "" || specialTo.trim() !== ""
      : specialValue.trim() !== "");

  const passesSpecial = (c) => {
    if (!specialActive) return true;
    return specialCols.every((key) => {
      const v = Number(c[key]) || 0;
      if (specialOp === "more") return v > Number(specialValue) * LAKH;
      if (specialOp === "less") return v < Number(specialValue) * LAKH;
      if (specialOp === "equal") return v === Number(specialValue) * LAKH;
      if (specialOp === "between") {
        const from = specialFrom.trim() !== "" ? Number(specialFrom) * LAKH : -Infinity;
        const to = specialTo.trim() !== "" ? Number(specialTo) * LAKH : Infinity;
        return v >= from && v <= to;
      }
      return true;
    });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return customers.filter((c) => {
      if (q && !c.name.toLowerCase().includes(q)) return false;
      if (colorFilter.length) {
        // customer passes only if EVERY selected column has one of the
        // selected colors (e.g. Current + Previous with Blue = blue in both)
        const match = scopedMonths.every((my) =>
          colorFilter.includes(cellColor(c.months[my], c.baseline))
        );
        if (!match) return false;
      }
      // dedicated Red ("no sale") filter — every column in its own scope
      // must be blank; independent of, and combinable with, Color Wise
      if (redFilter) {
        const allBlank = redScopedMonths.every((my) => c.months[my] == null);
        if (!allBlank) return false;
      }
      if (custSelected.length && !custSelected.includes(c.name)) return false;
      // quick filters from the legend row (both can be on together)
      if (todayOnly || mineOnly || missedOnly) {
        const key = nameKey(c.name);
        if (todayOnly && !mdLists.today.names.has(key)) return false;
        if (mineOnly && !mdLists.followed.names.has(key)) return false;
        if (missedOnly && !mdLists.missed.names.has(key)) return false;
      }
      // Special Filter can be combined with Color Wise — both apply together
      if (!passesSpecial(c)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers, query, colorFilter, custSelected, scopedMonths, redFilter, redScopedMonths, specialActive, specialOp, specialCols, specialValue, specialFrom, specialTo, todayOnly, mineOnly, missedOnly, mdLists]);

  const toggleColor = (key) =>
    setColorFilter((cur) =>
      cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
    );

  const toggleScope = (key) =>
    setColorScope((cur) =>
      cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
    );

  const toggleRedScope = (key) =>
    setRedScope((cur) =>
      cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
    );

  const toggleCustomer = (name) =>
    setCustSelected((cur) =>
      cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]
    );

  const toggleMonth = (my) =>
    setMonthSelected((cur) =>
      cur.includes(my) ? cur.filter((m) => m !== my) : [...cur, my]
    );

  const toggleSpecialCol = (key) =>
    setSpecialCols((cur) =>
      cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
    );

  const custOptions = useMemo(() => customers.map((c) => c.name), [customers]);

  const scopeIsDefault =
    colorScope.length === 1 && colorScope[0] === DEFAULT_SCOPE[0];

  const redScopeIsDefault =
    redScope.length === 1 && redScope[0] === DEFAULT_SCOPE[0];

  /* month columns actually shown (Month filter); coloring stays tied to the
     true latest 3 months of the data, whatever columns are visible */
  const visibleMonths = useMemo(
    () => (monthSelected.length ? monthCols.filter((m) => monthSelected.includes(m)) : monthCols),
    [monthCols, monthSelected]
  );
  const recentMonths = useMemo(() => new Set(monthCols.slice(0, 3)), [monthCols]);

  /* pagination */
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const paginated = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    setPage(1);
  }, [
    query, pageSize, rows.length, colorFilter, colorScope,
    salesmanFilter, fyFilter, custSelected, monthSelected,
    redFilter, redScope,
    specialOp, specialCols, specialValue, specialFrom, specialTo,
    rankOn, todayOnly, mineOnly, missedOnly,
  ]);

  const grandTotal = useMemo(
    () => customers.reduce((s, c) => s + c.total, 0),
    [customers]
  );

  /* summary column order, as displayed:
     GRAND TOTAL, FY TOTAL, YY TOTAL, Last 4 Month, 5-8 Month, 9-12 Month,
     Last 1 Year

     FY TOTAL = the sum of debit for whichever financial year(s) are
     currently checked in the "FY" dropdown (fyFilter) — it reuses "total"
     from customersBase, which is already built from gridRows (Salesman +
     FY filtered). Selecting more than one FY there sums all of them
     together into this one column; leaving FY unselected sums every FY
     (all-time), same as no FY filter being applied to the grid.

     YY TOTAL = the SUM of every month from month -1 to month -12 (the
     exact same trailing-12-month window as Last 1 Year) — where Last 1
     Year shows the MAX single month in that window, YY TOTAL shows the
     true total across all 12 of them. Always relative to today; unaffected
     by the FY filter (same convention as Last 1 Year / 4 Month / 5-8 /
     9-12). */
  const summaryCols = [
    { key: "allTimeTotal", label: "GRAND TOTAL" },
    { key: "total", label: "FY TOTAL" },
    { key: "yyTotal", label: "YY TOTAL" },
    { key: "last4", label: "Last 4 Month" },
    { key: "m5to8", label: "5-8 Month" },
    { key: "m9to12", label: "9-12 Month" },
    { key: "lastYear", label: "Last 1 Year" },
  ];

  /* export the currently filtered set (every page, not just the page on
     screen) with these columns:
       Rank, Customer Name, Salesman Name, Followup Remark, Current Followup Date,
       Next Followup Date, Followup By, Latest Sale Date, Latest Order Value,
       Customer Address
     Rows keep exactly the order and Rank shown in the table (the "Rank On"
     setting decides it) and only the filtered customers are exported.
     Followup Remark holds every remark of the customer, newest on top.
     Followup details are fetched from
     sales_inqury_master once, at click time. Latest Sale Date / Latest Order
     Value come from ALL sales rows (not narrowed by the FY filter).
     Downloads as .xlsx or .pdf depending on the "type" dropdown next to the
     Export button. */
  const handleExport = async () => {
    if (!filtered.length) return;

    try {
      // followup details, fetched once at click time
      const details = await fetchFollowupDetails();

      // latest sale per customer, from ALL rows (not narrowed by the FY filter)
      const latestSale = new Map(); // nameKey -> { time, date, value }
      for (const r of rows) {
        const d = saleDateOf(r);
        if (!d) continue;
        const key = nameKey(r.particulars);
        const t = d.getTime();
        const cur = latestSale.get(key);
        if (!cur || t > cur.time) {
          latestSale.set(key, { time: t, date: d, value: Number(r.debit) || 0 });
        } else if (t === cur.time) {
          cur.value += Number(r.debit) || 0; // several rows on the same latest date add up
        }
      }

      const salesmanNameOf = (c) => [...c.salesmen].sort().join(", ") || "—";

      // the export is built from `filtered`, the same list the table shows (all pages)
      console.info(`[Export] exporting ${filtered.length} filtered customers`);

      // same rows, same order and same Rank as the table (no re-sorting)
      const data = filtered.map((c) => {
        const key = nameKey(c.name);
        const d = details.get(key) || {};
        const sale = latestSale.get(key);
        return {
          Rank: c.rank,
          "Customer Name": c.name,
          "Salesman Name": salesmanNameOf(c),
          "Followup Remark": d.followupRemark || "—",
          "Current Followup Date": fmtDate(d.currentFollowupDate),
          "Next Followup Date": fmtDate(d.nextFollowupDate),
          "Followup By": d.followupBy || "—",
          "Latest Sale Date": sale ? fmtDate(sale.date) : "—",
          "Latest Order Value": sale ? sale.value : "—",
          "Customer Address": d.address || "—",
        };
      });

      const stamp = new Date().toISOString().slice(0, 10);

      if (exportType === "pdf") {
        const headers = Object.keys(data[0]);
        const body = data.map((row) =>
          headers.map((h) => (typeof row[h] === "number" ? inr0(row[h]) : row[h] || "—"))
        );
        const doc = new jsPDF({ orientation: "landscape" });
        doc.setFontSize(12);
        doc.text("Customer Wise Summary", 14, 10);
        autoTable(doc, {
          head: [headers],
          body,
          startY: 14,
          styles: { fontSize: 6, cellPadding: 1.5, overflow: "linebreak" },
          headStyles: { fillColor: [251, 191, 36], textColor: [120, 53, 15] }, // amber
          columnStyles: { 0: { cellWidth: 10 }, 3: { cellWidth: 60 }, 9: { cellWidth: 45 } }, // rank, remark, address
        });
        doc.save(`Customer_Wise_Summary_${stamp}.pdf`);
      } else {
        const ws = XLSX.utils.json_to_sheet(data);
        ws["!cols"] = [
          { wch: 7 }, { wch: 32 }, { wch: 18 }, { wch: 70 }, { wch: 18 }, { wch: 18 },
          { wch: 16 }, { wch: 16 }, { wch: 18 }, { wch: 40 },
        ];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Customer Wise");
        XLSX.writeFile(wb, `Customer_Wise_Summary_${stamp}.xlsx`);
      }
    } catch (err) {
      console.error("Export failed:", err);
      alert("Export failed: " + (err?.message || "unknown error"));
    }
  };

  const anyFilterActive =
    colorFilter.length > 0 ||
    custSelected.length > 0 ||
    monthSelected.length > 0 ||
    salesmanFilter.length > 0 ||
    fyFilter.length > 0 ||
    specialActive ||
    !scopeIsDefault ||
    rankOn !== DEFAULT_RANK_ON ||
    redFilter ||
    !redScopeIsDefault ||
    todayOnly ||
    mineOnly ||
    missedOnly;

  const clearAllFilters = () => {
    setColorFilter([]);
    setColorScope(DEFAULT_SCOPE);
    setSalesmanFilter([]);
    setFyFilter([]);
    setCustSelected([]);
    setMonthSelected([]);
    setSpecialOp("more");
    setSpecialCols([]);
    setSpecialValue("");
    setSpecialFrom("");
    setSpecialTo("");
    setRankOn(DEFAULT_RANK_ON);
    setRedFilter(false);
    setRedScope(DEFAULT_SCOPE);
    setTodayOnly(false);
    setMineOnly(false);
    setMissedOnly(false);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: "easeOut" }}
      className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
    >
      {/* header */}
      <div className="flex flex-col gap-2 border-b border-slate-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <span className="h-5 w-1 rounded-full bg-orange-500" />
          <h2 className="font-semibold text-slate-800">Customer Wise Summary</h2>
          <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-600">
            {filtered.length}
          </span>
          <span className="hidden text-xs text-slate-400 sm:inline">SUM of Debit · Date - Year-Month</span>
        </div>

        <div className="flex items-center gap-2">
          <span className="whitespace-nowrap text-xs text-slate-500">
            Total: <span className="font-semibold text-slate-700">₹ {inr0(grandTotal)}</span>
          </span>
          <button
            onClick={handleExport}
            disabled={!filtered.length}
            title={`Download the filtered table as ${exportType === "pdf" ? "a PDF" : "an Excel"} file`}
            className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
            </svg>
            Export
          </button>

          {/* export file-type picker — defaults to Excel */}
          <select
            value={exportType}
            onChange={(e) => setExportType(e.target.value)}
            title="Export file format"
            className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 outline-none transition-colors focus:border-orange-400"
          >
            <option value="excel">Excel</option>
            <option value="pdf">PDF</option>
          </select>

          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search customer…"
            className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 placeholder-slate-400 outline-none transition-colors focus:border-orange-400 sm:w-52"
          />
        </div>
      </div>

      {/* color legend for the latest-3-months formatting */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-100 px-4 py-2 text-[11px] text-slate-500">
        <span className="font-medium text-slate-400">Month value vs Last 1 Year column:</span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-emerald-200" /> &gt; 80%
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-yellow-100 ring-1 ring-yellow-200" /> 50–80%
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-blue-400" /> &lt; 50%
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-rose-200" /> no sale
        </span>

        {/* MD followup quick filters — click to filter the table, click again to clear */}
        <span className="mx-1 hidden h-4 w-px bg-slate-200 sm:inline-block" />
        {[
          {
            key: "today",
            label: "Today's Followup",
            title: "Clients whose MD next followup date is today",
            count: followupCounts.today,
            active: todayOnly,
            toggle: () => setTodayOnly((v) => !v),
          },
          {
            key: "mine",
            label: "Client Followed By Me",
            title: "Clients that have an MD Followed By name",
            count: followupCounts.mine,
            active: mineOnly,
            toggle: () => setMineOnly((v) => !v),
          },
          {
            key: "missed",
            label: "Missed Followup",
            title: "Clients whose MD next followup date is before today",
            count: followupCounts.missed,
            active: missedOnly,
            toggle: () => setMissedOnly((v) => !v),
          },
        ].map((f) => (
          <button
            key={f.key}
            onClick={f.toggle}
            title={f.title}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-all ${
              f.active
                ? "border-slate-700 bg-slate-800 text-white shadow"
                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
            }`}
          >
            {f.label}
            <span
              className={`rounded-full px-1.5 text-[10px] font-bold ${
                f.active ? "bg-white text-slate-800" : "bg-orange-500 text-white"
              }`}
            >
              {f.count}
            </span>
          </button>
        ))}
        {mdError && (
          <span className="max-w-xs truncate text-[11px] text-rose-500" title={mdError}>
            Followup counts unavailable: {mdError}
          </span>
        )}
      </div>

      {/* filter row: color-wise + its month scope + the dedicated Red (no
          sale) filter + FY/month */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5">
        <span className="text-xs font-medium text-slate-500">Color Wise:</span>
        {COLOR_FILTERS.map((cf) => {
          const active = colorFilter.includes(cf.key);
          return (
            <button
              key={cf.key}
              onClick={() => toggleColor(cf.key)}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-all ${
                active
                  ? "border-slate-700 bg-slate-800 text-white shadow"
                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${cf.dot}`} />
              {cf.label}
            </button>
          );
        })}

        {/* month scope for the color filter — which column(s) the colors are
            checked against (default: current month); with several selected,
            ALL of them must have the chosen color */}
        <MultiSelectDropdown
          label="Apply On"
          options={SCOPE_OPTIONS}
          selected={colorScope}
          onToggle={toggleScope}
          onClear={() => setColorScope(DEFAULT_SCOPE)}
          formatOption={(k) => SCOPE_LABELS[k]}
          emptyText="Current month"
        />

        {/* dedicated Red ("no sale") filter — own toggle + own "Apply On"
            scope, independent of the Green/Yellow/Blue color filter above */}
        <button
          onClick={() => setRedFilter((v) => !v)}
          title="Customer has NO sale in the selected month column(s)"
          className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-all ${
            redFilter
              ? "border-rose-400 bg-rose-500 text-white shadow"
              : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
          }`}
        >
          <span className={`h-2 w-2 rounded-full ${redFilter ? "bg-white" : "bg-rose-400"}`} />
          Red (No Sale)
        </button>

        <MultiSelectDropdown
          label="Apply On"
          options={SCOPE_OPTIONS}
          selected={redScope}
          onToggle={toggleRedScope}
          onClear={() => setRedScope(DEFAULT_SCOPE)}
          formatOption={(k) => SCOPE_LABELS[k]}
          emptyText="Current month"
        />

        {/* FY multi-select dropdown */}
        <MultiSelectDropdown
          label="FY"
          options={fyOptions}
          selected={fyFilter}
          onToggle={toggleFy}
          onClear={() => setFyFilter([])}
        />

        {/* month multi-select dropdown (chooses which month columns are shown) */}
        <MultiSelectDropdown
          label="Month"
          options={monthCols}
          selected={monthSelected}
          onToggle={toggleMonth}
          onClear={() => setMonthSelected([])}
          formatOption={monthLabel}
        />

        {anyFilterActive && (
          <button
            onClick={clearAllFilters}
            className="rounded-full border border-orange-200 bg-orange-50 px-3 py-1 text-xs font-medium text-orange-600 transition-colors hover:bg-orange-100"
          >
            Clear filters ✕
          </button>
        )}
      </div>

      {/* Special Filter row — numeric filter (in lakhs) on the 4 trailing-month
          summary columns; combines together with Color Wise, doesn't replace it */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2.5">
        <span className="text-xs font-medium text-slate-500">Special Filter:</span>

        {/* salesman multi-select dropdown */}
        <MultiSelectDropdown
          label="Salesman"
          options={salesmanOptions}
          selected={salesmanFilter}
          onToggle={toggleSalesman}
          onClear={() => setSalesmanFilter([])}
          searchable
        />

        {/* customer multi-select dropdown */}
        <MultiSelectDropdown
          label="Customers"
          options={custOptions}
          selected={custSelected}
          onToggle={toggleCustomer}
          onClear={() => setCustSelected([])}
          searchable
        />

        <select
          value={specialOp}
          onChange={(e) => setSpecialOp(e.target.value)}
          className="cursor-pointer rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 outline-none focus:border-orange-400"
        >
          <option value="">Operation…</option>
          {OPERATION_OPTIONS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>

        {specialOp === "between" ? (
          <span className="flex items-center gap-1.5">
            <input
              type="number"
              value={specialFrom}
              onChange={(e) => setSpecialFrom(e.target.value)}
              placeholder="From"
              className="w-20 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-700 placeholder-slate-400 outline-none focus:border-orange-400"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="number"
              value={specialTo}
              onChange={(e) => setSpecialTo(e.target.value)}
              placeholder="To"
              className="w-20 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-700 placeholder-slate-400 outline-none focus:border-orange-400"
            />
            <span className="text-[11px] text-slate-400">Lakh</span>
          </span>
        ) : (
          <span className="flex items-center gap-1.5">
            <input
              type="number"
              value={specialValue}
              onChange={(e) => setSpecialValue(e.target.value)}
              placeholder="Value"
              disabled={!specialOp}
              className="w-24 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-700 placeholder-slate-400 outline-none focus:border-orange-400 disabled:cursor-not-allowed disabled:bg-slate-100"
            />
            <span className="text-[11px] text-slate-400">Lakh</span>
          </span>
        )}

        {/* which of the 4 summary columns this operation checks — multiple
            selectable; ALL selected columns must satisfy the condition */}
        <MultiSelectDropdown
          label="Apply On"
          options={SPECIAL_COL_OPTIONS}
          selected={specialCols}
          onToggle={toggleSpecialCol}
          onClear={() => setSpecialCols([])}
          formatOption={(k) => SPECIAL_COL_LABELS[k]}
          emptyText="Choose columns"
        />

        {/* Rank On — chooses which figure the Rank column / row order is
            based on (FY TOTAL / YY TOTAL / GRAND TOTAL / LAST 1 YEAR) */}
        <span className="flex items-center gap-1.5">
          <span className="text-[11px] text-slate-400">Rank On</span>
          <select
            value={rankOn}
            onChange={(e) => setRankOn(e.target.value)}
            title="Rank customers by this figure"
            className="cursor-pointer rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 outline-none focus:border-orange-400"
          >
            {RANK_ON_OPTIONS.map((key) => (
              <option key={key} value={key}>
                {RANK_ON_LABELS[key]}
              </option>
            ))}
          </select>
        </span>

        {(specialCols.length > 0 || specialValue || specialFrom || specialTo || rankOn !== DEFAULT_RANK_ON) && (
          <button
            onClick={() => {
              setSpecialOp("more");
              setSpecialCols([]);
              setSpecialValue("");
              setSpecialFrom("");
              setSpecialTo("");
              setRankOn(DEFAULT_RANK_ON);
            }}
            className="text-[11px] font-medium text-orange-600 hover:text-orange-700"
          >
            Clear
          </button>
        )}
      </div>

      {/* pivot table — customer column frozen, months scroll horizontally */}
      <div className="overflow-x-auto [scrollbar-width:thin]">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50">
              {/* frozen customer column */}
              <th className="sticky left-0 z-20 w-[200px] min-w-[200px] max-w-[200px] border-r border-slate-200 bg-slate-50 px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600 shadow-[2px_0_4px_rgba(15,23,42,0.06)]">
                <span className="mr-2 font-mono text-slate-400">Rank</span>Customer Name
              </th>

              {/* month columns — newest first */}
              {visibleMonths.map((my) => (
                <th
                  key={my}
                  className="whitespace-nowrap border-r border-slate-100 px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wider text-blue-700"
                >
                  {monthLabel(my)}
                </th>
              ))}

              {/* summary columns */}
              {summaryCols.map((s) => (
                <th
                  key={s.key}
                  className="whitespace-nowrap border-r border-amber-100 bg-amber-50 px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wider text-amber-700"
                >
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {loading ? (
              <tr>
                <td colSpan={1 + visibleMonths.length + summaryCols.length} className="px-5 py-12 text-center text-slate-400">
                  Loading customers…
                </td>
              </tr>
            ) : paginated.length === 0 ? (
              <tr>
                <td colSpan={1 + visibleMonths.length + summaryCols.length} className="px-5 py-12 text-center text-slate-400">
                  No customers found{query ? ` for "${query}"` : ""}.
                </td>
              </tr>
            ) : (
              paginated.map((c) => {
                return (
                  <tr
                    key={c.name}
                    className="group border-b border-slate-100 transition-colors hover:bg-orange-50/50"
                  >
                    {/* frozen customer cell — rank is fixed to the customer
                        (by whichever figure "Rank On" selects), not to its
                        position on the page */}
                    <td
                      className="sticky left-0 z-10 w-[200px] min-w-[200px] max-w-[200px] border-r border-slate-200 bg-white px-3 py-2 shadow-[2px_0_4px_rgba(15,23,42,0.06)] group-hover:bg-orange-50"
                      title={c.name}
                    >
                      <div className="flex items-center gap-1.5 overflow-hidden">
                        <span className="w-7 shrink-0 text-center font-mono text-[10px] text-slate-400">
                          {c.rank}
                        </span>

                        {/* "i" button — opens the Additional Information card */}
                        <button
                          onClick={() => setInfoCustomer(c.name)}
                          title="Additional Information"
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-blue-300 bg-blue-50 text-[10px] font-bold italic leading-none text-blue-600 transition-colors hover:bg-blue-500 hover:text-white"
                        >
                          i
                        </button>

                        <span className="truncate font-medium text-slate-700">{c.name}</span>
                      </div>
                    </td>

                    {/* month cells — the sheet's conditional formatting applies to the
                        FIRST THREE (most recent) month columns only:
                          value/baseline > 0.8  -> green
                          value/baseline < 0.5  -> blue
                          value/baseline < 0.8  -> yellow
                          no sale (empty)       -> red        */}
                    {visibleMonths.map((my) => {
                      const v = c.months[my];
                      let cls = "text-slate-600";
                      if (recentMonths.has(my)) {
                        cls = COLOR_CLS[cellColor(v, c.baseline)];
                      } else if (v == null) {
                        cls = "text-slate-300";
                      }
                      return (
                        <td
                          key={my}
                          className={`whitespace-nowrap border-r border-slate-100 px-3 py-2 text-right font-mono ${cls}`}
                        >
                          {v == null ? "—" : inr0(v)}
                        </td>
                      );
                    })}

                    {/* summary cells */}
                    {summaryCols.map((s) => (
                      <td
                        key={s.key}
                        className="whitespace-nowrap border-r border-amber-100 bg-amber-50/60 px-3 py-2 text-right font-mono font-semibold text-slate-700"
                      >
                        {c[s.key] ? inr0(c[s.key]) : "—"}
                      </td>
                    ))}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* pagination footer */}
      {!loading && filtered.length > 0 && (
        <div className="flex flex-col gap-3 border-t border-slate-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500">
              Showing {(currentPage - 1) * pageSize + 1}–
              {Math.min(currentPage * pageSize, filtered.length)} of {filtered.length} customers
            </span>
            <label className="flex items-center gap-1.5 text-xs text-slate-500">
              Rows:
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="cursor-pointer rounded-md border border-slate-200 bg-white px-1.5 py-1 text-xs font-medium text-slate-700 outline-none focus:border-orange-400"
              >
                {[25, 50, 100].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-orange-400 hover:text-orange-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Prev
            </button>
            <span className="px-2 text-xs text-slate-500">
              {currentPage} / {totalPages}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-orange-400 hover:text-orange-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Additional Information card */}
      {infoCustomer && (
        <CustomerInfoCard
          customerName={infoCustomer}
          onClose={() => setInfoCustomer(null)}
          onChanged={() => {
            setMdReload((k) => k + 1); // followup counts re-fetch
            onRefresh?.(); // page data refresh (filters stay)
          }}
        />
      )}
    </motion.div>
  );
}