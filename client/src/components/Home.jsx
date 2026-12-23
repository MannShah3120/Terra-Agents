import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { CATEGORIES, categoryMeta, inr, photoUrl, timeAgo } from "../lib.js";
import { Avatar, ChatRow } from "./ChatRow.jsx";
import Icon from "./Icon.jsx";

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * After signing in: what needs doing today, then two sides of the same account. Buying (browse what others sell, my chats with
 * sellers) and Selling (my listings, the buyers who asked about them), each door with a look at what is behind it.
 */
export default function Home({ user }) {
  const [listings, setListings] = useState(null);
  const [chats, setChats] = useState(null); // buyers of my listings
  const [market, setMarket] = useState(null); // what others are selling
  const [mine, setMine] = useState(null); // my chats as a buyer
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.listings().then(setListings).catch(() => setFailed(true));
    api.chats().then(setChats).catch(() => setFailed(true));
    api.market().then(setMarket).catch(() => setFailed(true));
    api.myChats().then(setMine).catch(() => setFailed(true));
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
  const fresh = (market ?? []).slice(0, 4);

  const loaded = chats !== null && listings !== null && mine !== null;
  const summary = !loaded
    ? "Loading your day…"
    : [
        ready > 0 ? `${plural(ready, "buyer looks", "buyers look")} likely to buy your items.` : chats.length ? `${plural(chats.length, "buyer is", "buyers are")} talking to your listings.` : listings.length ? `${plural(listings.length, "item", "items")} for sale, no buyers yet.` : "",
        mine.length ? `You're talking to ${plural(new Set(mine.map((c) => c.seller)).size, "seller", "sellers")} about ${plural(mine.length, "item", "items")}.` : market?.length ? `${plural(market.length, "item", "items")} from other sellers to look at.` : "",
      ].filter(Boolean).join(" ") || "Browse what others are selling, or upload photos of something you want to sell.";

  return (
    <div className="page wide">
      <section className="welcome">
        <div>
          <h1>{greeting()}, {first}</h1>
          <p>{summary}</p>
        </div>
        <div className="welcome-actions">
          <a className="btn" href="#/browse"><Icon name="search" size={16} /> Browse items</a>
          <a className="btn primary" href="#/listings/new"><Icon name="plus" size={16} /> New listing</a>
        </div>
      </section>
      {failed && <div className="alert bad" role="alert">Some of this could not be loaded. Refresh the page to try again.</div>}

      {attention.length > 0 && (
        <section className="attention" aria-labelledby="att">
          <div className="section-head">
            <h2 id="att">Needs your attention</h2>
            <a href="#/buyers">All buyers <Icon name="chevronRight" size={14} /></a>
          </div>
          <ul className="crows attention-rows">
            {attention.map((b) => <ChatRow key={b.id} buyer={b} />)}
          </ul>
        </section>
      )}

      <section className="home-side" aria-labelledby="buying">
        <h2 className="home-side-title" id="buying">Buying</h2>
        <div className="home-cards">
          <a className="home-card" href="#/browse">
            <div className="home-card-top">
              <span className="home-icon"><Icon name="search" size={20} /></span>
              <div>
                <h2>Browse</h2>
                <p className="muted small">{market === null ? "Loading…" : `${plural(market.length, "item", "items")} from other sellers`}</p>
              </div>
              <Icon name="chevronRight" size={18} className="home-go" />
            </div>
            {market?.length === 0 ? (
              <p className="home-text">Nothing listed by others yet. Items other people put up for sale will appear here.</p>
            ) : (
              <ul className="home-fresh" aria-label="New on the marketplace">
                {fresh.map((x) => (
                  <li key={x.id}>
                    <span className="fresh-img">{x.cover && <img src={photoUrl(x.id, x.cover)} alt="" loading="lazy" />}</span>
                    <span className="fresh-title">{x.title}</span>
                    <span className="fresh-price">{inr(x.price)}</span>
                  </li>
                ))}
              </ul>
            )}
          </a>

          <a className="home-card" href="#/chats">
            <div className="home-card-top">
              <span className="home-icon"><Icon name="message" size={20} /></span>
              <div>
                <h2>My chats</h2>
                <p className="muted small">{mine === null ? "Loading…" : mine.length ? plural(mine.length, "item", "items") + " you asked about" : "Your conversations with sellers"}</p>
              </div>
              <Icon name="chevronRight" size={18} className="home-go" />
            </div>
            {mine?.length === 0 ? (
              <p className="home-text">Open an item and press <strong>Chat with seller</strong> to ask a question or make an offer. Each conversation is listed here with its item.</p>
            ) : (
              mine && (
                <ul className="home-recent" aria-label="Your latest chats">
                  {mine.slice(0, 3).map((c) => (
                    <li key={c.id}>
                      <span className="prow-thumb sm">{c.product.cover ? <img src={photoUrl(c.product.listing_id, c.product.cover)} alt="" loading="lazy" /> : <Icon name="image" size={16} />}</span>
                      <span className="home-recent-text"><strong>{c.product.title}</strong><span className="muted">{c.last_role === "user" ? "You: " : ""}{c.last_message}</span></span>
                      <span className="muted small">{timeAgo(c.last_at)}</span>
                    </li>
                  ))}
                </ul>
              )
            )}
          </a>
        </div>
      </section>

      <section className="home-side" aria-labelledby="selling">
        <h2 className="home-side-title" id="selling">Selling</h2>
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

        <a className="home-card" href="#/buyers">
          <div className="home-card-top">
            <span className="home-icon"><Icon name="message" size={20} /></span>
            <div>
              <h2>Interested buyers</h2>
              <p className="muted small">{chats === null ? "Loading…" : plural(chats.length, "buyer", "buyers")}</p>
            </div>
            <Icon name="chevronRight" size={18} className="home-go" />
          </div>
          {chats?.length === 0 ? (
            <p className="home-text">When someone asks about one of your listings, the conversation shows up here.</p>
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
      </section>
    </div>
  );
}
