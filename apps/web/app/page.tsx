import { DEFAULT_PORTS } from "@cortex/shared";

const services = [
  ["API", DEFAULT_PORTS.api, "NestJS orchestration health check"],
  ["Worker", DEFAULT_PORTS.worker, "BullMQ worker placeholder health check"],
  ["Planner", DEFAULT_PORTS.planner, "Python planner service health check"],
  ["MCP Services", `${DEFAULT_PORTS.githubMcp}, ${DEFAULT_PORTS.linkedinMcp}, ${DEFAULT_PORTS.googleMcp}`, "Mock platform boundary health checks"]
];

export default function Home() {
  return (
    <main>
      <section className="shell">
        <p className="eyebrow">Phase 1 scaffold</p>
        <h1>CORTEX AI Simulator</h1>
        <p className="summary">
          The first milestone is a runnable monorepo shell with health-checkable services. Saga state,
          retries, and mock workflow execution arrive in the next phases.
        </p>
        <div className="status-grid">
          {services.map(([name, port, description]) => (
            <article className="status-card" key={name}>
              <h2>{name}</h2>
              <p>{description}</p>
              <p>Port: {port}</p>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
