'use strict';
const crypto = require('crypto'),
  http = require('http');
const port = 47831;
function mac(key, path) {
  return crypto
    .createHmac('sha256', Buffer.from(key, 'hex'))
    .update('read:' + path)
    .digest('hex');
}
function derived(key) {
  return crypto
    .createHmac('sha256', Buffer.from(key, 'hex'))
    .update('AD3:response')
    .digest();
}
function serve(key, read, onError, listenPort) {
  const srv = http.createServer((req, res) => {
    const m = /^\/v1\/log\?after=(\d{1,15})&nonce=[a-f0-9]{32}$/.exec(req.url);
    const auth = req.headers.authorization || '';
    res.setHeader('Connection', 'close');
    res.setHeader('Cache-Control', 'no-store');
    if (
      req.method !== 'GET' ||
      !m ||
      !/^Bearer [a-f0-9]{64}$/.test(auth) ||
      !crypto.timingSafeEqual(
        Buffer.from(auth.slice(7)),
        Buffer.from(mac(key, req.url))
      )
    ) {
      res.writeHead(403);
      return res.end();
    }
    try {
      const iv = crypto.randomBytes(12),
        c = crypto.createCipheriv('aes-256-gcm', derived(key), iv);
      c.setAAD(Buffer.from(req.url));
      const body = Buffer.concat([
        c.update(JSON.stringify(read(Number(m[1]))), 'utf8'),
        c.final(),
      ]);
      res.end(Buffer.concat([iv, c.getAuthTag(), body]));
    } catch (_) {
      res.writeHead(500);
      res.end();
    }
  });
  srv.setTimeout(8000);
  srv.on('error', onError);
  srv.listen(listenPort === undefined ? port : listenPort, '127.0.0.1');
  return srv;
}
function open(key, path, b) {
  const c = crypto.createDecipheriv(
    'aes-256-gcm',
    derived(key),
    b.slice(0, 12)
  );
  c.setAAD(Buffer.from(path));
  c.setAuthTag(b.slice(12, 28));
  return JSON.parse(
    Buffer.concat([c.update(b.slice(28)), c.final()]).toString()
  );
}
module.exports = { serve, mac, open, port };
