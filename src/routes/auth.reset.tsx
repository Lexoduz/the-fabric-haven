import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/auth/reset")({
  validateSearch: z.object({
    email: z.string().optional().catch(undefined),
    recovery: z.string().optional().catch(undefined),
    error: z.string().optional().catch(undefined),
    error_code: z.string().optional().catch(undefined),
    error_description: z.string().optional().catch(undefined),
  }),
  head: () => ({
    meta: [
      { title: "Reset password — Fabrico" },
      { name: "description", content: "Set a new password for your Fabrico account." },
    ],
  }),
  component: ResetPasswordPage,
});

/**
 * Map recovery-callback error parameters to a safe, customer-friendly message.
 * Never surface raw error codes/descriptions to customers.
 */
function friendlyRecoveryError(
  errorCode?: string | null,
  error?: string | null,
  errorDescription?: string | null,
): string | null {
  if (!errorCode && !error && !errorDescription) return null;
  const combined = `${errorCode ?? ""} ${error ?? ""} ${errorDescription ?? ""}`.toLowerCase();
  if (combined.includes("otp_expired") || combined.includes("expired")) {
    return "This password reset link has expired. Please request a new one below.";
  }
  if (
    combined.includes("access_denied") ||
    combined.includes("invalid") ||
    combined.includes("used") ||
    combined.includes("not found") ||
    combined.includes("hash")
  ) {
    return "This password reset link is invalid or has already been used. Please request a new one below.";
  }
  return "We couldn't open this password reset link. It may have expired or been used already. Please request a new one below.";
}

