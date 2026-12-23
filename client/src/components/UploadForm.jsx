import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import Icon from "./Icon.jsx";

const MAX = 12;

export default function UploadForm({ onCreated }) {
  const [files, setFiles] = useState([]);
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState("");
  const [notes, setNotes] = useState("");
  const [city, setCity] = useState("");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const input = useRef();

  useEffect(() => {
    api.categories().then(setCategories).catch(() => {});
  }, []);

  // preview URLs, revoked on change
  const [previews, setPreviews] = useState([]);
  useEffect(() => {
    const urls = files.map((f) => URL.createObjectURL(f));
    setPreviews(urls);
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, [files]);

  function add(list) {
    const ok = [...list].filter((f) => ["image/jpeg", "image/png", "image/webp"].includes(f.type));
    if (ok.length < list.length) setError("Only JPEG, PNG or WebP images are supported.");
    else setError("");
    setFiles((prev) => [...prev, ...ok].slice(0, MAX));
  }

  async function submit(e) {
    e.preventDefault();
    if (!files.length) return setError("Add at least one photo.");
    setBusy(true);
    setError("");
    try {
      const fd = new FormData();
      files.forEach((f) => fd.append("images", f));
      fd.append("notes", notes);
      fd.append("city", city);
      fd.append("asking_price", price);
      fd.append("category", category);
      const { id } = await api.create(fd);
      onCreated(id);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form className="card upload" onSubmit={submit}>
      <a className="back" href="#/listings"><Icon name="arrowLeft" size={16} /> My listings</a>
      <h2>New listing</h2>
      <p className="muted">
        Add several angles: full item, close-ups, labels, and for vehicles the odometer, number plate and any damage. More photos means fewer questions later.
      </p>

      <div
        className={`drop ${drag ? "over" : ""}`}
        role="button"
        tabIndex={0}
        aria-label="Add photos"
        onClick={() => input.current.click()}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.current.click(); } }}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
      >
        <strong>Drop photos here</strong> or click to browse
        <div className="muted small">{files.length}/{MAX} photos</div>
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
      </div>

      {files.length > 0 && (
        <div className="thumbs">
          {previews.map((src, i) => (
            <div className="thumb" key={src}>
              <img src={src} alt={`Photo ${i + 1}`} />
              <span className="idx">{i + 1}</span>
              <button type="button" className="x" aria-label={`Remove photo ${i + 1}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Icon name="x" size={13} /></button>
            </div>
          ))}
        </div>
      )}

      <div className="grid2">
        <label>
          Category
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Auto-detect</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label>
          City / area
          <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Pune" />
        </label>
        <label>
          Asking price (optional)
          <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="e.g. 350000" inputMode="numeric" />
        </label>
      </div>

      <label>
        Anything the photos can't show (optional)
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Second owner, service history at authorised centre, new battery last year…" />
      </label>

      {error && <div className="alert bad">{error}</div>}
      <button className="btn primary" disabled={busy}>{busy ? "Uploading…" : "Analyse photos & create listing"}</button>
    </form>
  );
}
