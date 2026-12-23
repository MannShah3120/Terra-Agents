import { useEffect, useState } from "react";
import { api } from "../api.js";
import { go, inr } from "../lib.js";
import { ChatList } from "./ChatRow.jsx";
import Icon from "./Icon.jsx";
import ListingView, { Progress } from "./ListingView.jsx";
import Tabs from "./Tabs.jsx";

const fieldText = (f) => (Array.isArray(f.value) ? f.value.join(", ") : typeof f.value === "boolean" ? (f.value ? "Yes" : "No") : `${f.value}${f.unit ? " " + f.unit : ""}`);

/**
 * One product. Two tabs: the description the seller published, and the buyers who asked about it.
 * `section` is part of the address (#/listings/<id>/buyers), so a tab can be bookmarked or shared.
 * "Price & details" opens the existing editor (asking price, lowest price, confirm details, market check).
 */
export default function ListingPage({ id, section, onPreview }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [buyers, setBuyers] = useState(null);
  const [round, setRound] = useState(0); // bump to reload after the editor saved something

  useEffect(() => {
    let stop = false;
    let timer;
    async function load() {
      try {
        const l = await api.listing(id);
        if (stop) return;
        setData(l);
        if (l.status === "processing") timer = setTimeout(load, 1500);
      } catch (e) {
        if (!stop) setError(e.message);
      }
    }
    load();
    return () => { stop = true; clearTimeout(timer); };
  }, [id, round]);

  const ready = data?.status === "ready";
  useEffect(() => {
    if (!ready) return;
    let stop = false;
    const load = () => api.listingChats(id).then((b) => !stop && setBuyers(b)).catch(() => {});
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 20000);
    return () => { stop = true; clearInterval(t); };
  }, [id, ready]);

  const back = <a className="back" href="#/listings"><Icon name="arrowLeft" size={16} /> My listings</a>;

  if (error) return <div className="page">{back}<div className="alert bad" role="alert">{error}</div></div>;
  if (!data) return <div className="page">{back}<p className="muted" role="status">Loading…</p></div>;
  if (data.status === "processing") return <div className="page narrow">{back}<Progress data={data} /></div>;
  if (data.status === "failed") {
    return (
      <div className="page narrow">
        {back}
        <div className="card">
          <h2>Something went wrong</h2>
          <div className="alert bad">{data.error}</div>
          <p className="muted small">Your photos are saved. Check the server log and API credentials, then upload again.</p>
        </div>
      </div>
    );
  }

  if (section === "manage") {
    return (
      <div className="page">
        <a className="back" href={`#/listings/${id}`}><Icon name="arrowLeft" size={16} /> {data.listing.title}</a>
        <ListingView key={round} id={id} onChanged={() => {}} onChat={onPreview} />
      </div>
    );
  }

  const tab = section === "buyers" ? "buyers" : "description";
  const price = data.sale?.asking_price;
  const needsDetails = !data.details_confirmed;
  const tabs = [
    { id: "description", label: "Description" },
    { id: "buyers", label: "Interested buyers", count: buyers?.length ?? undefined },
  ];

  return (
    <div className="page wide">
      {back}

      <header className="listing-head">
        <div className="head-cover">
          {data.cover ? <img src={api.imageUrl(id, data.cover)} alt={`Best photo of ${data.listing.title}`} /> : <span className="cover-empty"><Icon name="image" size={28} /></span>}
        </div>
        <div className="head-info">
          <div className="chips">
            <span className="chip">{data.category.label}</span>
            {data.condition.grade && data.condition.grade !== "unknown" && <span className="chip">Condition: {data.condition.grade}</span>}
          </div>
          <h1>{data.listing.title}</h1>
          <div className="head-price">{price ? inr(price) : <span className="muted">Price not set</span>}{data.listing.city && <span className="muted"> · {data.listing.city}</span>}</div>
          <div className="head-actions">
            <a className="btn" href={`#/listings/${id}/manage`}><Icon name="settings" size={16} /> Price &amp; details</a>
            {!needsDetails && <button type="button" className="btn ghost" onClick={() => onPreview(id)}><Icon name="message" size={16} /> Try the buyer chat</button>}
          </div>
        </div>
      </header>

      {needsDetails && (
        <div className="alert warn">
          <strong>Buyers can't chat about this yet.</strong> Confirm the details we read from your photos first.{" "}
          <a href={`#/listings/${id}/manage`}>Review details</a>
        </div>
      )}
      {!needsDetails && !data.sale && (
        <div className="alert warn">
          <strong>You haven't set your price.</strong> Buyers are quoted the market recommendation until you do.{" "}
          <a href={`#/listings/${id}/manage`}>Set the price</a>
        </div>
      )}

      <Tabs tabs={tabs} value={tab} onChange={(t) => go(`/listings/${id}${t === "buyers" ? "/buyers" : ""}`)} idBase="listing-tab" label="Listing sections" />
      <div role="tabpanel" id="listing-tab-panel" aria-labelledby={`listing-tab-${tab}`}>
        {tab === "description" ? <Description data={data} /> : <BuyersTab buyers={buyers} />}
      </div>
    </div>
  );
}

function Description({ data }) {
  const l = data.listing;
  const details = Object.values(data.product?.fields ?? {}).filter((f) => f.found && !f.private && f.value !== null && f.value !== "");
  return (
    <div className="desc-layout">
      <section className="card">
        <h2 className="section-title">About this item</h2>
        <p className="desc">{l.description}</p>
        {l.highlights?.length > 0 && (
          <>
            <h3 className="section-sub">Highlights</h3>
            <ul className="ticks">{l.highlights.map((h, i) => <li key={i}>{h}</li>)}</ul>
          </>
        )}
        {data.condition?.summary && (
          <>
            <h3 className="section-sub">Condition</h3>
            <p>{data.condition.summary}</p>
            {data.condition.issues?.length > 0 && (
              <ul className="issues">
                {data.condition.issues.map((x, i) => (
                  <li key={i}><span className={`sev sev-${x.severity}`}>{x.severity}</span> {x.type}, {x.location}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <aside className="desc-side">
        {details.length > 0 && (
          <section className="card">
            <h2 className="section-title">Details</h2>
            <dl className="facts">
              {details.map((f) => (
                <div key={f.label} className="fact"><dt>{f.label}</dt><dd>{fieldText(f)}</dd></div>
              ))}
            </dl>
          </section>
        )}
        {data.images?.length > 1 && (
          <section className="card">
            <h2 className="section-title">Photos <span className="muted small">{data.images.length}</span></h2>
            <ul className="photo-strip">
              {data.images.map((im) => (
                <li key={im.index}>
                  <a href={api.imageUrl(data.id, im.file)} target="_blank" rel="noopener noreferrer" aria-label={`Open photo ${im.index} full size`}>
                    <img src={api.imageUrl(data.id, im.file)} alt="" loading="lazy" />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}

function BuyersTab({ buyers }) {
  if (buyers === null) return <p className="muted pad" role="status">Loading…</p>;
  return (
    <ChatList
      buyers={buyers}
      showProduct={false}
      searchable={buyers.length > 6}
      empty={
        <div className="empty">
          <h2>No buyers yet</h2>
          <p className="muted">When someone chats about this listing, they'll appear here with a status and how likely they are to buy. Click a buyer to open the chat, or press <strong>AI</strong> for a summary of it.</p>
        </div>
      }
    />
  );
}
