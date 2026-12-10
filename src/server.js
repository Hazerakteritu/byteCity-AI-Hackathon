'use strict';
// HTTP layer: GET /health and POST /decide (Problem Statement §5).
const http = require('http');
const { handleDecide } = require('./engine');

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY = 1024 * 1024;

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

const server = http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0].replace(/\/+$/, '') || '/';
  if (req.method === 'GET' && (path === '/health' || path === '/')) {
    return send(res, 200, { status: 'ok' });
  }
  if (req.method === 'POST' && path === '/decide') {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      handleDecide(raw)
        .then((r) => send(res, r.status, r.body))
        .catch((e) => {
          console.error('decide failed', e);
          send(res, 200, { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
        });
    });
    return undefined;
  }
  return send(res, 404, { error: 'NOT_FOUND' });
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.listen(PORT, () => console.log(`Night Watch listening on :${PORT}`));

module.exports = server;
