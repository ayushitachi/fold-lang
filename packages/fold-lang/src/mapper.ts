// Content mapper for TypeScript 7.1: a small server that shows TypeScript the types inside .fold files.
import { compileTypes } from "./index.ts";

interface Request {
  id?: number | string;
  method: string;
  params?: { content?: string };
}

const VERBATIM = 0;
const ALIAS = 2;

function answer({ method, params }: Request): unknown {
  switch (method) {
    case "initialize": return { positionEncoding: "utf-16", diagnosticSource: "fold" };
    case "openProject": return {};
    case "transform": {
      const { code, segments, diagnostics } = compileTypes(params?.content ?? "");
      return {
        text: code,
        extension: ".tsx",
        mappings: segments.map((s) => [s.output, s.outputLength, s.source, s.sourceLength, s.copied ? VERBATIM : ALIAS]),
        diagnostics: diagnostics.filter((d) => d.severity === "error").map((d) => ({
          messageText: d.message, start: d.start, length: d.end - d.start, code: 1000 + Number(d.code.slice(4)),
        })),
      };
    }
    default: return null;
  }
}

function send(message: object): void {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
}

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const header = buffer.indexOf("\r\n\r\n");
    if (header === -1) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.toString("ascii", 0, header))?.[1]);
    const end = header + 4 + length;
    if (!(buffer.length >= end)) return;
    const request = JSON.parse(buffer.toString("utf8", header + 4, end)) as Request;
    buffer = buffer.subarray(end);
    if (request.id === undefined) continue;
    try {
      send({ id: request.id, result: answer(request) });
    } catch (error) {
      send({ id: request.id, error: { code: -32603, message: String(error) } });
    }
  }
});
