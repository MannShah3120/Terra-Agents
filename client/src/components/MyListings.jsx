import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { CATEGORIES, categoryMeta, inr } from "../lib.js";
import Icon from "./Icon.jsx";

/** Every product the seller has uploaded, grouped by what it is (cars, furniture, ...), each as a card led by its best photo. */
export default function MyListings() {
  const [listings, setListings] = useState(null);
  const [error, setError] = useState("");
  const [only, setOnly] = useState("all");

  useEffect(() => {
    let stop = false;
    const load = () => api.listings().then((l) => !stop && setListings(l)).catch((e) => !stop && setError(e.message));
    load();
    // keep cards that are still being processed up to date
    const t = setInterval(() => document.visibilityState === "visible" && load(), 8000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  const groups = useMemo(() => {
    const by = new Map();
    for (const l of listings ?? []) {
      const key = categoryMeta(l.category).id;
      by.set(key, [...(by.get(key) ?? []), l]);
    }
    return CATEGORIES.filter(([id]) => by.has(id)).map(([id, label, icon]) => ({ id, label, icon, items: by.get(id) }));
  }, [listings]);

  const buyers = (listings ?? []).reduce((n, l) => n + l.buyer_count, 0);
  const shown = only === "all" ? groups : groups.filter((g) => g.id === only);

  return (
    <div className="page wide">
      <header className="page-head">
        <div>
          <h1>My listings</h1>
          <p className="muted">{listings ? `${listings.length} ${listings.length === 1 ? "item" : "items"} for sale · ${buyers} ${buyers === 1 ? "buyer" : "buyers"} in touch` : "\u00a0"}</p>
        </div>
        <a className="btn primary" href="#/listings/new"><Icon name="plus" size={16} /> New listing</a>
      </header>
      {error && <div className="alert bad" role="alert">{error}</div>}

      {groups.length > 1 && (
        <div className="cat-tabs" role="group" aria-label="Show a type of item">
          <button type="button" className={`cat-tab${only === "all" ? " on" : ""}`} aria-pressed={only === "all"} onClick={() => setOnly("all")}>All <span>{listings.length}</span></button>
          {groups.map((g) => (
            <button key={g.id} type="button" className={`cat-tab${only === g.id ? " on" : ""}`} aria-pressed={only === g.id} onClick={() => setOnly(g.id)}>
              <Icon name={g.icon} size={15} /> {g.label} <span>{g.items.length}</span>
            </button>
          ))}
        </div>
      )}

      {listings === null && !error && (
        <div className="listing-grid" aria-hidden="true">{[0, 1, 2, 3].map((i) => <div key={i} className="listing-card ghost"><div className="cover" /><div className="body"><span className="skeleton-line" /><span className="skeleton-line short" /></div></div>)}</div>
      )}

      {listings?.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><Icon name="image" size={22} /></span>
          <h2>No listings yet</h2>
          <p className="muted">Upload photos of something you want to sell. We'll identify it, write the listing and suggest a price.</p>
          <a className="btn primary" href="#/listings/new"><Icon name="plus" size={16} /> Create your first listing</a>
        </div>
      )}

      <div className="cat-sections">
      {shown.map((g) => (
        <section key={g.id} className="cat-section" style={{ "--n": Math.min(g.items.length, 5) }} aria-labelledby={`cat-${g.id}`}>
          <h2 id={`cat-${g.id}`} className="cat-title">
            <span className="cat-icon"><Icon name={g.icon} size={18} /></span>
            {g.label}
            <span className="cat-count">{g.items.length}</span>
          </h2>
          <ul className="listing-grid">
            {g.items.map((l) => <li key={l.id} className="card-wrap"><ListingCard l={l} /><DeleteButton l={l} onDeleted={() => setListings((all) => all.filter((x) => x.id !== l.id))} onError={setError} /></li>)}
          </ul>
        </section>
      ))}
      </div>
    </div>
  );
}

/** A trash button on a card; asks first, since a deleted listing (and its photos) cannot be brought back. */
function DeleteButton({ l, onDeleted, onError }) {
  const [busy, setBusy] = useState(false);
  const name = l.title || "this listing";
  async function remove() {
    if (!window.confirm(`Delete "${name}"? Its photos are removed too, and buyers can no longer find it. This cannot be undone.`)) return;
    setBusy(true);
    onError("");
    try {
      await api.deleteListing(l.id);
      onDeleted();
    } catch (e) {
      onError(e.message);
      setBusy(false);
    }
  }
  return (
    <button type="button" className="card-delete" onClick={remove} disabled={busy || l.status === "processing"} aria-label={`Delete ${name}`} title={l.status === "processing" ? "Still being processed" : "Delete listing"}>
      <Icon name="trash" size={15} />
    </button>
  );
}

export function ListingCard({ l }) {
  const processing = l.status === "processing";
  const failed = l.status === "failed";
  return (
    <a className="listing-card" href={`#/listings/${l.id}`}>
      <div className="cover">
        {l.cover ? <img src={api.imageUrl(l.id, l.cover)} alt="" loading="lazy" /> : <span className="cover-empty"><Icon name="image" size={26} /></span>}
        {processing && <span className="cover-badge">Reading photos…</span>}
        {failed && <span className="cover-badge bad">Failed</span>}
        {l.buyer_count > 0 && <span className="cover-buyers"><Icon name="message" size={13} /> {l.buyer_count}</span>}
      </div>
      <div className="body">
        <h3>{l.title || (processing ? "Processing…" : "Untitled")}</h3>
        <div className="foot">
          <span className="price">{l.price ? inr(l.price) : <span className="muted">Price not set</span>}</span>
          <span className={`buyers-n${l.buyer_count ? " has" : ""}`}>{l.buyer_count} {l.buyer_count === 1 ? "buyer" : "buyers"}</span>
        </div>
      </div>
    </a>
  );
}
