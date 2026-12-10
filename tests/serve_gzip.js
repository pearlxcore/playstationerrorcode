// Static server with gzip, mirroring GitHub Pages compression for JSON/JS/CSS/HTML.
// Usage: node tests/serve_gzip.js [port] [root]
const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const port = Number(process.argv[2] || 8124);
const root = path.resolve(process.argv[3] || path.join(__dirname, "..", ".."));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};
const COMPRESSIBLE = new Set([".html", ".css", ".js", ".mjs", ".json", ".csv", ".svg", ".txt"]);

http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || "/").split("?")[0]);
  let file = path.join(root, url);
  if (url.endsWith("/")) file = path.join(file, "index.html");
  if (!file.startsWith(root)) { res.writeHead(403); return res.end("forbidden"); }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); return res.end("not found"); }
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext] || "application/octet-stream";
    const accept = String(req.headers["accept-encoding"] || "");
    const body = fs.readFileSync(file);
    const headers = { "Content-Type": type, "Cache-Control": "public, max-age=600" };
    if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(accept) && body.length > 1024) {
      const gz = zlib.gzipSync(body, { level: 9 });
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
      res.writeHead(200, { ...headers, "Content-Length": gz.length });
      return res.end(gz);
    }
    res.writeHead(200, { ...headers, "Content-Length": body.length });
    res.end(body);
  });
}).listen(port, "127.0.0.1", () => console.log(`gzip server on http://127.0.0.1:${port}`));
