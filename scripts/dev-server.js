// 🛠️ ローカル確認用 dev サーバー（本番は Vercel が配信する）。
// public/ を静的配信し、/api/<name> を api/<name>.js の関数へ橋渡しする。
// 使い方: npm run dev （http://localhost:3000）
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const PORT = process.env.PORT || 3000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  // 🚃 API: api/<name>.js を Vercel と同じ (req, res) 形式で呼ぶ
  if (url.pathname.startsWith("/api/")) {
    const name = url.pathname.slice("/api/".length);
    if (!/^[a-z-]+$/.test(name)) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not found" }));
      return;
    }
    try {
      const handler = require(path.join(ROOT, "api", name + ".js"));
      await handler(req, res);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }));
    }
    return;
  }

  // 📄 静的ファイル（パストラバーサル防止のため public/ 内に限定する）
  let rel = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, () => {
  console.log("densha dev server: http://localhost:" + PORT);
});
