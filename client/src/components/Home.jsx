import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { CATEGORIES, categoryMeta } from "../lib.js";
import { Avatar, ChatRow } from "./ChatRow.jsx";
import Icon from "./Icon.jsx";

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** After signing in: what needs doing today, then the two doors, My listings and My chats, each with a look at what is behind it. */
export default function Home({ user }) {
  const [listings, setListings] = useState(null);
  const [chats, setChats] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.listings().then(setListings).catch(() => setFailed(true));
    api.chats().then(setChats).catch(() => setFailed(true));
  }, []);

  const first = user.name.split(" ")[0];
  const tones = { green: 0, yellow: 0, red: 0 };
  for (const c of chats ?? []) tones[c.assessment.tone]++;

  // who deserves a message today: price agreed, a close offer, a visit planned, or someone asking for a person
  const attention = useMemo(
    () => (chats ?? []).filter((c) => ["deal_agreed", "close_offer", "visit_planned"].includes(c.assessment.status) || c.handoff).slice(0, 4),
    [chats],
  );
  const ready = (chats ?? []).filter((c) => c.assessment.tone === "green").length;

  const byCategory = useMemo(() => {
    const n = new Map();
    for (const l of listings ?? []) n.set(categoryMeta(l.category).id, (n.get(categoryMeta(l.category).id) ?? 0) + 1);
    return CATEGORIES.filter(([id]) => n.has(id)).map(([id, label, icon]) => ({ id, label, icon, n: n.get(id) }));
  }, [listings]);
  const covers = (listings ?? []).filter((l) => l.cover).slice(0, 6);

  return (
    <div className="page wide">
      <section className="welcome">
        <div>
          <h1>{greeting()}, {first}</h1>
          <p>
            {chats === null || listings === null
              ? "Loading your day…"
              : listings.length === 0
                ? "Upload photos of something you want to sell to get started."
                : chats.length === 0
                  ? `You have ${plural(listings.length, "item", "items")} for sale. No buyers yet; they'll show up here as they ask.`
                  : ready > 0
                    ? `${plural(ready, "buyer looks", "buyers look")} likely to buy. ${attention.length ? "Start with the ones below." : ""}`
                    : `${plural(chats.length, "buyer is", "buyers are")} talking to your listings.`}
          </p>
        </div>
        <div className="welcome-actions">
          <a className="btn primary" href="#/listings/new"><Icon name="plus" size={16} /> New listing</a>
        </div>
      </section>
      {failed && <div className="alert bad" role="alert">Some of this could not be loaded. Refresh the page to try again.</div>}

      <div className="home-cards">
        <a className="home-card" href="#/listings">
          <div className="home-card-top">
            <span className="home-icon"><Icon name="package" size={20} /></span>
            <div>
              <h2>My listings</h2>
              <p className="muted small">{listings === null ? "Loading…" : `${plural(listings.length, "item", "items")} for sale`}</p>
            </div>
            <Icon name="chevronRight" size={18} className="home-go" />
          </div>
          {listings?.length === 0 ? (
            <p className="home-text">Upload photos of something you want to sell and we'll write the listing for you.</p>
          ) : (
            <>
              <div className="home-covers" aria-hidden="true">
                {covers.map((l) => <img key={l.id} src={api.imageUrl(l.id, l.cover)} alt="" loading="lazy" />)}
              </div>
              <ul className="home-cats" aria-label="By type">
                {byCategory.map((c) => (
                  <li key={c.id}><Icon name={c.icon} size={14} /> {c.label} <strong>{c.n}</strong></li>
                ))}
              </ul>
            </>
          )}
        </a>

        <a className="home-card" href="#/chats">
          <div className="home-card-top">
            <span className="home-icon"><Icon name="message" size={20} /></span>
            <div>
              <h2>My chats</h2>
              <p className="muted small">{chats === null ? "Loading…" : plural(chats.length, "buyer", "buyers")}</p>
            </div>
            <Icon name="chevronRight" size={18} className="home-go" />
          </div>
          {chats?.length === 0 ? (
            <p className="home-text">When a buyer asks about one of your listings, the conversation shows up here.</p>
          ) : (
            chats && (
              <>
              <div className="home-split">
                <div className="split-bar" role="img" aria-label={`${tones.green} likely, ${tones.yellow} maybe, ${tones.red} unlikely`}>
                  {["green", "yellow", "red"].map((t) => tones[t] > 0 && <span key={t} className={`tone-${t}`} style={{ flex: tones[t] }} />)}
                </div>
                <ul className="split-legend">
                  {[["green", "likely"], ["yellow", "maybe"], ["red", "unlikely"]].map(([t, w]) => (
                    <li key={t}><span className={`status-dot tone-${t}`} aria-hidden="true" /> <strong>{tones[t]}</strong> {w} to buy</li>
                  ))}
                </ul>
              </div>
              <ul className="home-recent" aria-label="Latest conversations">
                {chats.slice(0, 3).map((c) => (
                  <li key={c.id}>
                    <Avatar buyer={c} size={30} />
                    <span className="home-recent-text"><strong>{c.lead.name || "Anonymous buyer"}</strong><span className="muted">{c.last_customer_message}</span></span>
                    <span className={`home-pct tone-${c.assessment.tone}`}>{c.assessment.likelihood}%</span>
                  </li>
                ))}
              </ul>
              </>
            )
          )}
        </a>
      </div>

      {attention.length > 0 && (
        <section className="attention" aria-labelledby="att">
          <div className="section-head">
            <h2 id="att">Needs your attention</h2>
            <a href="#/chats">All chats <Icon name="chevronRight" size={14} /></a>
          </div>
          <ul className="crows attention-rows">
            {attention.map((b) => <ChatRow key={b.id} buyer={b} />)}
          </ul>
        </section>
      )}
    </div>
  );
}
