import { useState } from "react";
import { api } from "../api.js";
import Icon from "./Icon.jsx";

/** One page for both: the way in for returning sellers, and a short form for new ones. */
export default function AuthPage({ onSignedIn }) {
  const [mode, setMode] = useState("login"); // login | signup
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState({});

  const signup = mode === "signup";
  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setFields((f) => ({ ...f, [k]: undefined }));
  };

  function switchMode(next) {
    setMode(next);
    setError("");
    setFields({});
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setFields({});
    try {
      const { user } = signup ? await api.signup(form) : await api.login({ email: form.email, password: form.password });
      onSignedIn(user);
    } catch (err) {
      if (err.fields && Object.keys(err.fields).length) setFields(err.fields);
      else setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main className="auth">
      <div className="auth-box">
        <div className="brand brand-lg">
          <span className="brand-mark" aria-hidden="true" />
          Terra
        </div>
        <h1 className="auth-title">{signup ? "Create your seller account" : "Sign in to Terra"}</h1>
        <p className="auth-sub">{signup ? "Your listings and the buyers who ask about them, in one place." : "Pick up where you left off."}</p>

        <form className="auth-form" onSubmit={submit} noValidate>
          {signup && (
            <Field id="name" label="Your name" error={fields.name}>
              <input id="name" value={form.name} onChange={set("name")} autoComplete="name" required autoFocus aria-invalid={!!fields.name} aria-describedby={fields.name ? "name-err" : undefined} />
            </Field>
          )}
          <Field id="email" label="Email" error={fields.email}>
            <input id="email" type="email" value={form.email} onChange={set("email")} autoComplete="email" inputMode="email" required autoFocus={!signup} aria-invalid={!!fields.email} aria-describedby={fields.email ? "email-err" : undefined} />
          </Field>
          <Field id="password" label="Password" error={fields.password} hint={signup ? "At least 8 characters." : null}>
            <span className="input-wrap">
              <input
                id="password"
                type={show ? "text" : "password"}
                value={form.password}
                onChange={set("password")}
                autoComplete={signup ? "new-password" : "current-password"}
                required
                aria-invalid={!!fields.password}
                aria-describedby={fields.password ? "password-err" : signup ? "password-hint" : undefined}
              />
              <button type="button" className="input-action" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}>
                <Icon name={show ? "eyeOff" : "eye"} size={17} />
              </button>
            </span>
          </Field>

          {error && <div className="alert bad" role="alert">{error}</div>}

          <button className="btn primary full lg" disabled={busy}>
            {busy ? (signup ? "Creating account…" : "Signing in…") : signup ? "Create account" : "Sign in"}
          </button>
        </form>

        <p className="auth-switch">
          {signup ? "Already have an account?" : "New to Terra?"}{" "}
          <button type="button" className="link-btn" onClick={() => switchMode(signup ? "login" : "signup")}>
            {signup ? "Sign in" : "Create an account"}
          </button>
        </p>
      </div>
    </main>
  );
}

function Field({ id, label, error, hint, children }) {
  return (
    <div className={`field${error ? " has-error" : ""}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <span className="field-msg err" id={`${id}-err`}>{error}</span> : hint ? <span className="field-msg" id={`${id}-hint`}>{hint}</span> : null}
    </div>
  );
}
