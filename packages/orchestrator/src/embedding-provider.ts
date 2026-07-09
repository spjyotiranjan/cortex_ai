import { OpenAIEmbeddings } from "@langchain/openai";

export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  embedText(text: string): Promise<number[]>;
}

export interface OpenAIEmbeddingProviderOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  dimensions?: number;
  timeoutMs?: number;
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  private readonly client: OpenAIEmbeddings;

  constructor(options: OpenAIEmbeddingProviderOptions) {
    if (!options.apiKey) {
      throw new Error("OPENAI_API_KEY is required for knowledge embedding generation.");
    }

    this.model = options.model ?? "text-embedding-3-small";
    this.dimensions = options.dimensions ?? 1536;
    const baseURL = options.baseUrl?.replace(/\/+$/, "");

    this.client = new OpenAIEmbeddings({
      apiKey: options.apiKey,
      model: this.model,
      dimensions: this.dimensions,
      timeout: options.timeoutMs ?? 20_000,
      stripNewLines: false,
      configuration: baseURL ? { baseURL } : undefined
    });
  }

  async embedText(text: string) {
    const embedding = await this.client.embedQuery(text);
    if (!Array.isArray(embedding) || embedding.length !== this.dimensions) {
      throw new Error(`OpenAI embedding response did not contain a ${this.dimensions}-dimension vector.`);
    }

    return embedding;
  }
}

export function createEmbeddingProviderFromEnv(env: NodeJS.ProcessEnv = process.env): EmbeddingProvider | null {
  if (!env.OPENAI_API_KEY) {
    return null;
  }

  return new OpenAIEmbeddingProvider({
    apiKey: env.OPENAI_API_KEY,
    baseUrl: env.OPENAI_BASE_URL,
    model: env.OPENAI_EMBEDDING_MODEL,
    dimensions: numberFromEnv(env.OPENAI_EMBEDDING_DIMENSIONS, 1536),
    timeoutMs: numberFromEnv(env.OPENAI_EMBEDDING_TIMEOUT_SECONDS, 20) * 1000
  });
}

function numberFromEnv(value: string | undefined, fallback: number) {
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
