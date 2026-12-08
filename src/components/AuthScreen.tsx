import { useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useSocial } from "../SocialProvider";

type Mode = "signin" | "signup";

export default function AuthScreen() {
  const { signIn, signUp, skip, configured } = useSocial();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (mode === "signin") {
        await signIn(email.trim(), password);
      } else {
        const name = displayName.trim();
        if (name.length < 2) {
          throw new Error("Pick a display name with at least 2 characters.");
        }
        const { needsConfirm } = await signUp(email.trim(), password, name);
        if (needsConfirm) {
          setNotice(
            "Account created. Check your email to confirm it, then sign in here."
          );
          setMode("signin");
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-dragzone" data-tauri-drag-region />
      <div className="auth-window-controls">
        <button
          type="button"
          className="titlebar-btn"
          onClick={() => void invoke("window_minimize")}
          aria-label="Minimize"
          title="Minimize"
        >
          <svg width="12" height="12" viewBox="0 0 12 12">
            <rect x="2" y="5.5" width="8" height="1" fill="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          className="titlebar-btn"
          onClick={() => void invoke("window_toggle_maximize")}
          aria-label="Maximize"
          title="Maximize"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <rect
              x="2.2"
              y="2.2"
              width="7.6"
              height="7.6"
              stroke="currentColor"
              strokeWidth="1.1"
            />
          </svg>
        </button>
        <button
          type="button"
          className="titlebar-btn titlebar-btn--close"
          onClick={() => void invoke("window_close")}
          aria-label="Close"
          title="Close"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          >
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
          </svg>
        </button>
      </div>
      <div className="auth-aurora" aria-hidden="true" />

      <div className="auth-card">
        <div className="auth-brand">
          <svg viewBox="0 0 32 32" className="auth-mark" aria-hidden="true">
            <path
              d="M4 26 L14 6 L18 6 L11 20 L20 20 L26 26 Z"
              fill="currentColor"
              opacity="0.92"
            />
            <path d="M17 6 L26 6 L21.5 14 Z" fill="currentColor" opacity="0.55" />
          </svg>
          <div>
            <span className="auth-wordmark">KESTREL</span>
            <span className="auth-tagline">Play together, quietly</span>
          </div>
        </div>

        <h1 className="auth-title">
          {mode === "signin" ? "Welcome back" : "Create your account"}
        </h1>
        <p className="auth-sub">
          {mode === "signin"
            ? "Sign in to see what your friends are playing and what they just unlocked."
            : "One account per player. Then swap friend codes and you are connected."}
        </p>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signin"}
            className={`auth-tab ${mode === "signin" ? "active" : ""}`}
            onClick={() => {
              setMode("signin");
              setError(null);
              setNotice(null);
            }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signup"}
            className={`auth-tab ${mode === "signup" ? "active" : ""}`}
            onClick={() => {
              setMode("signup");
              setError(null);
              setNotice(null);
            }}
          >
            Create account
          </button>
        </div>

        {!configured && (
          <p className="auth-error">
            This build has no Supabase project configured, so accounts are
            unavailable. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.
          </p>
        )}

        <form className="auth-form" onSubmit={submit}>
          {mode === "signup" && (
            <label className="auth-field">
              <span>Display name</span>
              <input
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                maxLength={32}
                placeholder="What your friends will see"
                autoComplete="nickname"
                required
              />
            </label>
          )}

          <label className="auth-field">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              required
            />
          </label>

          <label className="auth-field">
            <span>Password</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={mode === "signup" ? "At least 6 characters" : "Your password"}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              minLength={6}
              required
            />
          </label>

          {error && <p className="auth-error">{error}</p>}
          {notice && <p className="auth-notice">{notice}</p>}

          <button type="submit" className="btn primary auth-submit" disabled={busy || !configured}>
            {busy
              ? "One moment…"
              : mode === "signin"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>

        <p className="auth-privacy">
          Only your display name, the games you play and unlocked achievements are
          shared — never your files, folders or playtime totals.
        </p>

        <button type="button" className="auth-skip" onClick={skip}>
          Continue without an account
        </button>
      </div>
    </div>
  );
}
