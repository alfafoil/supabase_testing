import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import BlockList from "../components/BlockList";

/* ---------------- settings options ---------------- */

const OPTIONS = [
  {
    key: "blocklist",
    title: "Block List",
    desc: "Choose the customers to block from the sales report, and switch them back to active.",
    accent: "from-rose-500 to-orange-500",
    shadow: "shadow-rose-500/30",
    icon: (
      <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
      </svg>
    ),
  },
];

/* ---------------- general settings page ---------------- */

export default function GeneralSetting() {
  const [section, setSection] = useState(null); // null = options list | "blocklist"

  const active = OPTIONS.find((o) => o.key === section);

  return (
    <div>
      {/* header */}
      <div className="flex items-center gap-2">
        <span className="h-5 w-1 rounded-full bg-orange-500" />
        <h2 className="font-semibold text-slate-800">General Settings</h2>
        {active && (
          <>
            <span className="text-slate-300">/</span>
            <span className="text-sm font-medium text-slate-600">{active.title}</span>
          </>
        )}
      </div>

      <AnimatePresence mode="wait">
        {section === "blocklist" ? (
          <motion.div
            key="blocklist"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            className="mt-4"
          >
            <button
              onClick={() => setSection(null)}
              className="mb-3 flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-sm transition-colors hover:border-orange-400 hover:text-orange-600"
            >
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7 7-7m-7 7h18" />
              </svg>
              Back to settings
            </button>
            <BlockList />
          </motion.div>
        ) : (
          <motion.div
            key="options"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
          >
            {OPTIONS.map((opt) => (
              <button
                key={opt.key}
                onClick={() => setSection(opt.key)}
                className="group rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm transition-all hover:-translate-y-1 hover:border-slate-300 hover:shadow-lg"
              >
                <div
                  className={`mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-lg ${opt.accent} ${opt.shadow}`}
                >
                  {opt.icon}
                </div>
                <h3 className="font-semibold text-slate-800">{opt.title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-500">{opt.desc}</p>
                <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-orange-600 transition-transform group-hover:translate-x-1">
                  Open
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7-7 7M21 12H3" />
                  </svg>
                </span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}