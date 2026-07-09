"use client";

import { useWorkspace } from "../WorkspaceProvider";

export function ApprovalsPanel() {
  const { approvalQueue, isPlanDecisionPending, reviewGeneratedPlan, approveGeneratedPlan } = useWorkspace();

  return (
    <section className="dashboard-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Approval queue</p>
          <h2>Generated plans</h2>
        </div>
      </div>
      <div className="dashboard-list">
        {approvalQueue.map((plan) => (
          <article className="dashboard-item approval-item" key={plan.id}>
            <div>
              <strong>{plan.summary}</strong>
              <small>v{plan.version} / {plan.runId ?? "no run"}</small>
            </div>
            <div className="inline-actions">
              <button
                className="secondary-button"
                onClick={() => void reviewGeneratedPlan(plan.id)}
                type="button"
              >
                Review
              </button>
              <button
                className="primary-button"
                disabled={isPlanDecisionPending || plan.status !== "generated"}
                onClick={() => void approveGeneratedPlan(plan.id)}
                type="button"
              >
                Approve
              </button>
            </div>
          </article>
        ))}
        {approvalQueue.length === 0 ? (
          <div className="empty-state">No plans waiting.</div>
        ) : null}
      </div>
    </section>
  );
}
