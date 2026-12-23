import { useEffect, useState } from "react";
import { api } from "../api.js";

const STAGES = [
  ["preparing_images", "Preparing photos"],
  ["identifying_product", "Identifying the product"],
  ["extracting_details", "Reading details from photos"],
  ["writing_listing", "Writing the listing"],
];

export default function ListingView({ id, onChanged, onChat }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("listing");
  const [round, setRound] = useState(0); // bump to start polling again (after details are confirmed)

  useEffect(() => {
    let stop = false;
    let timer;
    async function poll() {
      try {
        const l = await api.listing(id);
        if (stop) return;
        setData(l);
        onChanged?.();
        if (l.status === "processing") timer = setTimeout(poll, 1500);
      } catch (e) {
        if (!stop) setError(e.message);
      }
    }
    poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [id, round]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="alert bad">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  if (data.status === "processing") return <Progress data={data} />;
  if (data.status === "failed") {
    return (
      <div className="card">
        <h2>Something went wrong</h2>
        <div className="alert bad">{data.error}</div>
        <p className="muted small">Your photos are saved. Check the server log and API credentials, then upload again.</p>
      </div>
    );
  }

  const tabs = [["listing", "Listing"], ["details", "Extracted details"], ["photos", "Photos"], ["pricing", "Pricing"], ["market", "Market check"], ["json", "JSON"]];
  const needs = data.missing.required_fields.length + data.missing.low_confidence.length;
  const unconfirmed = !data.details_confirmed;
  const badge = unconfirmed ? data.seller_fields.length : needs;

  return (
    <div>
      <div className="head">
        <div>
          <span className="pill">{data.category.label}</span>
          <span className={`pill conf-${data.category.confidence}`}>category: {data.category.confidence}</span>
          <span className="pill">condition: {data.condition.grade}</span>
          <h2>{data.listing.title}</h2>
          <p className="muted">{data.category.product_summary}</p>
        </div>
      </div>

      {unconfirmed && (
        <div className="alert warn">
          <strong>Confirm the details before publishing</strong>
          <p>
            We read {data.seller_fields.map((f) => f.label.toLowerCase()).join(", ")} from your photos. These must be correct, so please check them and fill in anything we missed.{" "}
            <button className="link" onClick={() => setTab("details")}>Review details</button>
          </p>
        </div>
      )}

      {data.redraft_error && <div className="alert bad">{data.redraft_error}</div>}

      {data.warnings.length > 0 && (
        <div className="alert warn">
          <strong>Check before publishing</strong>
          <ul>{data.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </div>
      )}

      <OfferAlerts id={data.id} />
      <SalePrice data={data} onSaved={() => setRound((r) => r + 1)} onChat={onChat} onReview={() => setTab("details")} />

      <nav className="tabs">
        {tabs.map(([k, label]) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {label}{k === "details" && badge > 0 ? <span className="badge">{badge}</span> : null}
          </button>
        ))}
      </nav>

      {tab === "listing" && <ListingTab data={data} />}
      {tab === "details" && <DetailsTab data={data} onConfirmed={() => { setTab("listing"); setRound((r) => r + 1); }} />}
      {tab === "photos" && <PhotosTab data={data} />}
      {tab === "pricing" && <PricingTab pricing={data.pricing} />}
      {tab === "market" && <MarketTab market={data.market} />}
      {tab === "json" && <JsonTab data={data} />}

      <p className="muted small meta">
        {data.meta.mock ? "Mock data. " : ""}
        {(data.meta.duration_ms / 1000).toFixed(1)}s · {data.meta.model} ·{" "}
        {data.meta.usage.map((u) => `${u.step} ${(u.elapsed_ms / 1000).toFixed(1)}s${u.attempts > 1 ? " (retried)" : ""}`).join(" · ")}
      </p>
    </div>
  );
}

export function Progress({ data }) {
  const current = STAGES.findIndex(([k]) => k === data.stage);
  return (
    <div className="card">
      <h2>Working on it…</h2>
      <ol className="steps">
        {STAGES.map(([k, label], i) => (
          <li key={k} className={i < current ? "done" : i === current ? "active" : ""}>
            <span className="dot">{i < current ? "✓" : i + 1}</span> {label}
            {k === "identifying_product" && data.category && <span className="muted"> - {data.category.label}</span>}
          </li>
        ))}
      </ol>
      <p className="muted small">Usually 15–60 seconds. You can leave this page; the listing will appear in the sidebar.</p>
    </div>
  );
}

function ListingTab({ data }) {
  const l = data.listing;
  return (
    <div className="card">
      <h3>{l.title}</h3>
      {(data.sale?.asking_price || l.asking_price || l.city) && (
        <p className="muted">{[(data.sale?.asking_price || l.asking_price) && `Asking: ${data.sale?.asking_price ? inr(data.sale.asking_price) : l.asking_price}`, l.city].filter(Boolean).join(" · ")}</p>
      )}
      <p className="desc">{l.description}</p>
      <h4>Highlights</h4>
      <ul>{l.highlights.map((h, i) => <li key={i}>{h}</li>)}</ul>
      <h4>Search keywords</h4>
      <div>{l.keywords.map((k) => <span className="pill" key={k}>{k}</span>)}</div>
      <h4>Condition</h4>
      <p>{data.condition.summary}</p>
      {data.condition.issues.length > 0 && (
        <ul>
          {data.condition.issues.map((x, i) => (
            <li key={i}>
              <span className={`pill sev-${x.severity}`}>{x.severity}</span> {x.type} - {x.location} <span className="muted small">(photo {x.source_image})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Buyers who are holding at a price just under the seller's lowest. The chat declines such offers by itself, but this close the
 * seller may want to decide: lowering the lowest price below (and telling the buyer) closes the deal. Far lower offers are not shown.
 */
function OfferAlerts({ id }) {
  const [alerts, setAlerts] = useState([]);
  useEffect(() => {
    let stop = false;
    const load = () =>
      api.listingChats(id).then((chats) => {
        if (stop) return;
        setAlerts(chats.flatMap((c) => c.seller_alerts.filter((a) => a.listing_id === id).map((a) => ({ ...a, lead: c.lead, chat: c.id }))));
      }).catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => { stop = true; clearInterval(t); };
  }, [id]);
  if (!alerts.length) return null;
  return (
    <div className="alert warn">
      <strong>{alerts.length === 1 ? "A buyer is" : `${alerts.length} buyers are`} just under your lowest price.</strong>
      <ul>
        {alerts.map((a) => (
          <li key={a.chat}>
            Offered {inr(a.offer)} (asking {inr(a.listed)}){a.lead?.name ? ` - ${a.lead.name}` : ""}{a.lead?.phone ? `, ${a.lead.phone}` : ""}
          </li>
        ))}
      </ul>
      <span className="small">The chat has told them its best price. To accept, lower "Lowest price" below and contact the buyer.</span>
    </div>
  );
}

/**
 * The seller's price for buyers, set once the photos are read: the asking price (pre-filled from the market recommendation) and,
 * optionally, the lowest price they would accept - an amount or a percentage below the asking price. The chat never tells buyers
 * the lowest price; without one it goes at most a default percentage below the asking price.
 */
function SalePrice({ data, onSaved, onChat, onReview }) {
  const saved = data.sale;
  const start = saved?.asking_price ?? data.sale_defaults?.asking_price ?? "";
  const [asking, setAsking] = useState(start ? String(start) : "");
  const [mode, setMode] = useState(saved?.floor_input?.mode ?? "value");
  const [floor, setFloor] = useState(saved?.floor_input ? String(saved.floor_input.value) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const defaultPct = data.sale_defaults?.default_discount_pct ?? 10;
  const recommended = data.pricing?.tiers?.recommended_listing;
  const askNum = Number(String(asking).replace(/[, ]/g, ""));
  const floorNum = Number(String(floor).replace(/[,% ]/g, ""));
  // What the chat will treat as the lowest price, as the seller has typed it so far (a preview only; the server decides).
  const lowest = !(askNum > 0) ? null : floor.trim() === "" ? Math.round(askNum * (1 - defaultPct / 100)) : mode === "percent" ? Math.round(askNum * (1 - floorNum / 100)) : floorNum;
  const dirty = !saved || String(saved.asking_price) !== String(asking).replace(/[, ]/g, "") || (saved.floor_input ? `${saved.floor_input.mode}:${saved.floor_input.value}` : "") !== (floor.trim() ? `${mode}:${floorNum}` : "");

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setDone(false);
    try {
      await api.setSalePrice(data.id, { asking_price: asking, floor_mode: mode, floor });
      setDone(true);
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card upload sale-price" onSubmit={save}>
      <h3>
        Price for buyers {saved ? <span className="pill conf-high">saved</span> : <span className="pill warn">not confirmed yet</span>}
      </h3>
      <p className="muted small">
        The chat quotes the asking price and does not drop it at the first ask. It first talks up the value, then comes down in small steps, and never below your lowest price. Buyers are never told your lowest price or any percentage.
      </p>
      <div className="grid2 two">
        <label>
          Asking price (₹) <span className="req">*</span>
          <input value={asking} onChange={(e) => { setAsking(e.target.value); setDone(false); }} required inputMode="numeric" placeholder="e.g. 450000" />
          {recommended && (
            <span className="muted small">
              {!saved && Number(start) === recommended ? `Pre-filled from the market recommendation (${inr(recommended)}). Change it if you like.` : `Market recommendation: ${inr(recommended)}`}
            </span>
          )}
        </label>
        <label>
          Lowest price you would accept (optional)
          <span className="inline">
            <input value={floor} onChange={(e) => { setFloor(e.target.value); setDone(false); }} inputMode="decimal" placeholder={mode === "percent" ? "e.g. 8" : "e.g. 420000"} />
            <select value={mode} onChange={(e) => { setMode(e.target.value); setDone(false); }} aria-label="Lowest price as an amount or a percentage">
              <option value="value">₹ amount</option>
              <option value="percent">% below asking</option>
            </select>
          </span>
          <span className="muted small">
            {floor.trim() === "" ? `Leave empty and the chat goes at most ${defaultPct}% below your asking price.` : "Kept private. Use 0% (or the asking price) for a fixed price."}
          </span>
        </label>
      </div>
      {!data.details_confirmed && (
        <div className="alert warn">
          <strong>Buyers can't chat about this listing yet.</strong> The {data.seller_fields.map((f) => f.label.toLowerCase()).join(", ")} must be confirmed first. Your price is saved either way.{" "}
          <button type="button" className="link" onClick={onReview}>Review and confirm details</button>
        </div>
      )}
      {lowest > 0 && <p className="muted small">The chat will not agree to less than <strong>{inr(lowest)}</strong>.</p>}
      {error && <div className="alert bad">{error}</div>}
      <button className="btn primary" disabled={busy || !String(asking).trim() || (!dirty && !!saved)}>{busy ? "Saving…" : saved ? "Update price" : "Save price"}</button>
      {done && <span className="muted small"> Saved.</span>}
      {onChat && data.details_confirmed && <button type="button" className="btn" style={{ marginLeft: 8 }} onClick={() => onChat(data.id)}>Try the buyer chat for this listing</button>}
    </form>
  );
}

const fmt = (f) => (!f.found ? "-" : Array.isArray(f.value) ? (f.value.join(", ") || "-") : typeof f.value === "boolean" ? (f.value ? "Yes" : "No") : `${f.value}${f.unit ? " " + f.unit : ""}`);

function RequiredDetails({ data, onConfirmed }) {
  const fields = data.product.fields;
  // Pre-filled with what the photos showed; the seller can change any of it.
  const [vals, setVals] = useState(() => Object.fromEntries(data.seller_fields.map((f) => [f.key, fields[f.key]?.found ? String(fields[f.key].value) : ""])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key, v) => setVals((p) => ({ ...p, [key]: v }));
  const empty = data.seller_fields.filter((f) => !vals[f.key].trim());

  async function confirm(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.confirmDetails(data.id, vals);
      onConfirmed();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form className="card upload required-details" onSubmit={confirm}>
      <h3>Required details {!data.details_confirmed && <span className="pill warn">needs confirming</span>}</h3>
      <p className="muted small">
        Read from your photos where possible. Correct anything that is wrong and fill in anything we could not read. All of these are compulsory.
      </p>
      <div className="grid2">
        {data.seller_fields.map((f) => {
          const src = fields[f.key];
          const hint = src?.source === "seller" ? null : src?.found ? `Read from photo${src.confidence === "low" ? " (not sure)" : ""}` : "Not found in photos";
          return (
            <label key={f.key}>
              {f.label}{f.unit ? ` (${f.unit})` : ""} <span className="req">*</span>
              {f.type === "enum" ? (
                <select value={vals[f.key]} onChange={(e) => set(f.key, e.target.value)} required>
                  <option value="" disabled>Select…</option>
                  {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input
                  value={vals[f.key]}
                  onChange={(e) => set(f.key, e.target.value)}
                  required
                  inputMode={f.type === "number" ? "numeric" : undefined}
                  maxLength={f.key === "registration_number" ? 16 : undefined}
                  placeholder={PLACEHOLDERS[f.key]}
                />
              )}
              {hint && <span className={`muted small${src?.found ? "" : " not-found"}`}>{hint}</span>}
              {f.private && <span className="muted small"> · Kept private, not shown in the public listing</span>}
            </label>
          );
        })}
      </div>
      {error && <div className="alert bad">{error}</div>}
      <button className="btn primary" disabled={busy || empty.length > 0}>
        {busy ? "Saving…" : data.details_confirmed ? "Save changes & update listing" : "Confirm details & update listing"}
      </button>
      {empty.length > 0 && <span className="muted small"> Still needed: {empty.map((f) => f.label).join(", ")}</span>}
    </form>
  );
}

const PLACEHOLDERS = { odometer_km: "e.g. 45200", year: "e.g. 2019", registration_number: "e.g. MH12AB1234" };

function DetailsTab({ data, onConfirmed }) {
  const m = data.missing;
  const entries = Object.entries(data.product.fields);
  return (
    <div>
      {data.seller_fields.length > 0 && <RequiredDetails data={data} onConfirmed={onConfirmed} />}
      {(m.questions_for_seller.length > 0 || m.photos.some((p) => p.required)) && (
        <div className="card needs">
          <h3>Needs your input</h3>
          <p className="muted small">Completeness: {m.completeness.required_filled}/{m.completeness.required_total} required fields</p>
          {m.questions_for_seller.length > 0 && <ul>{m.questions_for_seller.map((q, i) => <li key={i}>{q}</li>)}</ul>}
          {m.photos.filter((p) => p.required).length > 0 && (
            <>
              <h4>Photos that would help</h4>
              <ul>{m.photos.filter((p) => p.required).map((p) => <li key={p.shot}>{p.label}</li>)}</ul>
            </>
          )}
        </div>
      )}
      <div className="card">
        <table className="fields">
          <thead><tr><th>Field</th><th>Value</th><th>Confidence</th><th>Photos</th><th>Evidence</th></tr></thead>
          <tbody>
            {entries.map(([key, f]) => (
              <tr key={key} className={f.found ? "" : "dim"}>
                <td>{f.label}{f.required && <span className="req" title="Required"> *</span>}{f.private && <span className="pill small-pill" title="Not shown in the public listing">private</span>}</td>
                <td className="val">{f.found ? fmt(f) : <span className="muted">not found</span>}</td>
                <td>{f.confidence && <span className={`pill conf-${f.confidence}`}>{f.confidence}</span>}</td>
                <td>{f.source_images.map((n) => <span className="pill" key={n}>#{n}</span>)}</td>
                <td className="muted small">{f.evidence}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PhotosTab({ data }) {
  return (
    <div>
      <div className="photo-grid">
        {data.images.map((im) => (
          <figure key={im.index} className={im.usable ? "" : "unusable"}>
            <img src={api.imageUrl(data.id, im.file)} alt={`Photo ${im.index}`} />
            <figcaption>
              <strong>#{im.index}</strong> <span className="pill">{im.shot_type.replaceAll("_", " ")}</span>
              {!im.usable && <span className="pill bad">poor quality</span>}
              <div className="muted small">{im.note}</div>
            </figcaption>
          </figure>
        ))}
      </div>
      {data.missing.photos.length > 0 && (
        <div className="card">
          <h3>Suggested additional photos</h3>
          <ul>{data.missing.photos.map((p) => <li key={p.shot}>{p.label} {p.required && <span className="pill warn">recommended</span>}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function JsonTab({ data }) {
  const text = JSON.stringify(data, null, 2);
  const [copied, setCopied] = useState(false);
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = `${data.category.id}-${data.id.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  return (
    <div className="card">
      <div className="toolbar">
        <button className="btn" onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? "Copied" : "Copy"}</button>
        <button className="btn" onClick={download}>Download .json</button>
      </div>
      <pre className="json">{text}</pre>
    </div>
  );
}

function MarketTab({ market }) {
  if (!market) return <div className="card"><p className="muted">No market check was run for this listing.</p></div>;
  if (market.status !== "ok") {
    return (
      <div className="card">
        <h3>Market check unavailable</h3>
        <p className="muted">{market.reason}</p>
        {market.status === "unavailable" && <p className="muted small">The rest of the listing is not affected.</p>}
      </div>
    );
  }
  return (
    <div>
      <div className="card">
        <h3>Similar listings found online</h3>
        {market.summary && <p>{market.summary}</p>}
        {market.listings.length === 0 ? (
          <p className="muted">No matching listings were found in the search results.</p>
        ) : (
          <table className="fields">
            <thead><tr><th>Platform</th><th>Listing</th><th>Price</th><th>Details</th></tr></thead>
            <tbody>
              {market.listings.slice(0, 10).map((l, i) => (
                <tr key={i}><td>{l.platform}</td><td>{l.title}</td><td className="val">{l.price}</td><td className="muted small">{l.details}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        {market.listings.length > 10 && <p className="muted small">Showing 10 of {market.listings.length} listings; the Pricing tab shows which were used.</p>}
        <p className="muted small">{market.note}</p>
      </div>
      {market.sources.length > 0 && (
        <div className="card">
          <h3>Sources</h3>
          <ul>
            {market.sources.map((s) => (
              <li key={s.url}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.url}</a></li>
            ))}
          </ul>
        </div>
      )}
      <p className="muted small">Searched with: {market.attributes_searched?.join(" · ")}. Photos are not sent in this step.</p>
    </div>
  );
}

const inr = (n) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const VERDICT = {
  well_below_market: ["Well below market", "warn"],
  below_market: ["Below market", ""],
  in_line: ["In line with market", "good"],
  above_market: ["Above market", ""],
  well_above_market: ["Well above market", "warn"],
  unreadable: ["Not compared", ""],
};
const REASON = {
  no_readable_price: "no readable price",
  other_currency: "not in rupees",
  different_model: "different model",
  different_age: "much older / newer",
  duplicate: "duplicate",
  price_far_from_median: "price far from the rest",
  statistical_outlier: "price is an outlier",
};

function PricingTab({ pricing }) {
  if (!pricing) return <div className="card"><p className="muted">No price estimate for this listing.</p></div>;
  if (pricing.status !== "ok") {
    return (
      <div className="card">
        <h3>No price estimate</h3>
        <p className="muted">{pricing.reason}</p>
        <p className="muted small">Pricing needs similar listings from the Market check. Adding the model, year and odometer reading helps it find them.</p>
      </div>
    );
  }
  const t = pricing.tiers;
  const a = pricing.asking_price;
  const tiers = [["Quick sale", t.quick_sale, "Priced to sell fast"], ["Recommended listing price", t.recommended_listing, "In line with similar listings"], ["Stretch", t.stretch, "If you can wait for the right buyer"]];
  return (
    <div>
      <div className="card">
        <h3>
          {inr(pricing.range.low)} – {inr(pricing.range.high)} <span className={`pill conf-${pricing.confidence}`}>confidence: {pricing.confidence}</span>
        </h3>
        <p className="muted small">Typical asking price for this item, based on {pricing.market.comps_used} similar listing{pricing.market.comps_used === 1 ? "" : "s"}. Expected sale price after negotiation: about {inr(t.expected_sale)}.</p>
        <div className="tiers">
          {tiers.map(([label, v, note]) => (
            <div key={label} className={`tier${label.startsWith("Recommended") ? " main" : ""}`}>
              <div className="muted small">{label}</div>
              <div className="big">{inr(v)}</div>
              <div className="muted small">{note}</div>
            </div>
          ))}
        </div>
        {a && (
          <p>
            Your asking price {a.value ? <strong>{inr(a.value)}</strong> : <strong>{a.text}</strong>}{" "}
            {a.verdict && <span className={`pill ${VERDICT[a.verdict]?.[1] ?? ""}`}>{VERDICT[a.verdict]?.[0] ?? a.verdict}{a.vs_market_pct != null ? ` (${a.vs_market_pct > 0 ? "+" : ""}${a.vs_market_pct}%)` : ""}</span>}
            <br /><span className="muted">{a.advice}</span>
          </p>
        )}
      </div>

      {pricing.warnings.length > 0 && (
        <div className="alert warn"><ul>{pricing.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>
      )}

      <div className="card">
        <h3>How this was worked out</h3>
        <ul>{pricing.factors.map((f, i) => <li key={i}>{f}</li>)}</ul>
        <table className="fields">
          <thead><tr><th>Platform</th><th>Listing</th><th>Asking</th><th>Adjusted to your item</th><th>Why adjusted</th></tr></thead>
          <tbody>
            {pricing.comps.map((c, i) => (
              <tr key={i}>
                <td>{c.platform}</td><td>{c.title}</td><td className="val">{inr(c.price)}</td><td className="val">{inr(c.adjusted_price)}</td>
                <td className="muted small">{c.adjustments.join("; ") || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {pricing.excluded.length > 0 && (
          <p className="muted small">Set aside: {pricing.excluded.map((e) => `${e.title || e.platform || "listing"} (${REASON[e.reason] ?? e.reason})`).join(" · ")}</p>
        )}
      </div>
    </div>
  );
}
