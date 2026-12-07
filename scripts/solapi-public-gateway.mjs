import { createServer, request } from 'node:http';

const gatewayPort = 8790;
const apiPort = 8789;
const cardPath = /^\/c\/[A-Za-z0-9_-]{24}(?:\/(?:photo|question-photo|question))?$/;

const gateway = createServer((client, response) => {
  const path = client.url.split('?', 1)[0];
  if (client.method === 'GET' && path === '/ready') {
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    return response.end();
  }
  const cardRequest = ['GET', 'POST'].includes(client.method) && cardPath.test(path);
  const scriptRequest = client.method === 'GET' && path === '/assets/question.js';
  if (!cardRequest && !scriptRequest) {
    response.writeHead(404, { 'Cache-Control': 'no-store' });
    return response.end();
  }

  const headers = { ...client.headers, host: '127.0.0.1:' + apiPort };
  delete headers.authorization;
  const upstream = request({
    hostname: '127.0.0.1', port: apiPort, method: client.method, path: client.url, headers
  }, result => {
    response.writeHead(result.statusCode, result.headers);
    result.pipe(response);
  });
  upstream.on('error', () => {
    if (response.destroyed) return;
    if (!response.headersSent) {
      response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end('카드 서버를 준비하고 있어요.');
    } else response.destroy();
  });
  response.on('close', () => {
    if (!response.writableEnded) upstream.destroy();
  });
  client.pipe(upstream);
});

gateway.listen(gatewayPort, '127.0.0.1', () => {
  console.log('손님 카드 공개 게이트웨이 · http://127.0.0.1:' + gatewayPort);
});
