"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { retryableStatuses } from "../../lib/types";
import { formatTime, needsLinkedInApproval } from "../../lib/utils";

export function OperationsPanel() {
  const {
    eventRows, retryTimeline, selectedPayload,
    setSelection, retryStep, approveStep,
  } = useWorkspace();

  return (
    <section className="dashboard-panel operations-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Operations</p>
          <h2>Events, retries, payloads</h2>
        </div>
      </div>

      <div className="operations-grid">
        {/* Event log */}
        <section className="event-log">
          <div className="section-heading">
            <h3>Event log</h3>
            <span>{eventRows.length}</span>
          </div>
          <div className="log-list">
            {eventRows.map((event) => (
              <button
                className="log-entry"
                key={event.id}
                onClick={() => setSelection({ kind: "event", label: `${event.id} ${event.type}`, value: event })}
                type="button"
              >
                <span>{event.type}</span>
                <small>{formatTime(event.timestamp)}</small>
                <small>{event.stepId ?? event.runId}</small>
              </button>
            ))}
            {eventRows.length === 0 ? (
              <div className="empty-state">No streamed events.</div>
            ) : null}
          </div>
        </section>

        {/* Retry timeline */}
        <section className="retry-panel">
          <div className="section-heading">
            <h3>Retry timeline</h3>
            <span>{retryTimeline.length}</span>
          </div>
          <div className="timeline">
            {retryTimeline.map((step) => (
              <article className="timeline-item" key={step.id}>
                <div>
                  <strong>{step.id}</strong>
                  <p>{step.status}</p>
                  {step.nextRetryAt ? (
                    <small>{formatTime(step.nextRetryAt)}</small>
                  ) : (
                    <small>Attempts {step.attempts}</small>
                  )}
                </div>
                {needsLinkedInApproval(step) ? (
                  <button className="primary-button" onClick={() => void approveStep(step.id)} type="button">
                    Approve
                  </button>
                ) : (
                  <button
                    className="secondary-button"
                    disabled={!retryableStatuses.includes(step.status)}
                    onClick={() => void retryStep(step.id)}
                    type="button"
                  >
                    Retry
                  </button>
                )}
              </article>
            ))}
            {retryTimeline.length === 0 ? (
              <div className="empty-state">No retry activity.</div>
            ) : null}
          </div>
        </section>

        {/* Payload inspector */}
        <section className="payload-inspector">
          <div className="section-heading">
            <h3>Payload</h3>
            <span>{selectedPayload?.kind ?? "empty"}</span>
          </div>
          <pre>
            {selectedPayload
              ? JSON.stringify(selectedPayload.value, null, 2)
              : "Select a run, step, event, or artifact."}
          </pre>
        </section>
      </div>
    </section>
  );
}
