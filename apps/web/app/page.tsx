"use client";

import { WorkspaceProvider, useWorkspace } from "../components/WorkspaceProvider";
import { AuthPanel } from "../components/AuthPanel";
import { TopBar } from "../components/TopBar";
import { DashboardColumn } from "../components/dashboard/DashboardColumn";
import { ChatColumn } from "../components/chat/ChatColumn";

function HomeContent() {
  const { sessionStatus } = useWorkspace();

  if (sessionStatus !== "authenticated") {
    return <AuthPanel />;
  }

  return (
    <main className="app-shell">
      <TopBar />
      <section className="workspace-shell">
        <DashboardColumn />
        <ChatColumn />
      </section>
    </main>
  );
}

export default function Home() {
  return (
    <WorkspaceProvider>
      <HomeContent />
    </WorkspaceProvider>
  );
}
