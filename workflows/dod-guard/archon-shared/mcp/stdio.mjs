import { createInterface } from "node:readline";

const VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]);

export async function serveTools(name, tools) {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id == null) continue;
    const send = (payload) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...payload })}\n`);
    switch (method) {
      case "initialize":
        send({ result: {
          protocolVersion: VERSIONS.has(params?.protocolVersion) ? params.protocolVersion : "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name, version: "1.0.0" },
        } });
        break;
      case "ping":
        send({ result: {} });
        break;
      case "tools/list":
        send({ result: { tools: tools.map(({ definition }) => definition) } });
        break;
      case "tools/call": {
        const tool = tools.find(({ definition }) => definition.name === params?.name);
        if (!tool) {
          send({ error: { code: -32602, message: "Unknown tool" } });
          break;
        }
        try {
          const result = await tool.run(params.arguments ?? {});
          const { isError, ...content } = result;
          send({ result: { ...(isError ? { isError: true } : {}), content: [content] } });
        } catch {
          const text = tool.failure ?? "The request is outside the available file scope or exceeds its limits.";
          send({ result: { isError: true, content: [{ type: "text", text }] } });
        }
        break;
      }
      default:
        send({ error: { code: -32601, message: "Unknown method" } });
    }
  }
}
