"use client";

import { useWorkspace } from "../WorkspaceProvider";

export function ChatPanel() {
  const {
    chatInput, setChatInput,
    chatTurns, isChatSubmitting,
    submitChatMessage,
    isPlanDecisionPending,
    approveGeneratedPlan, reviewGeneratedPlan,
    inspectDashboardRun,
  } = useWorkspace();

  return (
    <form
      className="chat-panel"
      onSubmit={(event) => {
        event.preventDefault();
        void submitChatMessage();
      }}
    >
      <div className="section-heading">
        <div>
          <p className="eyebrow">CORTEX Chat</p>
          <h2>Ask or execute</h2>
        </div>
        <button className="primary-button" disabled={isChatSubmitting} type="submit">
          {isChatSubmitting ? "Thinking" : "Send"}
        </button>
      </div>

      <textarea
        rows={4}
        value={chatInput}
        onChange={(e) => setChatInput(e.target.value)}
      />

      <div className="chat-list">
        {chatTurns.map((turn) => (
          <article className={`chat-turn ${turn.role}`} key={turn.id}>
            <div className="chat-meta">
              <strong>{turn.role === "user" ? "You" : "CORTEX"}</strong>
              {turn.intent ? <span>{turn.intent}</span> : null}
              {turn.status ? <span>{turn.status}</span> : null}
            </div>
            <p>{turn.content}</p>
            {turn.planId ? (
              <div className="inline-actions">
                <button
                  className="secondary-button"
                  onClick={() => void reviewGeneratedPlan(turn.planId as string)}
                  type="button"
                >
                  Review plan
                </button>
                <button
                  className="primary-button"
                  disabled={isPlanDecisionPending}
                  onClick={() => void approveGeneratedPlan(turn.planId as string)}
                  type="button"
                >
                  Approve
                </button>
              </div>
            ) : turn.runId ? (
              <button
                className="secondary-button"
                onClick={() => void inspectDashboardRun(turn.runId as string)}
                type="button"
              >
                Inspect run
              </button>
            ) : null}
            {turn.sources && turn.sources.length > 0 ? (
              <div className="chat-sources">
                {turn.sources.map((source) => (
                  <span key={`${source.type}-${source.id}`}>{source.title ?? source.id}</span>
                ))}
              </div>
            ) : null}
          </article>
        ))}
        {chatTurns.length === 0 ? (
          <div className="empty-state">No messages yet.</div>
        ) : null}
      </div>
    </form>
  );
}
