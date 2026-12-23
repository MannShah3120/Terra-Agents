import { useEffect, useState } from "react";
import { api } from "../api.js";
import { go, inr, timeAgo } from "../lib.js";
import Icon from "./Icon.jsx";

/**
 * One item for sale by someone else: photos, what it is, what condition it is in, and the way to buy it, which is to chat with the
 * seller. Everything shown here comes from /api/market/<id>, which leaves out the seller's private details and their lowest price.
 */
export default function Product({ id }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [chatError, setChatError] = useState("");
  const [photo, setPhoto] = useState(0);

  useEffect(() => {
    let stop = false;
    setP(null);
    setError("");
    setPhoto(0);
    api.product(id).then((x) => !stop && setP(x)).catch((e) => !stop && setError(e.status === 404 ? "This item is no longer available." : e.message));
    return () => { stop = true; };
  }, [id]);

  async function chat() {
    setBusy(true);
    setChatError("");
    try {
      const r = await api.marketChat(id);
      go(`/chats/${r.session_id}`);
    } catch (e) {
      setChatError(e.message);
      setBusy(false);
    }
  }

  const back = <a className="back" href="#/browse"><Icon name="arrowLeft" size={16} /> Browse</a>;
  if (error) return <div className="page">{back}<div className="empty"><h2>Not available</h2><p className="muted">{error}</p><a className="btn" href="#/browse">See other items</a></div></div>;
  if (!p) return <div className="page wide">{back}<p className="muted" role="status">Loading…</p></div>;

  const photos = p.photos ?? [];
  return (
    <div className="page wide">
      {back}
      <div className="product">
        <section className="product-gallery" aria-label="Photos">
          <div className="product-main">
            {photos.length ? <img src={photos[photo]} alt={`${p.title}, photo ${photo + 1} of ${photos.length}`} /> : <span className="cover-empty"><Icon name="image" size={40} /></span>}
            {photos.length > 1 && (
              <>
                <button type="button" className="shot-nav prev" aria-label="Previous photo" onClick={() => setPhoto((photo - 1 + photos.length) % photos.length)}><Icon name="arrowLeft" size={18} /></button>
                <button type="button" className="shot-nav next" aria-label="Next photo" onClick={() => setPhoto((photo + 1) % photos.length)}><Icon name="chevronRight" size={18} /></button>
                <span className="shot-count">{photo + 1} / {photos.length}</span>
              </>
            )}
          </div>
          {photos.length > 1 && (
            <ul className="product-thumbs">
              {photos.map((src, i) => (
                <li key={src}>
                  <button type="button" className={i === photo ? "on" : ""} aria-label={`Show photo ${i + 1}`} aria-current={i === photo ? "true" : undefined} onClick={() => setPhoto(i)}>
                    <img src={src} alt="" loading="lazy" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="buy-panel">
          <div className="chips">
            <span className="chip">{p.category_label}</span>
            {p.condition && <span className="chip">Condition: {p.condition}</span>}
          </div>
          <h1>{p.title}</h1>
          <div className="head-price">{inr(p.price)}{p.city && <span className="muted"> · {p.city}</span>}</div>
          <div className="seller-card">
            <span className="seller-dot lg" aria-hidden="true">{p.seller[0]}</span>
            <div>
              <strong>{p.seller}</strong>
              <span className="muted small">Listed {timeAgo(p.listed_at)}</span>
            </div>
          </div>

          <button type="button" className="btn primary lg full" onClick={chat} disabled={busy}>
            <Icon name="message" size={17} /> {busy ? "Opening chat…" : p.my_chat ? "Continue your chat" : "Chat with seller"}
          </button>
          {chatError && <div className="alert bad" role="alert">{chatError}</div>}

          <ul className="assure">
            <li><Icon name="check" size={15} /> Ask anything: condition, papers, a visit, more photos.</li>
            <li><Icon name="check" size={15} /> Negotiate the price in the chat.</li>
            <li><Icon name="check" size={15} /> The seller's assistant replies, in English, Hindi or Gujarati.</li>
          </ul>
        </aside>

        <div className="product-body">
          <section className="card">
            <h2 className="section-title">About this item</h2>
            <p className="desc">{p.description}</p>
            {p.highlights.length > 0 && (
              <>
                <h3 className="section-sub">Highlights</h3>
                <ul className="ticks">{p.highlights.map((h, i) => <li key={i}>{h}</li>)}</ul>
              </>
            )}
            {(p.condition_summary || p.issues.length > 0) && (
              <>
                <h3 className="section-sub">Condition</h3>
                {p.condition_summary && <p>{p.condition_summary}</p>}
                {p.issues.length > 0 && (
                  <ul className="issues">
                    {p.issues.map((x, i) => <li key={i}><span className={`sev sev-${x.severity}`}>{x.severity}</span> {x.type}, {x.location}</li>)}
                  </ul>
                )}
              </>
            )}
          </section>
          {p.details.length > 0 && (
            <section className="card">
              <h2 className="section-title">Details</h2>
              <dl className="facts">
                {p.details.map((f) => <div key={f.label} className="fact"><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
              </dl>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
