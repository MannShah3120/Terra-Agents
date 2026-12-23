import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import Icon from "./Icon.jsx";

// Which AI model the server uses: Gemini, Fortifai or Claude, and the model within each. Picking one switches the
// running server for everyone until it restarts (the .env value is what it starts with).
export default function ModelPicker() {
  const [state, setState] = useState(null); // { switching, active: "gemini:model", providers: [...] }
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef(null);

  useEffect(() => { api.llm().then(setState).catch(() => setState(null)); }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  if (!state) return null;
  const current = state.providers.find((p) => p.active);

  async function pick(provider, model) {
    setBusy(true);
    setError("");
    try {
      setState(await api.setLlm(provider.id, model));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="model-picker" ref={box}>
      <button type="button" className="btn ghost sm model-btn" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)} title={`AI model: ${state.active}`}>
        <Icon name="sparkles" size={15} />
        <span className="hide-sm model-name">{current ? `${current.label} · ${current.model}` : state.active}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div className="model-pop" role="dialog" aria-label="Choose the AI model">
          <p className="model-pop-head">AI model {!state.switching && <span className="muted small">(locked by the server)</span>}</p>
          {state.providers.map((p) => (
            <fieldset key={p.id} className="model-group" disabled={busy || !state.switching || !p.configured}>
              <legend>{p.label}{!p.configured && <span className="muted small"> · needs {p.key_hint}</span>}</legend>
              {p.models.map((m) => {
                const on = p.active && p.model === m.id;
                return (
                  <button key={m.id} type="button" className={`model-opt${on ? " on" : ""}`} aria-pressed={on} onClick={() => !on && pick(p, m.id)}>
                    <span className="model-opt-check">{on && <Icon name="check" size={14} />}</span>
                    <span className="model-opt-text"><span className="model-opt-id">{m.id}</span><span className="muted small">{m.note}</span></span>
                  </button>
                );
              })}
            </fieldset>
          ))}
          {error && <p className="model-err" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
