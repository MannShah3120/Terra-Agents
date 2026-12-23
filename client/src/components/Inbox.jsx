import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { TONE_WORD, clock, dayLabel, inr, timeAgo } from "../lib.js";
import { Avatar, ChatList, StatusChip } from "./ChatRow.jsx";
import Icon from "./Icon.jsx";

const BANDS = [
  ["green", "65%+", "Likely"],
  ["yellow", "35-64%", "Maybe"],
  ["red", "<35%", "Unlikely"],
];

/**
 * The seller's inbox (interested buyers): conversations on the left, the open conversation in the middle, and the AI reading
 * (status, chance of buying, summary, what the buyer wants) on the right. `#/buyers/<id>` opens one; `#/buyers/<id>/ai`
 * opens it with the AI reading on screen and makes one if there is none yet.
 */
export default function Inbox({ id, mode }) {
  const [buyers, setBuyers] = useState(null);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState(null); // { buyer, messages, insight } for `id`
  const [detailError, setDetailError] = useState("");
  const [working, setWorking] = useState(false);
  const [insightError, setInsightError] = useState("");
  const [view, setView] = useState(mode === "ai" ? "insights" : "chat"); // which pane shows on a narrow screen
  const alive = useRef(true);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // the list, kept fresh while the tab is open
  const loadList = useCallback(() => api.chats().then((b) => alive.current && setBuyers(b)).catch((e) => alive.current && setError(e.message)), []);
  useEffect(() => {
    loadList();
    const t = setInterval(() => document.visibilityState === "visible" && loadList(), 15000);
    return () => clearInterval(t);
  }, [loadList]);

  // on a wide screen there is room for a chat to be open already
  useEffect(() => {
    if (!id && buyers?.length && window.matchMedia("(min-width: 900px)").matches) window.location.replace(`#/buyers/${buyers[0].id}`);
  }, [id, buyers]);

  // the open conversation
  const generate = useCallback(async (chatId, refresh = false) => {
    setWorking(true);
    setInsightError("");
    try {
      const out = await api.chatInsight(chatId, refresh);
      if (!alive.current) return;
      setDetail((d) => (d && d.buyer.id === chatId ? { ...d, insight: out.insight, buyer: out.assessment ? { ...d.buyer, assessment: out.assessment } : d.buyer } : d));
      if (out.assessment) setBuyers((list) => list && list.map((b) => (b.id === chatId ? { ...b, assessment: out.assessment } : b)));
    } catch (e) {
      if (alive.current) setInsightError(e.message);
    } finally {
      if (alive.current) setWorking(false);
    }
  }, []);

  useEffect(() => {
    if (!id) { setDetail(null); return; }
    let stop = false;
    setDetail(null);
    setDetailError("");
    setInsightError("");
    setView(mode === "ai" ? "insights" : "chat");
    const load = (first) =>
      api.buyerChat(id).then((d) => {
        if (stop) return;
        setDetail((cur) => (first || !cur || cur.buyer.id !== id ? d : { ...d, insight: cur.insight && !d.insight ? cur.insight : d.insight }));
        if (first && mode === "ai" && !d.insight) generate(id);
      }).catch((e) => !stop && first && setDetailError(e.message));
    load(true);
    const t = setInterval(() => document.visibilityState === "visible" && load(false), 15000);
    return () => { stop = true; clearInterval(t); };
  }, [id, mode, generate]);

  if (error) return <div className="page"><div className="alert bad" role="alert">{error}</div></div>;

  const hasChat = !!id;
  return (
    <div className={`inbox${hasChat ? " has-chat" : ""}`}>
      <aside className="inbox-list" aria-label="Interested buyers">
        <header className="inbox-head">
          <h1>Buyers</h1>
          <span className="muted small">{buyers ? `${buyers.length} ${buyers.length === 1 ? "buyer" : "buyers"}` : ""}</span>
        </header>
        {buyers === null ? (
          <div className="inbox-loading" role="status" aria-label="Loading conversations">{[0, 1, 2, 3].map((i) => <span key={i} className="skeleton-row" />)}</div>
        ) : (
          <ChatList
            buyers={buyers}
            selectedId={id}
            empty={
              <div className="empty small-empty">
                <span className="empty-icon"><Icon name="inbox" size={22} /></span>
                <h2>No buyers yet</h2>
                <p className="muted">When a buyer messages about one of your listings, the conversation appears here with a status and how likely they are to buy.</p>
              </div>
            }
          />
        )}
      </aside>

      <section className="inbox-pane">
        {!id ? (
          <div className="pane-empty">
            <span className="empty-icon"><Icon name="message" size={22} /></span>
            <h2>Select a conversation</h2>
            <p className="muted">Open a chat to read it and see how likely that buyer is to buy.</p>
          </div>
        ) : detailError ? (
          <div className="pane-empty">
            <div className="alert bad" role="alert">{detailError}</div>
            <a className="btn" href="#/buyers">Back to buyers</a>
          </div>
        ) : !detail ? (
          <div className="pane-empty" role="status"><span className="skeleton-line" style={{ width: 220 }} /></div>
        ) : (
          <Conversation detail={detail} view={view} setView={setView} working={working} insightError={insightError} onGenerate={(refresh) => generate(id, refresh)} />
        )}
      </section>
    </div>
  );
}

