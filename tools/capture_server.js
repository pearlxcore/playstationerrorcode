// Tiny capture server: browser POSTs page HTML, we save it under research/snapshots.
const http = require("http");
const fs = require("fs");
const path = require("path");

const outDir = path.join(__dirname, "..", "research", "snapshots");

http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Name");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  if (req.method === "POST") {
    const name = decodeURIComponent(req.headers["x-name"] || "capture.html").replace(/[^\w.\-]/g, "");
    let size = 0;
    const chunks = [];
    req.on("data", (c) => { size += c.length; chunks.push(c); });
    req.on("end", () => {
      fs.writeFileSync(path.join(outDir, name), Buffer.concat(chunks));
      console.log("saved", name, size);
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok " + size);
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(8199, "127.0.0.1", () => console.log("capture server on 8199"));
