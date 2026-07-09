"use client";

import { signOut } from "next-auth/react";
import { useWorkspace } from "./WorkspaceProvider";

export function TopBar() {
  const {
    session,
    run,
    runId,
    events,
    runStatusTone,
    eventStreamStatus,
  } = useWorkspace();

  return (
    <section className="top-bar">
      <div>
        <p className="eyebrow">CORTEX AI</p>
      </div>
      <div className="run-summary">
        <span>{(session?.user as { primaryEmail?: string })?.primaryEmail ?? session?.user?.email}</span>
        <span className={`status-pill ${runStatusTone}`}>{run?.status ?? "NO_RUN"}</span>
        <span>{runId ?? "No active run"}</span>
        <span>Events {events.length}</span>
        <span>{eventStreamStatus}</span>
        <button className="secondary-button" onClick={() => void signOut()} type="button">
          Sign out
        </button>
      </div>
    </section>
  );
}
