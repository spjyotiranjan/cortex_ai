"use client";

import { ChatPanel } from "./ChatPanel";
import { ResourcePanel } from "./ResourcePanel";
import { PlanReviewPanel } from "./PlanReviewPanel";

export function ChatColumn() {
  return (
    <aside className="chat-column">
      <section className="chat-shell">
        <ChatPanel />
        <ResourcePanel />
        <PlanReviewPanel />
      </section>
    </aside>
  );
}
