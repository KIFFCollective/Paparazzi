// A minimal MCP client for the manual scripts (smoke-mcp, smoke-mcp-oauth). It speaks
// plain JSON-RPC over fetch (the 2025 stateless form the SDK still serves), so it
// needs no MCP client package.

const PROTOCOL_VERSION = "2025-06-18";

export type ToolAnswer<T> = { isError: boolean; value: T; text: string };

/** One raw POST to /api/mcp; `authorization` is left out to see the refusal. */
export function postMcp(
  baseUrl: string,
  authorization: string | null,
  method: string,
  params: unknown,
  id = 1,
): Promise<Response> {
  return fetch(`${baseUrl}/api/mcp`, {
    method: "POST",
    headers: {
      ...(authorization === null ? {} : { authorization }),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

export function createMcpClient(baseUrl: string, authorization: string) {
  let nextId = 1;

  /** One JSON-RPC request. Reads a JSON body or the first SSE `data:` event. */
  async function rpc(method: string, params: unknown): Promise<Record<string, unknown>> {
    const response = await postMcp(baseUrl, authorization, method, params, nextId++);
    const text = await response.text();
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status} ${text.slice(0, 300)}`);
    const json = response.headers.get("content-type")?.includes("text/event-stream")
      ? text
          .split("\n")
          .find((line) => line.startsWith("data:"))
          ?.slice(5)
      : text;
    const message = JSON.parse(json ?? "{}") as {
      result?: Record<string, unknown>;
      error?: unknown;
    };
    if (message.error) throw new Error(`${method}: ${JSON.stringify(message.error)}`);
    return message.result ?? {};
  }

  function initialize(clientName: string) {
    return rpc("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: clientName, version: "0" },
    });
  }

  async function callTool<T>(name: string, args: unknown): Promise<ToolAnswer<T>> {
    const result = await rpc("tools/call", { name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    const text = content[0]?.text ?? "";
    const value = (result.structuredContent ?? safeJson(text)) as T;
    return { isError: result.isError === true, value, text };
  }

  return { rpc, initialize, callTool };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
