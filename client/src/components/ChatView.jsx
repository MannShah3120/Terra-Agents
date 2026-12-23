import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import PhotoCarousel from "./PhotoCarousel.jsx";

const LANG = { english: "English", hindi: "Hindi", hinglish: "Hinglish", gujarati: "Gujarati", gujlish: "Gujlish" };
const SCRIPT = { latin: "English letters", gujarati: "ગુજરાતી", devanagari: "देवनागरी" };
const SOURCE_LABEL = { all: "all products", demo: "demo products", live: "live listings" };
const rupees = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

/** Customer-facing chat with the sales agent, plus the business's list of conversations. */
export default function ChatView({ listing = null }) {
  const [packs, setPacks] = useState([]);
  const [packId, setPackId] = useState("");
  const [source, setSource] = useState("live"); // live = uploaded listings (default), demo = the pack's sample products, all = both
  const [chat, setChat] = useState(null); // { id, persona, messages: [{role, content, products?}], meta }
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [chats, setChats] = useState([]);
  const end = useRef(null);

  const refreshChats = useCallback(() => api.chats().then(setChats).catch(() => {}), []);

  useEffect(() => {
    api.productPacks().then((p) => {
      setPacks(p);
      if (p[0]) {
        setPackId((cur) => cur || p[0].id);
        setSource((cur) => (p[0].sources.some((s) => s.source === cur) ? cur : p[0].sources[0]?.source ?? "live"));
      }
    }).catch((e) => setError(e.message));
    refreshChats();
  }, [refreshChats]);

  useEffect(() => {
    // block body on purpose: an effect's return value is treated as its cleanup function
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat?.messages.length, busy]);

  // Opened from a listing ("Try the buyer chat"): start a chat about that upload, in a pack that sells uploads.
  const startedFor = useRef(null);
  useEffect(() => {
    if (!listing || !packs.length || startedFor.current === listing.nonce) return;
    startedFor.current = listing.nonce;
    const pack = packs.find((p) => p.include_listings);
    if (!pack) return setError("No product pack sells uploaded listings. Set \"include_listings\": true in a pack under server/product_packs.");
    setPackId(pack.id);
    setSource("live");
    begin(pack.id, listing.id, "live", true); // the seller trying their own listing: not a real buyer
  }, [listing, packs]); // eslint-disable-line react-hooks/exhaustive-deps

  async function begin(pack = packId, listingId = null, src = source, preview = false) {
    setError("");
    try {
      const s = await api.chatStart(pack, listingId, src, preview);
      setChat({ id: s.session_id, source: s.source, persona: s.persona, business: s.business, messages: [{ role: "assistant", content: s.opening }], meta: null });
      refreshChats();
    } catch (e) {
      setError(e.message);
    }
  }

  async function open(id) {
    setError("");
    try {
      const s = await api.chatGet(id);
      setPackId(s.pack_id);
      if (SOURCE_LABEL[s.state.source]) setSource(s.state.source);
      setChat({
        id: s.id,
        source: s.state.source,
        persona: s.persona,
        business: s.business,
        messages: s.messages.map((m) => ({ role: m.role, content: m.content })),
        meta: { language: s.state.language, script: s.state.script, stage: s.state.stage, handoff: s.state.handoff, lead: s.state.lead },
      });
    } catch (e) {
      setError(e.message);
    }
  }

  async function send(e) {
    e.preventDefault();
    const message = text.trim();
    if (!message || busy) return;
    setError("");
    setText("");
    setBusy(true);
    setChat((c) => ({ ...c, messages: [...c.messages, { role: "user", content: message }] }));
    try {
      const r = await api.chatSend(chat.id, message);
      setChat((c) => ({
        ...c,
        messages: [...c.messages, { role: "assistant", content: r.reply, products: r.products, gallery: r.gallery }],
        meta: { language: r.language, script: r.script, stage: r.stage, handoff: r.handoff, lead: r.lead },
      }));
      refreshChats();
    } catch (err) {
      setError(err.message);
      setText(message); // let them resend
      setChat((c) => ({ ...c, messages: c.messages.slice(0, -1) }));
    } finally {
      setBusy(false);
    }
  }

  const meta = chat?.meta;
  const selected = packs.find((p) => p.id === packId)?.sources.find((s) => s.source === source);

  return (
    <div className="chat-layout">
      <aside className="chat-list">
        <h3>Chat about</h3>
        <select value={`${packId}:${source}`} onChange={(e) => { const [p, s] = e.target.value.split(":"); setPackId(p); setSource(s); }}>
          {packs.flatMap((p) =>
            p.sources.map((s) => (
              <option key={`${p.id}:${s.source}`} value={`${p.id}:${s.source}`}>
                {s.label} - {p.label} ({s.products})
              </option>
            )),
          )}
        </select>
        <button className="btn primary full" style={{ marginTop: 8 }} disabled={!packId || selected?.products === 0} onClick={() => begin()}>+ New chat</button>
        {chat && SOURCE_LABEL[chat.source] && chat.source !== source && (
          <p className="muted small">The open chat is about {SOURCE_LABEL[chat.source]}. Press <strong>+ New chat</strong> to chat about {SOURCE_LABEL[source]}.</p>
        )}
        {selected?.products === 0 && <p className="muted small">No confirmed live listings yet. Upload and confirm a listing first.</p>}

        <h3>Conversations <span className="count">{chats.length}</span></h3>
        {chats.length === 0 && <p className="muted small">None yet.</p>}
        {chats.map((c) => (
          <button key={c.id} className={`row chat-row ${chat?.id === c.id ? "active" : ""}`} onClick={() => open(c.id)}>
            <span className="row-text">
              <span className="row-title">{c.lead.name || c.last_customer_message || "New chat"}</span>
              <span className="muted small">
                {c.lead.phone ? `${c.lead.phone} · ` : ""}{c.stage}{c.language ? ` · ${LANG[c.language]}` : ""}
                {c.handoff && <span className="pill warn small-pill">wants a person</span>}
                {c.seller_alerts?.length > 0 && <span className="pill warn small-pill">close offer {rupees(c.seller_alerts[0].offer)}</span>}
              </span>
            </span>
          </button>
        ))}
      </aside>

      <section className="chat-main">
        {!chat ? (
          <div className="card">
            <h2>Sales chat</h2>
            <p className="muted">
              Pick a product pack and start a chat. The agent sells only what is in the pack, replies in the language and
              script you write in (English, Hindi, Gujarati, Hinglish, Gujlish), and quotes only real prices.
            </p>
            <p className="muted small">Try: "kem cho, mane gadi joiye chhe" · "मुझे स्कूटर चाहिए" · "મને લેપટોપ જોઈએ છે"</p>
            {error && <div className="alert bad">{error}</div>}
          </div>
        ) : (
          <>
            <div className="chat-head">
              <strong>{chat.persona?.name}</strong> <span className="muted">· {chat.business}</span>
              {SOURCE_LABEL[chat.source] && <span className={`pill ${chat.source === "live" ? "conf-high" : ""}`} style={{ textTransform: "capitalize" }}>{SOURCE_LABEL[chat.source]}</span>}
              {meta?.language && <span className="pill">{LANG[meta.language]} · {SCRIPT[meta.script]}</span>}
              {meta?.stage && <span className="pill">{meta.stage}</span>}
              {meta?.handoff && <span className="pill warn">wants a person</span>}
              {meta?.lead?.phone && <span className="pill conf-high">lead: {meta.lead.name || "?"} · {meta.lead.phone}{meta.lead.visit_time ? ` · ${meta.lead.visit_time}` : ""}</span>}
            </div>

            <div className="chat-scroll">
              {chat.messages.map((m, i) => (
                <div key={i} className={`bubble-row ${m.role}`}>
                  <div className={`bubble ${m.role}`}>{m.content}</div>
                  {m.gallery && <PhotoCarousel title={m.gallery.name} subtitle={rupees(m.gallery.price)} images={m.gallery.images} />}
                  {m.products?.length > 0 && (
                    <div className="cards">
                      {m.products.map((p) => (
                        <div key={p.id} className={`pcard ${p.status !== "available" ? "dim" : ""}`}>
                          {p.image && <img src={p.image} alt="" />}
                          <div className="pcard-name">{p.name}</div>
                          <div>
                            {p.agreed_price ? <><s className="muted">{rupees(p.price)}</s> <strong>{rupees(p.agreed_price)}</strong></> : <strong>{rupees(p.price)}</strong>}
                            {p.status !== "available" && <span className="pill bad small-pill">{p.status}</span>}
                          </div>
                          {p.condition && <div className="muted small">{p.condition}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {busy && <div className="bubble-row assistant"><div className="bubble assistant typing">{chat.persona?.name} is typing…</div></div>}
              <div ref={end} />
            </div>

            {error && <div className="alert bad">{error}</div>}
            <form className="chat-input" onSubmit={send}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message in any language…" maxLength={1000} autoFocus />
              <button className="btn primary" disabled={busy || !text.trim()}>Send</button>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
