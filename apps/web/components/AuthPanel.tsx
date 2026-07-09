"use client";

import { signIn } from "next-auth/react";
import { useWorkspace } from "./WorkspaceProvider";

export function AuthPanel() {
  const {
    sessionStatus,
    authMode, setAuthMode,
    authEmail, setAuthEmail,
    authPassword, setAuthPassword,
    authName, setAuthName,
    authError,
    submitPasswordAuth,
    configuredOAuthProviders,
  } = useWorkspace();

  if (sessionStatus === "loading") {
    return (
      <main className="app-shell auth-shell">
        <section className="auth-panel">
          <div>
            <p className="eyebrow">CORTEX AI</p>
            <h1>Loading session</h1>
          </div>
          <p style={{ color: "#8496ad", fontSize: 14 }}>Checking your sign-in state.</p>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell auth-shell">
      <section className="auth-panel">
        <div>
          <p className="eyebrow">CORTEX AI</p>
          <h1>Sign in</h1>
        </div>

        {authError ? (
          <div className="error-banner">{authError}</div>
        ) : null}

        {configuredOAuthProviders.length > 0 ? (
          <div className="social-grid">
            {configuredOAuthProviders.map((provider) => (
              <button
                className="secondary-button"
                key={provider.id}
                onClick={() => void signIn(provider.id, { callbackUrl: "/" })}
                type="button"
              >
                Continue with {provider.label}
              </button>
            ))}
          </div>
        ) : null}

        <form
          className="email-auth-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPasswordAuth();
          }}
        >
          <div className="segmented-control">
            <button
              className={authMode === "sign-in" ? "segment active-segment" : "segment"}
              onClick={() => setAuthMode("sign-in")}
              type="button"
            >
              Sign in
            </button>
            <button
              className={authMode === "sign-up" ? "segment active-segment" : "segment"}
              onClick={() => setAuthMode("sign-up")}
              type="button"
            >
              Create account
            </button>
          </div>

          {authMode === "sign-up" ? (
            <label>
              Name
              <input value={authName} onChange={(e) => setAuthName(e.target.value)} />
            </label>
          ) : null}

          <label>
            Email
            <input
              autoComplete="email"
              type="email"
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
            />
          </label>

          <label>
            Password
            <input
              autoComplete={authMode === "sign-in" ? "current-password" : "new-password"}
              type="password"
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
            />
          </label>

          <button className="primary-button full-width" type="submit">
            {authMode === "sign-in" ? "Sign in with email" : "Create email account"}
          </button>
        </form>
      </section>
    </main>
  );
}
