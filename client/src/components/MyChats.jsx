import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.js";
import { clock, dayLabel, inr, photoUrl, timeAgo } from "../lib.js";
import Icon from "./Icon.jsx";
import PhotoCarousel from "./PhotoCarousel.jsx";

const QUICK = ["Is it still available?", "What's your best price?", "Can I see more photos?", "Can I come and see it?"];

/**
 * The chats you started as a buyer, one per product: the list of products on the left, the conversation on the right.
 * Just the conversation and the product it is about. (How likely a buyer is to buy is the seller's view, not shown here.)
 */
export default function MyChats({ id }) {
  const [chats, setChats] = useState(null);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState(null); // { chat, messages }
  const [detailError, setDetailError] = useState("");
  const [q, setQ] = useState("");

  const refresh = useCallback(() => api.myChats().then(setChats).catch((e) => setError(e.message)), []);
  useEffect(() => { refresh(); }, [refresh]);

  // On a wide screen the newest chat opens by itself, so the page is never an empty pane.
  useEffect(() => {
    if (!id && chats?.length && window.matchMedia("(min-width: 900px)").matches) window.location.replace(`#/chats/${chats[0].id}`);
  }, [id, chats]);

  useEffect(() => {
    if (!id) { setDetail(null); return; }
    let stop = false;
    setDetail(null);
    setDetailError("");
    api.myChat(id).then((d) => !stop && setDetail(d)).catch((e) => !stop && setDetailError(e.status === 404 ? "That chat could not be found." : e.message));
    return () => { stop = true; };
  }, [id]);

  const rows = useMemo(() => {
    let list = chats ?? [];
    // a chat you just opened and have not written in yet is not in the list; show it while it is open
    if (detail && !list.some((c) => c.id === detail.chat.id)) list = [detail.chat, ...list];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? list.filter((c) => words.every((w) => `${c.product.title} ${c.seller}`.toLowerCase().includes(w))) : list;
  }, [chats, detail, q]);

  if (error) return <div className="page"><div className="alert bad" role="alert">{error}</div></div>;

  return (
    <div className={`inbox${id ? " has-chat" : ""}`}>
      <aside className="inbox-list" aria-label="Your chats">
        <header className="inbox-head">
          <h1>My chats</h1>
          <span className="muted small">{chats ? `${chats.length} ${chats.length === 1 ? "item" : "items"}` : ""}</span>
        </header>
        {chats === null ? (
          <div className="inbox-loading" role="status" aria-label="Loading chats">{[0, 1, 2, 3].map((i) => <span key={i} className="skeleton-row" />)}</div>
        ) : chats.length === 0 && !detail ? (
          <div className="empty small-empty">
            <span className="empty-icon"><Icon name="message" size={22} /></span>
            <h2>No chats yet</h2>
            <p className="muted">Find something you like and press <strong>Chat with seller</strong>. Your conversations will be listed here, one for each item.</p>
            <a className="btn primary" href="#/browse"><Icon name="search" size={16} /> Browse items</a>
          </div>
        ) : (
          <>
            {chats.length > 5 && (
              <div className="clist-tools">
                <label className="search"><Icon name="search" size={15} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search items or sellers" aria-label="Search your chats" /></label>
              </div>
            )}
            <ul className="prows">
              {rows.map((c) => <ProductRow key={c.id} c={c} selected={c.id === id} />)}
              {rows.length === 0 && <li className="muted small pad" style={{ padding: 16 }}>No chats match “{q}”.</li>}
            </ul>
          </>
        )}
      </aside>

      <section className="inbox-pane">
        {!id ? (
          <div className="pane-empty">
            <span className="empty-icon"><Icon name="message" size={22} /></span>
            <h2>{chats?.length ? "Pick a chat" : "Start a chat from any item"}</h2>
            <p className="muted">{chats?.length ? "Open one to read it or carry on talking to the seller." : "Browse what other people are selling, open an item and chat with the seller."}</p>
            {chats && !chats.length && <a className="btn" href="#/browse">Browse items</a>}
          </div>
        ) : detailError ? (
          <div className="pane-empty"><div className="alert bad" role="alert">{detailError}</div><a className="btn" href="#/chats">Back to my chats</a></div>
        ) : !detail ? (
          <div className="pane-empty" role="status"><span className="skeleton-line" style={{ width: 220 }} /></div>
        ) : (
          <Thread key={detail.chat.id} initial={detail} onSent={refresh} />
        )}
      </section>
    </div>
  );
}

