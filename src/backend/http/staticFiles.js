import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

export async function serveStatic(requestPath, res, clientBuildDir) {
  if (!existsSync(clientBuildDir)) {
    return sendText(
      res,
      503,
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Build required</title></head><body><main style="font-family: system-ui; padding: 32px;"><h1>Frontend build required</h1><p>Run <code>npm install</code> and <code>npm run build</code>, then restart <code>npm start</code>. For development, run <code>npm run dev</code> with the backend running.</p></main></body></html>`,
      "text/html; charset=utf-8"
    );
  }

  const normalized = requestPath === "/" ? "/index.html" : requestPath;
  const safePath = path.normalize(decodeURIComponent(normalized)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(clientBuildDir, safePath);

  if (!filePath.startsWith(clientBuildDir)) {
    return sendText(res, 403, "Forbidden", "text/plain");
  }

  if (!existsSync(filePath)) {
    return sendText(
      res,
      200,
      await readFile(path.join(clientBuildDir, "index.html")),
      "text/html; charset=utf-8"
    );
  }

  const body = await readFile(filePath);
  return sendText(res, 200, body, contentType(filePath));
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml"
    }[ext] || "application/octet-stream"
  );
}

export function sendJson(res, statusCode, payload) {
  return sendText(res, statusCode, JSON.stringify(payload, null, 2), "application/json; charset=utf-8");
}

export function sendText(res, statusCode, body, type) {
  res.writeHead(statusCode, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "http://127.0.0.1:5176",
    "Access-Control-Allow-Methods": "GET,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Accept"
  });
  res.end(body);
}
