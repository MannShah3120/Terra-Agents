import { useMemo, useState } from "react";
import { TONE_WORD, initials, timeAgo } from "../lib.js";
import Icon from "./Icon.jsx";

/** Status and chance of buying, colour-coded: green likely, yellow maybe, red unlikely. Words and a number, so colour is never alone. */
export function StatusChip({ assessment, compact = false }) {
  const a = assessment;
  return (
    <span className={`status tone-${a.tone}${compact ? " compact" : ""}`} title={`${TONE_WORD[a.tone]} to buy: ${a.likelihood}%${a.source === "ai" ? " (AI reading)" : " (from chat signals)"}`}>
      <span className="status-dot" aria-hidden="true" />
      <span className="status-label">{a.label}</span>
      <span className="status-pct">{a.likelihood}%</span>
      <span className="sr-only"> {TONE_WORD[a.tone]} to buy</span>
    </span>
  );
}

export function Avatar({ buyer, size = 40 }) {
  const named = !!buyer.lead.name;
  return (
    <div className={`avatar${named ? "" : " anon"}`} style={{ width: size, height: size, fontSize: size * 0.35 }} aria-hidden="true">
      {named ? initials(buyer.lead.name) : <Icon name="message" size={size * 0.43} />}
    </div>
  );
}

/**
 * One conversation. The whole row opens the chat; the small AI button opens it with the AI reading on screen.
 * (The name link stretches over the row, the AI link sits above it, so there are no buttons inside buttons.)
 */
export function ChatRow({ buyer, selected = false, showProduct = true }) {
  const name = buyer.lead.name || "Anonymous buyer";
  return (
    <li className={`crow${selected ? " selected" : ""}`}>
      <Avatar buyer={buyer} />
      <div className="crow-body">
        <div className="crow-top">
          <a className="crow-name" href={`#/buyers/${buyer.id}`} aria-current={selected ? "true" : undefined}>{name}</a>
          <time className="crow-time" dateTime={buyer.last_customer_at ?? buyer.updated_at}>{timeAgo(buyer.last_customer_at ?? buyer.updated_at)}</time>
        </div>
        {showProduct && buyer.product && (
          <div className="crow-product">
            {buyer.product.cover && <img src={`/api/listings/${buyer.product.listing_id}/images/${buyer.product.cover}`} alt="" loading="lazy" />}
            <span>{buyer.product.title}</span>
          </div>
        )}
        <p className="crow-snippet">{buyer.last_customer_message}</p>
        <div className="crow-bottom">
          <StatusChip assessment={buyer.assessment} compact />
          <a className="ai-btn" href={`#/buyers/${buyer.id}/ai`} aria-label={`AI summary of the chat with ${name}`}>
            <Icon name="sparkles" size={13} />
            <span aria-hidden="true">AI</span>
          </a>
        </div>
      </div>
    </li>
  );
}

function SortSelect({ value, onChange }) {
  return (
    <label className="sort">
      <span className="sr-only">Sort conversations</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="recent">Latest</option>
        <option value="likely">Most likely</option>
      </select>
    </label>
  );
}

const FILTERS = [
  ["all", "All"],
  ["green", "Likely"],
  ["yellow", "Maybe"],
  ["red", "Unlikely"],
];

/** A searchable, filterable list of conversations. Used by the inbox and by a listing's "Interested buyers" tab. */
export function ChatList({ buyers, selectedId = null, showProduct = true, empty, searchable = true }) {
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("recent");
  const [q, setQ] = useState("");

  const counts = useMemo(() => {
    const c = { all: buyers.length, green: 0, yellow: 0, red: 0 };
    for (const b of buyers) c[b.assessment.tone]++;
    return c;
  }, [buyers]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let list = filter === "all" ? buyers : buyers.filter((b) => b.assessment.tone === filter);
    if (needle) list = list.filter((b) => [b.lead.name, b.lead.phone, b.product?.title, b.last_customer_message].some((t) => t && t.toLowerCase().includes(needle)));
    return sort === "likely" ? [...list].sort((a, b) => b.assessment.likelihood - a.assessment.likelihood) : list;
  }, [buyers, filter, sort, q]);

  if (!buyers.length) return empty;
  return (
    <div className="clist">
      <div className="clist-tools">
        {searchable ? (
          <div className="tools-row">
            <label className="search">
              <Icon name="search" size={16} />
              <span className="sr-only">Search conversations</span>
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone, item or message" />
            </label>
            <SortSelect value={sort} onChange={setSort} />
          </div>
        ) : null}
        <div className="filters" role="group" aria-label="Filter by chance of buying">
          {FILTERS.map(([k, label]) => (
            <button key={k} type="button" className={`filter${filter === k ? " on" : ""}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {k !== "all" && <span className={`status-dot tone-${k}`} aria-hidden="true" />}
              {label} <span className="filter-n">{counts[k]}</span>
            </button>
          ))}
          {!searchable && <SortSelect value={sort} onChange={setSort} />}
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="muted clist-none">No conversations match.</p>
      ) : (
        <ul className="crows" aria-label="Conversations">
          {shown.map((b) => <ChatRow key={b.id} buyer={b} selected={b.id === selectedId} showProduct={showProduct} />)}
        </ul>
      )}
    </div>
  );
}
