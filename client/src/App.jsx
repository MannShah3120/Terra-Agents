import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import UploadForm from "./components/UploadForm.jsx";
import ListingView from "./components/ListingView.jsx";
import Sidebar from "./components/Sidebar.jsx";
import ChatView from "./components/ChatView.jsx";

export default function App() {
  const [selectedId, setSelectedId] = useState(null);
  const [listings, setListings] = useState([]);
  const [health, setHealth] = useState(null);
  const [view, setView] = useState("listings"); // listings | chat
  const [chatListing, setChatListing] = useState(null); // { id, nonce }: open a buyer chat about this upload

  const refresh = useCallback(() => api.listings().then(setListings).catch(() => {}), []);

  useEffect(() => {
    refresh();
    api.health().then(setHealth).catch(() => setHealth({ ok: false }));
  }, [refresh]);

  return (
    <div className="app">
      <header className="topbar">
        <h1>Terra Agent</h1>
        <nav className="tabs nav">
          <button className={view === "listings" ? "active" : ""} onClick={() => setView("listings")}>Listings</button>
          <button className={view === "chat" ? "active" : ""} onClick={() => { setChatListing(null); setView("chat"); }}>Sales chat</button>
        </nav>
        <span className="muted">{view === "chat" ? "Chat with the sales agent in English, Hindi or Gujarati" : "Upload photos, get structured details and a ready listing"}</span>
        {health?.mock && <span className="pill warn">MOCK MODE - fake data, no AI calls</span>}
        {health && !health.ok && <span className="pill bad">Server not reachable</span>}
      </header>
      {view === "chat" ? (
        <ChatView listing={chatListing} />
      ) : (
      <div className="layout">
        <Sidebar listings={listings} selectedId={selectedId} onSelect={setSelectedId} onNew={() => setSelectedId(null)} />
        <main className="main">
          {selectedId ? (
            <ListingView key={selectedId} id={selectedId} onChanged={refresh} onChat={(id) => { setChatListing({ id, nonce: Date.now() }); setView("chat"); }} />
          ) : (
            <UploadForm
              onCreated={(id) => {
                setSelectedId(id);
                refresh();
              }}
            />
          )}
        </main>
      </div>
      )}
    </div>
  );
}
