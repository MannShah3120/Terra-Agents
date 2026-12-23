import { useEffect, useState } from "react";

/** A listing photo as buyers see it: the open uploads folder (the seller-only route is for the seller's own pages). */
export const photoUrl = (id, file) => `/api/uploads/${id}/${file}`;

export const inr = (n) => (n == null || n === "" ? "" : `₹${Math.round(Number(n)).toLocaleString("en-IN")}`);

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then the date. */
export function timeAgo(iso, now = Date.now()) {
  if (!iso) return "";
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d === 1) return "yesterday";
  if (d < 14) return `${d} days ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export const initials = (name) => (name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

/** Colour-coded in three bands; the words are there so colour is never the only signal. */
export const TONE_WORD = { green: "Likely", yellow: "Maybe", red: "Unlikely" };

// ---- a tiny hash router: #/listings/<id>. Hash URLs work behind any static host and can be bookmarked or shared. ----

const parse = () => {
  const path = window.location.hash.replace(/^#/, "") || "/";
  return path.split("/").filter(Boolean);
};

export function useRoute() {
  const [parts, setParts] = useState(parse);
  useEffect(() => {
    const on = () => setParts(parse());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return parts;
}

export const go = (path) => {
  window.location.hash = path;
};

/** The kinds of product a seller can list, in the order they are shown. */
export const CATEGORIES = [
  ["car", "Cars", "car"],
  ["two_wheeler", "Two-wheelers", "bike"],
  ["electronics", "Electronics", "laptop"],
  ["furniture", "Furniture", "armchair"],
  ["other", "Other", "package"],
];
export const categoryMeta = (id) => {
  const c = CATEGORIES.find(([k]) => k === id) ?? CATEGORIES[CATEGORIES.length - 1];
  return { id: c[0], label: c[1], icon: c[2] };
};

export const dayLabel = (iso) => {
  const d = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: days < 7 ? "long" : undefined, day: "numeric", month: "short" });
};
export const clock = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
