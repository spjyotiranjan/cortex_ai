"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { platformLabels } from "../../lib/types";
import { statusTone } from "../../lib/utils";

export function PlanReviewPanel() {
  const {
    activePlanReview, isPlanDecisionPending,
    approveGeneratedPlan, rejectGeneratedPlan, cancelGeneratedPlan,
    setSelection,
  } = useWorkspace();

  if (!activePlanReview) return null;

  const { plan, review } = activePlanReview;

  return (
    <section className="plan-review-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Plan review</p>
          <h2>{plan.summary}</h2>
        </div>
        <span className={`status-pill ${statusTone(plan.status)}`}>{plan.status}</span>
      </div>

      <div className="plan-review-grid">
        {/* Steps */}
        <div className="plan-review-block">
          <h3>Steps</h3>
          <div className="plan-step-list">
            {plan.plan.steps.map((step, index) => (
              <button
                className="plan-step"
                key={step.id}
                onClick={() => setSelection({ kind: "step", label: step.id, value: step })}
                type="button"
              >
                <span>{index + 1}</span>
                <strong>{step.id}</strong>
                <small>{platformLabels[step.platform]} / {step.action}</small>
              </button>
            ))}
          </div>
        </div>

        {/* Connections + side effects */}
        <div className="plan-review-block">
          <h3>Required connections</h3>
          <div className="review-chip-row">
            {review.requiredConnections.map((platform) => (
              <span key={platform}>{platformLabels[platform]}</span>
            ))}
            {review.requiredConnections.length === 0 ? <span>None</span> : null}
          </div>
          <h3>Side effects</h3>
          <div className="risk-list">
            {review.sideEffectingSteps.map((risk) => (
              <p key={risk.id}>
                <strong>{risk.id}</strong> {risk.risk}
              </p>
            ))}
            {review.sideEffectingSteps.length === 0 ? (
              <p>No external write or publish step.</p>
            ) : null}
          </div>
        </div>

        {/* Outputs + actions */}
        <div className="plan-review-block">
          <h3>Expected outputs</h3>
          <div className="risk-list">
            {review.estimatedOutputs.map((output) => (
              <p key={output}>{output}</p>
            ))}
          </div>
          <div className="plan-actions">
            <button
              className="primary-button"
              disabled={plan.status !== "generated" || isPlanDecisionPending}
              onClick={() => void approveGeneratedPlan(plan.id)}
              type="button"
            >
              {isPlanDecisionPending ? "Working" : "Approve and run"}
            </button>
            <button
              className="secondary-button"
              disabled={plan.status !== "generated" || isPlanDecisionPending}
              onClick={() => void rejectGeneratedPlan(plan.id)}
              type="button"
            >
              Reject
            </button>
            <button
              className="secondary-button"
              disabled={plan.status !== "generated" || isPlanDecisionPending}
              onClick={() => void cancelGeneratedPlan(plan.id)}
              type="button"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
