import Fastify from "fastify";
import { DEFAULT_PORTS, SERVICE_NAMES, createHealthResponse } from "@cortex/shared";
import {
  EXECUTION_QUEUE_NAMES,
  ConnectionRepository,
  KnowledgeRepository,
  SagaRepository,
  closeExecutionQueues,
  createDatabase,
  createEmbeddingProviderFromEnv,
  createExecutionQueues,
  createExecutionWorkerPool,
  redisConnectionFromEnv,
  type Database,
  type ExecutionQueues,
  type ExecutionWorkerPool
} from "@cortex/orchestrator";

const server = Fastify({ logger: true });
const database = createDatabase();
const repository = new SagaRepository(database);
const connectionRepository = new ConnectionRepository(database);
const knowledgeRepository = new KnowledgeRepository(database, createEmbeddingProviderFromEnv());
const connection = redisConnectionFromEnv();
const queues = createExecutionQueues(connection);
const workerPool = createExecutionWorkerPool({
  repository,
  connectionRepository,
  knowledgeIndexer: knowledgeRepository,
  queues,
  connection
});

server.get("/health", async () => createHealthResponse(SERVICE_NAMES.worker));

server.get("/queues", async () => ({
  queues: Object.values(EXECUTION_QUEUE_NAMES)
}));

async function start() {
  const port = Number(process.env.WORKER_PORT ?? process.env.PORT ?? DEFAULT_PORTS.worker);
  await server.listen({ host: "0.0.0.0", port });
}

void start();

process.once("SIGINT", () => {
  void shutdown(database, queues, workerPool);
});

process.once("SIGTERM", () => {
  void shutdown(database, queues, workerPool);
});

async function shutdown(db: Database, executionQueues: ExecutionQueues, pool: ExecutionWorkerPool) {
  await server.close();
  await pool.close();
  await closeExecutionQueues(executionQueues);
  await db.close();
}
