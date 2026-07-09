"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { formatTime } from "../../lib/utils";

export function ConversationsPanel() {
  const { conversations, loadConversation } = useWorkspace();

  return (
    <section className="dashboard-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Chat history</p>
          <h2>Conversations</h2>
        </div>
      </div>
      <div className="dashboard-list">
        {conversations.map((conversation) => (
          <button
            className="dashboard-item"
            key={conversation.id}
            onClick={() => void loadConversation(conversation.id)}
            type="button"
          >
            <strong>{conversation.title}</strong>
            <small>{formatTime(conversation.updatedAt)}</small>
          </button>
        ))}
        {conversations.length === 0 ? (
          <div className="empty-state">No saved conversations.</div>
        ) : null}
      </div>
    </section>
  );
}
