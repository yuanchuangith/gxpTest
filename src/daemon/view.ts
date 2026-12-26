import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Blocked } from '../types.js';

// The viewer serves pixels from one verified capture, never a proxy to the test site.
export async function publishView(role: string, png: Buffer) {
  const captured = new Date();
  const ttl = 90_000;
  const route = '/view/' + randomUUID();
  const label = role.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const time = captured.toLocaleTimeString('zh-CN', {hour12:false});
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GXP 测试快照 · ${label}</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#17344a;background:#eef2f5;font:14px system-ui,sans-serif}
header{position:sticky;top:0;display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;
background:white;border-bottom:1px solid #ccd6de}time{font-variant-numeric:tabular-nums;color:#506677}
label{margin-left:auto;color:#075c59;cursor:pointer}input{accent-color:#075c59;vertical-align:middle}
img{display:block;width:100%}body:has(input:checked) img{width:auto}
</style><body><header><strong>只读快照 · ${label}</strong><time>${time}</time>
<label><input type="checkbox"> 原始大小</label></header>
<img alt="专用测试浏览器在 ${time} 的画面" src="data:image/png;base64,${png.toString('base64')}"></body></html>`;

  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== route || req.headers.host !== '127.0.0.1:' + req.socket.localPort) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type':'text/html; charset=utf-8',
      'Cache-Control':'no-store',
      'Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options':'nosniff'
    });
    res.end(html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Blocked('本机快照端口不可用');
  }
  server.unref();
  setTimeout(() => {
    server.close();
    server.closeAllConnections();
  }, ttl).unref();
  return {
    role, url:'http://127.0.0.1:' + address.port + route,
    capturedAt:captured.toISOString(), expiresAt:new Date(Date.now()+ttl).toISOString()
  };
}
