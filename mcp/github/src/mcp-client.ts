import type { JsonValue } from "@cortex/shared";

type JsonRecord = Record<string, JsonValue>;

interface McpJsonRpcResponse {
  id?: string | number | null;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

export class UpstreamMcpError extends Error {
  constructor(
    message: string,
    readonly raw: JsonRecord = {}
  ) {
    super(message);
  }
}

export class StreamableHttpMcpClient {
  private initialized = false;
  private sessionId: string | null = null;
  private nextId = 1;

  constructor(
    private readonly endpoint: string,
    private readonly accessToken?: string
  ) {}

  async callTool(toolName: string, args: JsonRecord): Promise<unknown> {
    await this.initialize();
    const response = await this.request({
      jsonrpc: "2.0",
      id: this.nextId++,
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args
      }
    });
    return extractMcpToolPayload(response.result);
  }

  private async initialize() {
    if (this.initialized) {
      return;
    }

    const response = await this.request({
      jsonrpc: "2.0",
      id: this.nextId++,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: {
          name: "cortex-ai-github-bridge",
          version: "0.1.0"
        }
      }
    });
    if (!response.result) {
      throw new UpstreamMcpError("Upstream MCP initialize did not return a result.");
    }

    await this.notification({
      jsonrpc: "2.0",
      method: "notifications/initialized",
      params: {}
    });
    this.initialized = true;
  }

  private async notification(payload: JsonRecord) {
    await this.post(payload, false);
  }

  private async request(payload: JsonRecord): Promise<McpJsonRpcResponse> {
    const body = await this.post(payload, true);
    const response = parseMcpJsonRpcResponse(body, payload.id);
    if (response.error) {
      throw new UpstreamMcpError(response.error.message ?? "Upstream MCP request failed.", {
        error: response.error as JsonValue
      });
    }
    return response;
  }

  private async post(payload: JsonRecord, expectResponse: boolean) {
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(payload)
      });
    } catch (error) {
      throw new UpstreamMcpError(error instanceof Error ? error.message : "Upstream MCP request failed.", {
        endpoint: this.endpoint
      });
    }

    const sessionId = response.headers.get("mcp-session-id");
    if (sessionId) {
      this.sessionId = sessionId;
    }

    const text = await response.text();
    if (!response.ok) {
      throw new UpstreamMcpError(`Upstream MCP request failed with HTTP ${response.status}.`, {
        endpoint: this.endpoint,
        status: response.status,
        body: text
      });
    }

    if (!expectResponse || !text) {
      return {};
    }

    return response.headers.get("content-type")?.includes("text/event-stream")
      ? parseServerSentJson(text)
      : parseJson(text);
  }

  private headers() {
    const headers: Record<string, string> = {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2025-06-18"
    };
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }
    if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }
    return headers;
  }
}

function parseMcpJsonRpcResponse(body: unknown, expectedId: JsonValue | undefined): McpJsonRpcResponse {
  if (!isRecord(body)) {
    throw new UpstreamMcpError("Upstream MCP response was not a JSON-RPC object.", {
      body: JSON.stringify(body)
    });
  }

  const id = body.id;
  if (expectedId !== undefined && id !== expectedId) {
    throw new UpstreamMcpError("Upstream MCP response id did not match the request id.", {
      expectedId,
      id: id as JsonValue
    });
  }

  return body as McpJsonRpcResponse;
}

function extractMcpToolPayload(result: unknown): unknown {
  if (!isRecord(result)) {
    return result;
  }

  if (result.structuredContent !== undefined) {
    return result.structuredContent;
  }

  const content = result.content;
  if (Array.isArray(content)) {
    const textItem = content.find((item) => isRecord(item) && item.type === "text" && typeof item.text === "string");
    if (isRecord(textItem) && typeof textItem.text === "string") {
      return parseJson(textItem.text);
    }
  }

  return result;
}

function parseServerSentJson(text: string) {
  const dataLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("data:"));
  if (!dataLine) {
    throw new UpstreamMcpError("Upstream MCP SSE response did not contain a data event.", {
      body: text
    });
  }

  return parseJson(dataLine.slice("data:".length).trim());
}

function parseJson(text: string) {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UpstreamMcpError("Upstream MCP response was not valid JSON.", {
      body: text
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