function Conversation({ detail, view, setView, working, insightError, onGenerate }) {
  const { buyer, messages, insight } = detail;
  const name = buyer.lead.name || "Anonymous buyer";
  const scroller = useRef(null);
  const last = messages.length;
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [buyer.id, last]);

  return (
    <div className={`convo view-${view}`}>
      <header className="convo-head">
        <a className="back-icon" href="#/buyers" aria-label="Back to all buyers"><Icon name="arrowLeft" size={18} /></a>
        <Avatar buyer={buyer} size={40} />
        <div className="convo-who">
          <h2>{name}</h2>
          <p>
            {buyer.product ? <a href={`#/listings/${buyer.product.listing_id}`}>{buyer.product.title}</a> : "No listing"}
            {buyer.lead.phone && <> · <a href={`tel:${buyer.lead.phone}`}>{buyer.lead.phone}</a></>}
          </p>
        </div>
        <div className="convo-actions">
          <StatusChip assessment={buyer.assessment} compact />
          {buyer.lead.phone && <a className="btn sm" href={`tel:${buyer.lead.phone}`}><Icon name="phone" size={14} /> Call</a>}
        </div>
      </header>

      <div className="seg" role="tablist" aria-label="Show">
        <button role="tab" type="button" aria-selected={view === "chat"} className={view === "chat" ? "on" : ""} onClick={() => setView("chat")}>Conversation</button>
        <button role="tab" type="button" aria-selected={view === "insights"} className={view === "insights" ? "on" : ""} onClick={() => setView("insights")}><Icon name="sparkles" size={14} /> AI insights</button>
      </div>

      <div className="convo-grid">
        <div className="transcript-pane" ref={scroller} tabIndex={0} aria-label={`Conversation with ${name}`}>
          <Transcript messages={messages} />
          <p className="readonly">Read-only. Your Terra assistant replies to buyers for you.</p>
        </div>
        <Insights buyer={buyer} insight={insight} working={working} error={insightError} onGenerate={onGenerate} />
      </div>
    </div>
  );
}

