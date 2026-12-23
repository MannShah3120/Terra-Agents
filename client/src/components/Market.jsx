import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { CATEGORIES, categoryMeta, inr, photoUrl, timeAgo } from "../lib.js";
import Icon from "./Icon.jsx";

/**
 * The buying side: what other sellers have listed, grouped by type, with search. Your own listings are never shown here.
 * A card opens the product (#/browse/<id>), where you can chat with the seller.
 */
export default function Market() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");
  const [only, setOnly] = useState("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    let stop = false;
    const load = () => api.market().then((l) => !stop && setItems(l)).catch((e) => !stop && setError(e.message));
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 30000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  const matching = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (items ?? []).filter((x) => words.every((w) => `${x.title} ${x.category_label} ${x.city ?? ""} ${x.seller}`.toLowerCase().includes(w)));
  }, [items, q]);

  const groups = useMemo(() => {
    const by = new Map();
    for (const x of matching) {
      const key = categoryMeta(x.category).id;
      by.set(key, [...(by.get(key) ?? []), x]);
    }
    return CATEGORIES.filter(([id]) => by.has(id)).map(([id, label, icon]) => ({ id, label, icon, items: by.get(id) }));
  }, [matching]);

  const shown = only === "all" ? groups : groups.filter((g) => g.id === only);
  const total = items?.length ?? 0;

  return (
    <div className="page wide">
      <header className="page-head">
        <div>
          <h1>Browse</h1>
          <p className="muted">{items ? (total ? `${total} ${total === 1 ? "item" : "items"} from other sellers. Open one to see it properly and chat with the seller.` : "Items other people list will show up here.") : "\u00a0"}</p>
        </div>
        {total > 0 && (
          <label className="market-search">
            <Icon name="search" size={16} />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search sofa, Creta, laptop…" aria-label="Search items" />
          </label>
        )}
      </header>
      {error && <div className="alert bad" role="alert">{error}</div>}

      {total > 0 && (
        <div className="cat-tabs" role="group" aria-label="Show a type of item">
          <button type="button" className={`cat-tab${only === "all" ? " on" : ""}`} aria-pressed={only === "all"} onClick={() => setOnly("all")}>All <span>{matching.length}</span></button>
          {CATEGORIES.map(([id, label, icon]) => {
            const n = matching.filter((x) => categoryMeta(x.category).id === id).length;
            if (!n && !items.some((x) => categoryMeta(x.category).id === id)) return null;
            return (
              <button key={id} type="button" className={`cat-tab${only === id ? " on" : ""}`} aria-pressed={only === id} onClick={() => setOnly(id)}>
                <Icon name={icon} size={15} /> {label} <span>{n}</span>
              </button>
            );
          })}
        </div>
      )}

      {items === null && !error && (
        <div className="listing-grid" aria-hidden="true">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <div key={i} className="listing-card ghost"><div className="cover" /><div className="body"><span className="skeleton-line" /><span className="skeleton-line short" /></div></div>)}</div>
      )}

      {items?.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><Icon name="search" size={22} /></span>
          <h2>Nothing to buy yet</h2>
          <p className="muted">When other people list items, they'll appear here, grouped by type. Meanwhile you can list something of your own.</p>
          <a className="btn primary" href="#/listings/new"><Icon name="plus" size={16} /> Sell something</a>
        </div>
      )}

      {items?.length > 0 && shown.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><Icon name="search" size={22} /></span>
          <h2>No match</h2>
          <p className="muted">Nothing {q ? <>matches “{q}”</> : "of that type"} right now.</p>
          <button type="button" className="btn" onClick={() => { setQ(""); setOnly("all"); }}>Clear search</button>
        </div>
      )}

      <div className="cat-sections">
        {shown.map((g) => (
          <section key={g.id} className="cat-section" style={{ "--n": Math.min(g.items.length, 5) }} aria-labelledby={`mcat-${g.id}`}>
            <h2 id={`mcat-${g.id}`} className="cat-title">
              <span className="cat-icon"><Icon name={g.icon} size={18} /></span>
              {g.label}
              <span className="cat-count">{g.items.length}</span>
            </h2>
            <ul className="listing-grid">
              {g.items.map((x) => <li key={x.id}><MarketCard item={x} /></li>)}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

export function MarketCard({ item: x }) {
  return (
    <a className="listing-card" href={`#/browse/${x.id}`}>
      <div className="cover">
        {x.cover ? <img src={photoUrl(x.id, x.cover)} alt="" loading="lazy" /> : <span className="cover-empty"><Icon name="image" size={26} /></span>}
        {x.condition && <span className="cover-badge cond">{x.condition}</span>}
      </div>
      <div className="body">
        <h3>{x.title}</h3>
        <div className="foot">
          <span className="price">{inr(x.price)}</span>
          <span className="muted">{x.city || timeAgo(x.listed_at)}</span>
        </div>
        <div className="seller-line"><span className="seller-dot" aria-hidden="true">{x.seller[0]}</span> {x.seller}</div>
      </div>
    </a>
  );
}
