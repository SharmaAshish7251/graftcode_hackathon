import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolTrace {
  toolName: string;
  args: Record<string, unknown>;
  durationMs: number;
  ok: boolean;
  result: unknown;
  error?: string;
}

function tryParseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed);
    // gg v1.5.1 double-encodes string returns inside content[0].text
    if (typeof parsed === "string" && (parsed.startsWith("{") || parsed.startsWith("["))) {
      try {
        return JSON.parse(parsed);
      } catch {
        return parsed;
      }
    }
    return parsed;
  } catch {
    return value;
  }
}

export class GraftMcpClient {
  private client: Client | null = null;
  private connectPromise: Promise<Client> | null = null;

  constructor(private readonly mcpUrl: string) {}

  getUrl(): string {
    return this.mcpUrl;
  }

  private async createClient(): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl));
    const client = new Client(
      { name: "opspulse-gemini-agent", version: "1.0.0" },
      { capabilities: {} }
    );
    await client.connect(transport);
    this.client = client;
    return client;
  }

  async ensureConnected(): Promise<Client> {
    if (this.client) return this.client;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.createClient().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private resetConnection(): void {
    if (this.client) {
      this.client.close().catch(() => {});
      this.client = null;
    }
  }

  async listTools(): Promise<McpToolInfo[]> {
    try {
      const client = await this.ensureConnected();
      const response = await client.listTools();
      return (response.tools ?? []).map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema as Record<string, unknown> | undefined,
      }));
    } catch (err) {
      this.resetConnection();
      const client = await this.ensureConnected();
      const response = await client.listTools();
      return (response.tools ?? []).map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema as Record<string, unknown> | undefined,
      }));
    }
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolTrace> {
    const started = Date.now();
    const runCall = async () => {
      const client = await this.ensureConnected();
      return client.callTool({ name, arguments: args });
    };

    try {
      let rawResult;
      try {
        rawResult = await runCall();
      } catch {
        this.resetConnection();
        rawResult = await runCall();
      }

      const structured = (rawResult as { structuredContent?: { value?: unknown } }).structuredContent;
      const contentArr = (rawResult as { content?: Array<{ type: string; text?: string }> }).content;
      const isError = Boolean((rawResult as { isError?: boolean }).isError);

      let payload: unknown = null;
      if (structured && structured.value !== undefined) {
        payload = tryParseJson(structured.value);
      } else if (Array.isArray(contentArr) && contentArr.length > 0) {
        payload = tryParseJson(contentArr[0]?.text ?? "");
      }

      if (isError) {
        return {
          toolName: name,
          args,
          durationMs: Date.now() - started,
          ok: false,
          result: payload,
          error: typeof payload === "string" ? payload : JSON.stringify(payload),
        };
      }

      return {
        toolName: name,
        args,
        durationMs: Date.now() - started,
        ok: true,
        result: payload,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        toolName: name,
        args,
        durationMs: Date.now() - started,
        ok: false,
        result: null,
        error: message,
      };
    }
  }
}