function ResetPasswordPage() {
  const nav = useNavigate();
  const {
    email: emailFromSearch,
    recovery,
    error,
    error_code,
    error_description,
  } = Route.useSearch();
  const initialError = friendlyRecoveryError(error_code, error, error_description);
  // Root's PASSWORD_RECOVERY handler navigates here with ?recovery=1 when the
  // callback landed elsewhere (e.g. Site URL fallback) — treat it as a signal.
  const hasRecoverySignal = recovery === "1";

  const [phase, setPhase] = useState<"checking" | "ready" | "failed">(
    initialError ? "failed" : "checking",
  );
  const [linkError, setLinkError] = useState<string | null>(initialError);
  const [accountEmail, setAccountEmail] = useState<string | null>(emailFromSearch ?? null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [reqEmail, setReqEmail] = useState(emailFromSearch ?? "");
  const [reqBusy, setReqBusy] = useState(false);
  const [reqSent, setReqSent] = useState(false);

  // Wait for the Supabase recovery callback to establish a recovery session:
  // listen for PASSWORD_RECOVERY and also check the current session directly.
  // URL hash is read before touching the Supabase client, since first client
  // access creates it (and it then cleans recovery params from the URL).
  useEffect(() => {
    if (initialError) return; // Callback already failed — no session will exist.
    let mounted = true;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    let hashError: string | null = null;
    let hasUrlSignal = false;
    try {
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      hashError = friendlyRecoveryError(
        hashParams.get("error_code"),
        hashParams.get("error"),
        hashParams.get("error_description"),
      );
      hasUrlSignal =
        hashParams.get("type") === "recovery" ||
        hashParams.has("access_token") ||
        hashParams.has("refresh_token");
    } catch {
      // Malformed hash — treat as no signal; the session check below decides.
    }
    if (hashError) {
      setLinkError(hashError);
      setPhase("failed");
      return;
    }

    const markReady = (email?: string | null) => {
      if (!mounted) return;
      if (email) setAccountEmail(email);
      setLinkError(null);
      setPhase("ready");
    };

    // Subscribe first so PASSWORD_RECOVERY is delivered even if the client
    // finishes processing the recovery URL while getSession() is in flight.
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      if (event === "PASSWORD_RECOVERY" && session) {
        markReady(session.user?.email ?? null);
      }
    });

    void supabase.auth.getSession().then(({ data: sessionData, error: sessionError }) => {
      if (!mounted) return;
      const session = sessionError ? null : sessionData.session;
      if (session) {
        // With a URL recovery signal the session is a recovery session.
        // Without one, allow a brief window for a pending PASSWORD_RECOVERY
        // event (e.g. session stored moments earlier), then fail closed.
        if (hasUrlSignal || hasRecoverySignal) {
          markReady(session.user?.email ?? null);
          return;
        }
        settleTimer = setTimeout(() => {
          if (!mounted) return;
          setPhase((p) => (p === "ready" ? p : "failed"));
          setLinkError(
            (e) =>
              e ??
              "We couldn't confirm a valid password reset session. The link may have expired or been used already. Please request a new one below.",
          );
        }, 750);
        return;
      }
      // No recovery session available after initialization completed.
      setPhase("failed");
      setLinkError(
        "This password reset link is invalid or has expired. Please request a new one below.",
      );
    });

    return () => {
      mounted = false;
      if (settleTimer) clearTimeout(settleTimer);
      data.subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) {
      toast.error("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      toast.error("Passwords do not match.");
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      // Re-check that a valid recovery session exists before updating.
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        setPhase("failed");
        setLinkError(
          "Your password reset session is no longer valid. Please request a new reset link.",
        );
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      toast.success("Password updated. Please sign in with your new password.");
      try {
        await supabase.auth.signOut();
      } catch {
        // Best-effort sign-out; navigation must not be blocked.
      }
      nav({ to: "/auth", replace: true });
    } catch (err) {
      toast.error((err as Error).message || "Unable to update password. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function requestReset(e: React.FormEvent) {
    e.preventDefault();
    if (reqBusy) return;
    const trimmed = reqEmail.trim();
    if (!trimmed) {
      toast.error("Please enter your email address.");
      return;
    }
    setReqBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(trimmed, {
        redirectTo: `${window.location.origin}/auth/reset`,
      });
      if (error) throw error;
      setReqSent(true);
      toast.success("If an account exists for this email, a password reset link has been sent.");
    } catch (err) {
      toast.error((err as Error).message || "Unable to send the reset link. Please try again.");
    } finally {
      setReqBusy(false);
    }
  }

  const field =
    "w-full rounded-2xl bg-card px-4 py-3.5 text-sm shadow-soft outline-none ring-primary focus:ring-2";

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-md items-center px-5 py-10">
      <div className="w-full animate-rise">
        <h1 className="text-3xl font-extrabold">Reset your password</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {phase === "ready"
            ? "Choose a new password for your account."
            : phase === "checking"
              ? "Checking your password reset link…"
              : "We couldn't open that password reset link."}
        </p>

        {phase === "checking" ? (
          <div className="mt-6 rounded-3xl bg-card p-6 shadow-soft">
            <p className="text-sm text-muted-foreground">Checking your password reset link…</p>
          </div>
        ) : phase === "failed" ? (
          <div className="mt-6 rounded-3xl bg-card p-6 shadow-soft">
            <p className="text-sm text-muted-foreground">
              {linkError ??
                "This password reset link is invalid or has expired. Please request a new one below."}
            </p>
            {reqSent ? (
              <p className="mt-4 rounded-2xl bg-accent p-4 text-sm text-accent-foreground">
                If an account exists for this email, we sent a new password reset link. Open it to
                choose a new password.
              </p>
            ) : (
              <form onSubmit={requestReset} className="mt-4 space-y-3">
                <input
                  className={field}
                  type="email"
                  placeholder="Email address"
                  value={reqEmail}
                  onChange={(e) => setReqEmail(e.target.value)}
                  autoComplete="email"
                  required
                />
                <button
                  disabled={reqBusy}
                  className="w-full rounded-full bg-primary py-3.5 font-bold text-primary-foreground shadow-lift transition-transform active:scale-95 disabled:opacity-60"
                >
                  {reqBusy ? "Please wait…" : "Send reset link"}
                </button>
              </form>
            )}
            <Link to="/auth" className="mt-4 inline-block text-sm font-bold text-primary underline">
              Back to sign in
            </Link>
          </div>
        ) : (
          <form onSubmit={submitPassword} className="mt-6 space-y-3">
            {accountEmail ? (
              <p className="text-sm text-muted-foreground">
                Resetting password for{" "}
                <span className="font-semibold text-foreground">{accountEmail}</span>
              </p>
            ) : null}
            <input
              className={field}
              type="password"
              placeholder="New password"
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              required
            />
            <input
              className={field}
              type="password"
              placeholder="Confirm new password"
              minLength={8}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              required
            />
            <button
              disabled={saving}
              className="w-full rounded-full bg-primary py-3.5 font-bold text-primary-foreground shadow-lift transition-transform active:scale-95 disabled:opacity-60"
            >
              {saving ? "Please wait…" : "Update password"}
            </button>
            <Link to="/auth" className="block text-center text-sm font-bold text-primary underline">
              Back to sign in
            </Link>
          </form>
        )}
      </div>
    </div>
  );
}
