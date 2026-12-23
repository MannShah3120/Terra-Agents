import { useEffect, useState } from "react";
import { UNAUTHORIZED, api } from "./api.js";
import { go, useRoute } from "./lib.js";
import AuthPage from "./components/AuthPage.jsx";
import ChatView from "./components/ChatView.jsx";
import Home from "./components/Home.jsx";
import Icon from "./components/Icon.jsx";
import ListingPage from "./components/ListingPage.jsx";
import Market from "./components/Market.jsx";
import MyChats from "./components/MyChats.jsx";
import Product from "./components/Product.jsx";
import Inbox from "./components/Inbox.jsx";
import ModelPicker from "./components/ModelPicker.jsx";
import MyListings from "./components/MyListings.jsx";
import UploadForm from "./components/UploadForm.jsx";

export default function App() {
  const [user, setUser] = useState(undefined); // undefined = still finding out, null = signed out
  const [health, setHealth] = useState(null);

  useEffect(() => {
    api.me().then((r) => setUser(r.user)).catch(() => setUser(null));
    api.health().then(setHealth).catch(() => setHealth({ ok: false }));
    // any call that comes back 401 means the login ran out
    const out = () => setUser(null);
    window.addEventListener(UNAUTHORIZED, out);
    return () => window.removeEventListener(UNAUTHORIZED, out);
  }, []);

  if (user === undefined) return <div className="boot" role="status" aria-label="Loading" />;
  if (user === null) return <AuthPage onSignedIn={(u) => { window.location.hash = "/"; setUser(u); }} />;
  return <Shell user={user} health={health} onSignedOut={() => { window.location.hash = "/"; setUser(null); }} />;
}

function Shell({ user, health, onSignedOut }) {
  const [area, id, section] = useRoute();

  async function signOut() {
    await api.logout().catch(() => {});
    onSignedOut();
  }

  // One account does both: the first group is what you buy, the second what you sell.
  const nav = [
    ["Buy", [["browse", "Browse", "search"], ["chats", "My chats", "message"]]],
    ["Sell", [["listings", "My listings", "package"], ["buyers", "Buyers", "inbox"]]],
  ];

  let page;
  if (!area) page = <Home user={user} />;
  else if (area === "listings" && !id) page = <MyListings />;
  else if (area === "listings" && id === "new") page = <div className="page narrow"><UploadForm onCreated={(newId) => go(`/listings/${newId}`)} /></div>;
  else if (area === "listings") page = <ListingPage key={`${id}-${section === "manage"}`} id={id} section={section} onPreview={(listingId) => go(`/preview/${listingId}`)} />;
  else if (area === "browse") page = id ? <Product key={id} id={id} /> : <Market />;
  else if (area === "chats") page = <MyChats id={id} />;
  else if (area === "buyers") page = <Inbox id={id} mode={section} />;
  else if (area === "preview" && id) page = (
    <div className="preview">
      <div className="preview-bar">
        <a className="back" href={`#/listings/${id}`}><Icon name="arrowLeft" size={16} /> Back to listing</a>
        <span className="muted small">You're chatting the way a buyer would. Chats started here are not counted as buyers.</span>
      </div>
      <ChatView listing={{ id, nonce: id }} />
    </div>
  );
  else page = <Home user={user} />;

  return (
    <div className="app">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>Skip to content</a>
      <header className="topbar">
        <a className="brand" href="#/" aria-label="Terra home">
          <span className="brand-mark" aria-hidden="true" />
          Terra
        </a>
        <nav className="main-nav" aria-label="Main">
          {nav.map(([group, links]) => (
            <div key={group} className="nav-group" role="group" aria-label={group === "Buy" ? "Buying" : "Selling"}>
              <span className="nav-label" aria-hidden="true">{group}</span>
              {links.map(([key, label, icon]) => (
                <a key={key} href={`#/${key}`} aria-current={area === key || (area === "preview" && key === "listings") ? "page" : undefined}>
                  <Icon name={icon} size={16} /> {label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="topbar-end">
          {health?.mock && <span className="pill warn">Mock mode</span>}
          {health && !health.ok && <span className="pill bad">Server not reachable</span>}
          <ModelPicker />
          <span className="who-am-i" title={user.email}>{user.name}</span>
          <button type="button" className="btn ghost sm" onClick={signOut} aria-label="Sign out">
            <Icon name="logout" size={15} /> <span className="hide-sm">Sign out</span>
          </button>
        </div>
      </header>
      <div id="main" tabIndex={-1}>{page}</div>
    </div>
  );
}
