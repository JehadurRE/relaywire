export async function runStdioBridge(url: string, token: string): Promise<void> {
  const endpoint = new URL("/mcp", url).toString();
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) void forward(line);
    }
  });

  async function forward(line: string) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: line,
      });
      const text = await response.text();
      const payload = extractJson(text);
      if (payload) process.stdout.write(payload + "\n");
    } catch (error) {
      const message = error instanceof Error ? error.message : "bridge error";
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32000, message },
          id: null,
        }) + "\n",
      );
    }
  }
}

function extractJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return trimmed;
  const dataLines = trimmed
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim());
  return dataLines.at(-1) ?? null;
}
