import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const assets = new Map([
  ['/', ['landing/dist/index.html', 'text/html; charset=utf-8']],
  ['/landing.css', ['landing/dist/landing.css', 'text/css; charset=utf-8']],
  ['/landing.js', ['landing/dist/landing.js', 'text/javascript; charset=utf-8']],
  ['/brand-symbol.svg', ['landing/dist/brand-symbol.svg', 'image/svg+xml']],
  ['/salon-waves.webp', ['landing/dist/salon-waves.webp', 'image/webp']],
  ['/wireframe', ['designer-card-wireframe.html', 'text/html; charset=utf-8']]
]);

const port = Number(process.env.MHD_PREVIEW_PORT || 4173);
createServer(async (req, res) => {
  const asset = req.method === 'GET' && assets.get(new URL(req.url, 'http://localhost').pathname);
  const file = asset && await readFile(new URL('../work/' + asset[0], import.meta.url)).catch(() => null);
  if (!file) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-store' });
  return res.end(file);
}).listen(port, '127.0.0.1', () => console.log('미리보기 · http://127.0.0.1:' + port + ' · 와이어프레임 /wireframe'));
