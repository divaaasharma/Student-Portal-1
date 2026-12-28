import React, { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import AuthShell from "../components/AuthShell";
import { isCaptchaRequired, LoginCaptcha } from "../components/LoginCaptcha";
import PasswordField from "../components/PasswordField";
import { useAuth } from "../contexts/AuthContext";

const fieldClass =
  "mt-1.5 w-full rounded-xl border border-[var(--sp-line)] bg-[var(--sp-bg)] px-3 py-2.5 text-sm text-[var(--sp-ink)] outline-none transition placeholder:text-[var(--sp-ink-soft)]/60 focus:border-[var(--sp-action)] focus:ring-2 focus:ring-[var(--sp-action)]/25";

export default function LoginPage() {
  const { login, isAuthenticated, loading } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [captchaNeeded, setCaptchaNeeded] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");

  if (!loading && isAuthenticated) {
    return <Navigate to="/student" replace />;
  }

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login({
        email: email.trim(),
        password,
        captcha_token: captchaToken || undefined,
      });
      navigate("/student", { replace: true });
    } catch (err) {
      if (isCaptchaRequired(err)) {
        setCaptchaNeeded(true);
        setCaptchaToken("");
        setError("Complete the security check below, then sign in again.");
        return;
      }
      const detail =
        err && typeof err === "object" && "response" in err
          ? (err as { response?: { data?: { detail?: string } } }).response?.data?.detail
          : null;
      const message =
        detail === "captcha_required"
          ? "Complete the security check below, then sign in again."
          : typeof detail === "string"
            ? detail
            : err instanceof Error
              ? err.message
              : "Login failed.";
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Sign in"
      subtitle="Use your student account to open the academic workspace."
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <label className="block text-sm font-medium text-[var(--sp-ink)]" htmlFor="login-email">
          Email
          <input
            id="login-email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={fieldClass}
          />
        </label>

        <PasswordField
          id="login-password"
          label="Password"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
        />

        {error && (
          <p
            className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-200"
            role="alert"
          >
            {error}
          </p>
        )}

        {captchaNeeded && <LoginCaptcha onToken={setCaptchaToken} />}

        <button
          type="submit"
          disabled={submitting || (captchaNeeded && !captchaToken)}
          className="w-full rounded-xl bg-[var(--sp-action)] px-4 py-2.5 text-sm font-semibold text-[var(--sp-action-ink)] transition hover:brightness-110 disabled:opacity-60"
        >
          {submitting ? "Signing in…" : "Sign in"}
        </button>

        <p className="text-center text-sm text-[var(--sp-ink-soft)]">
          New here?{" "}
          <Link to="/register" className="font-semibold text-[var(--sp-action)] hover:underline">
            Create an account
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
