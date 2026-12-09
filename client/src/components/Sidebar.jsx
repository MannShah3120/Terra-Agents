import { api } from "../api.js";

export default function Sidebar({ listings, selectedId, onSelect, onNew }) {
  const groups = {};
  for (const l of listings) (groups[l.category_label || "Processing"] ||= []).push(l);

  return (
    <aside className="sidebar">
      <button className="btn primary full" onClick={onNew}>+ New listing</button>
      {Object.keys(groups).length === 0 && <p className="muted small">No listings yet.</p>}
      {Object.entries(groups).map(([cat, items]) => (
        <section key={cat}>
          <h3>{cat} <span className="count">{items.length}</span></h3>
          {items.map((l) => (
            <button key={l.id} className={`row ${l.id === selectedId ? "active" : ""}`} onClick={() => onSelect(l.id)}>
              {l.thumbnail ? <img src={api.imageUrl(l.id, l.thumbnail)} alt="" /> : <div className="thumb-ph" />}
              <span className="row-text">
                <span className="row-title">{l.title || "Untitled"}</span>
                <span className="muted small">{l.status}</span>
              </span>
            </button>
          ))}
        </section>
      ))}
    </aside>
  );
}