function ProductRow({ c, selected }) {
  const p = c.product;
  return (
    <li className={`prow${selected ? " selected" : ""}`}>
      <span className="prow-thumb">{p.cover ? <img src={photoUrl(p.listing_id, p.cover)} alt="" loading="lazy" /> : <Icon name="image" size={20} />}</span>
      <div className="prow-body">
        <div className="prow-top">
          <a className="prow-title" href={`#/chats/${c.id}`} aria-current={selected ? "true" : undefined}>{p.title}</a>
          <span className="crow-time">{timeAgo(c.last_at)}</span>
        </div>
        <div className="prow-meta">
          <span className="prow-price">{p.agreed_price ? inr(p.agreed_price) : inr(p.price)}</span>
          {p.agreed_price && <span className="agreed">Price agreed</span>}
          <span className="muted"> · {c.seller}</span>
          {!p.available && <span className="gone">No longer available</span>}
        </div>
        <p className="prow-snippet">{c.last_role === "user" && <span className="you">You: </span>}{c.last_message}</p>
      </div>
    </li>
  );
}

function Thread({ initial, onSent }) {
  const { chat } = initial;
  const p = chat.product;
  const [messages, setMessages] = useState(initial.messages);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [agreed, setAgreed] = useState(p.agreed_price);
  const scroller = useRef(null);
  const input = useRef(null);

  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [messages.length, busy]);

  async function send(raw) {
    const message = String(raw ?? text).trim();
    if (!message || busy) return;
    setError("");
    setText("");
    setBusy(true);
    const sentAt = new Date().toISOString();
    setMessages((m) => [...m, { role: "user", content: message, at: sentAt }]);
    try {
      const r = await api.chatSend(chat.id, message);
      setMessages((m) => [...m, { role: "assistant", content: r.reply, at: new Date().toISOString(), products: r.products, gallery: r.gallery }]);
      const deal = (r.products ?? []).find((x) => x.agreed_price);
      if (deal) setAgreed(deal.agreed_price);
      onSent();
    } catch (err) {
      setError(err.message);
      setText(message); // let them try again
      setMessages((m) => m.slice(0, -1));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  const written = messages.some((m) => m.role === "user");
  let day = "";
  return (
    <div className="convo thread">
      <header className="convo-head">
        <a className="back-icon" href="#/chats" aria-label="Back to all chats"><Icon name="arrowLeft" size={18} /></a>
        <span className="prow-thumb lg">{p.cover ? <img src={photoUrl(p.listing_id, p.cover)} alt="" /> : <Icon name="image" size={20} />}</span>
        <div className="convo-who">
          <h2>{p.available ? <a href={`#/browse/${p.listing_id}`}>{p.title}</a> : p.title}</h2>
          <p>
            {agreed ? <><s>{inr(p.price)}</s> <strong className="agreed-price">{inr(agreed)}</strong></> : inr(p.price)}
            {p.city && <> · {p.city}</>} · {chat.seller}
          </p>
        </div>
        {p.available && <a className="btn sm" href={`#/browse/${p.listing_id}`}>View item</a>}
      </header>

      <div className="transcript-pane thread-pane" ref={scroller} tabIndex={0} aria-label={`Conversation about ${p.title}`}>
        <p className="thread-note"><Icon name="sparkles" size={14} /> You're chatting with the seller's assistant. It answers questions, shares photos and can negotiate within the seller's price.</p>
        <ol className="msgs" aria-live="polite">
          {messages.map((m, i) => {
            const d = dayLabel(m.at);
            const head = d !== day ? ((day = d), <li className="day" key={`d${i}`}><span>{d}</span></li>) : null;
            return (
              <Fragment key={i}>
                {head}
                <li className={`msg ${m.role === "user" ? "me" : "them"}`}>
                  <div className="bubble">{m.content}</div>
                  {m.gallery && <div className="msg-extra"><PhotoCarousel title={m.gallery.name} subtitle={inr(m.gallery.price)} images={m.gallery.images} /></div>}
                  <span className="msg-meta">{m.role === "user" ? "You" : "Seller's assistant"} · {clock(m.at)}</span>
                </li>
              </Fragment>
            );
          })}
          {busy && <li className="msg them"><div className="bubble typing" role="status">Seller's assistant is typing…</div></li>}
        </ol>
      </div>

      {p.available ? (
        <div className="composer">
          {!written && (
            <div className="quick" aria-label="Quick questions">
              {QUICK.map((t) => <button key={t} type="button" className="quick-chip" disabled={busy} onClick={() => send(t)}>{t}</button>)}
            </div>
          )}
          {error && <div className="alert bad" role="alert">{error}</div>}
          <form onSubmit={(e) => { e.preventDefault(); send(); }}>
            <textarea
              ref={input}
              rows={1}
              value={text}
              maxLength={1000}
              placeholder="Write a message…"
              aria-label="Your message"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
            />
            <button className="btn primary" disabled={busy || !text.trim()} aria-label="Send message"><Icon name="arrowUp" size={16} /> Send</button>
          </form>
        </div>
      ) : (
        <div className="composer"><p className="muted small" style={{ margin: 0 }}>This item is no longer available, so the chat is closed.</p></div>
      )}
    </div>
  );
}