function Transcript({ messages }) {
  let day = "";
  return (
    <ol className="msgs">
      {messages.map((m, i) => {
        const d = dayLabel(m.at);
        const head = d !== day ? ((day = d), <li className="day" key={`d${i}`}><span>{d}</span></li>) : null;
        return (
          <Fragment key={i}>
            {head}
            <li className={`msg ${m.role}`}>
              <div className="bubble">{m.content}</div>
              <span className="msg-meta">{m.role === "user" ? "Buyer" : "Assistant"} · {clock(m.at)}</span>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}

function ListBlock({ title, items }) {
  if (!items?.length) return null;
  return (
    <section className="block">
      <h4>{title}</h4>
      <ul>{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </section>
  );
}

function Insights({ buyer, insight, working, error, onGenerate }) {
  const a = buyer.assessment;
  const lead = buyer.lead;
  const p = buyer.product;
  return (
    <aside className="insights" aria-label="AI insights">
      <div className={`status-hero tone-${a.tone}`}>
        <div>
          <div className="status-hero-label">{a.label}</div>
          <div className="status-hero-sub">{TONE_WORD[a.tone]} to buy</div>
        </div>
        <div className="status-hero-pct" aria-label={`${a.likelihood} percent`}>{a.likelihood}<span>%</span></div>
      </div>
      <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={a.likelihood} aria-label="Chance of buying">
        <span className={`meter-fill tone-${a.tone}`} style={{ width: `${a.likelihood}%` }} />
        <span className="meter-tick" style={{ left: "35%" }} />
        <span className="meter-tick" style={{ left: "65%" }} />
      </div>
      <ul className="legend">
        {BANDS.map(([tone, range, word]) => (
          <li key={tone} className={a.tone === tone ? "here" : ""}><span className={`status-dot tone-${tone}`} aria-hidden="true" /> {word} <span className="muted">{range}</span></li>
        ))}
      </ul>
      <p className="muted small basis">{a.source === "ai" ? "From the AI's reading of the whole chat." : "Estimated from what has happened in the chat so far."}</p>

      <section className="ai-card">
        <div className="ai-card-head">
          <h3><Icon name="sparkles" size={15} /> AI summary</h3>
          {insight && (
            <button type="button" className="btn ghost sm" onClick={() => onGenerate(true)} disabled={working}>
              <Icon name="refresh" size={13} /> {working ? "Reading…" : "Update"}
            </button>
          )}
        </div>
        {insight?.stale && !working && <div className="notice">The buyer has written since this was made.</div>}
        {error && <div className="alert bad" role="alert">{error}</div>}
        {insight ? (
          <>
            <p className="summary">{insight.summary}</p>
            <ListBlock title="What the buyer wants" items={insight.buyer_wants} />
            <ListBlock title="Concerns" items={insight.concerns} />
            {insight.price_talk && <section className="block"><h4>Price</h4><p>{insight.price_talk}</p></section>}
            <ListBlock title="Suggested next steps" items={insight.next_steps} />
            <p className="muted small basis">Written {timeAgo(insight.generated_at)} by AI from the whole chat.</p>
          </>
        ) : working ? (
          <div role="status">
            <p className="muted small">Reading the whole conversation…</p>
            <div className="skeleton" aria-hidden="true"><span style={{ width: "94%" }} /><span style={{ width: "88%" }} /><span style={{ width: "62%" }} /></div>
          </div>
        ) : (
          <div className="ai-cta">
            <p className="muted">Get a short summary of this chat, what the buyer is looking for, and what to do next.</p>
            <button type="button" className="btn primary" onClick={() => onGenerate(false)}><Icon name="sparkles" size={15} /> Summarise this chat</button>
          </div>
        )}
      </section>

      {a.reasons?.length > 0 && (
        <section className="block">
          <h4>{a.source === "ai" ? "Why" : "What this is based on"}</h4>
          <ul className="reasons">
            {a.reasons.map((r, i) => (
              <li key={i}>
                {r.effect === "info" ? <span className="bullet" aria-hidden="true" /> : <Icon name={r.effect === "up" ? "arrowUp" : "arrowDown"} size={14} className={`eff-${r.effect}`} title={r.effect === "up" ? "Raises the chance" : "Lowers the chance"} />}
                <span>{r.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="block">
        <h4>Buyer</h4>
        <dl className="facts">
          <dt>Name</dt><dd>{lead.name || <span className="muted">Not given</span>}</dd>
          <dt>Phone</dt><dd>{lead.phone ? <a href={`tel:${lead.phone}`}>{lead.phone}</a> : <span className="muted">Not shared</span>}</dd>
          {lead.budget > 0 && <><dt>Budget</dt><dd>{inr(lead.budget)}</dd></>}
          {lead.visit_time && <><dt>Wants to visit</dt><dd>{lead.visit_time}</dd></>}
          <dt>Messages</dt><dd>{buyer.user_messages} from the buyer</dd>
        </dl>
      </section>

      {p && (
        <section className="block">
          <h4>Item</h4>
          <a className="mini-listing" href={`#/listings/${p.listing_id}`}>
            {p.cover ? <img src={`/api/listings/${p.listing_id}/images/${p.cover}`} alt="" /> : <span className="mini-ph"><Icon name="image" size={18} /></span>}
            <span className="mini-text">
              <strong>{p.title}</strong>
              <span className="muted">
                {p.price ? `Asking ${inr(p.price)}` : "Price not set"}
                {p.agreed_price > 0 && ` · Agreed ${inr(p.agreed_price)}`}
              </span>
              {buyer.seller_alerts.map((s) => <span key={s.product_id} className="muted">Holding at {inr(s.offer)}, just under your lowest</span>)}
            </span>
            <Icon name="arrowUpRight" size={15} className="mini-go" />
          </a>
        </section>
      )}
    </aside>
  );
}
