const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { agent, config } = require('../../apps/aument_drive/main');
process.env.DRIVE_WRITE = 'a'.repeat(40);
process.env.DRIVE_READ = 'b'.repeat(40);
const { launch } = require('../dist/main');
const sample = { speed: 34, rpm: 1650, demo: false };
function folder(t) {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-'));
  t.after(() => fs.rmSync(p, { recursive: true, force: true }));
  return p;
}
test('Reject simulated, unlabelled, impossible and duplicate samples', (t) => {
  const a = agent(folder(t));
  for (const d of [
    { demo: true },
    { demo: undefined },
    { speed: -5 },
    { rpm: NaN },
  ])
    assert.equal(a.sample({ ...sample, ...d }, Date.now()), false);
  assert.ok(a.sample(sample, Date.now()));
  assert.equal(a.sample(sample, Date.now()), false);
});
test('Offline buffer is bounded, survives restart and waits for ACK', async (t) => {
  const p = folder(t),
    a = agent(p, () => Promise.reject());
  for (let i = 0; i < 245; i++) a.sample(sample, Date.now() + i * 16000);
  await a.flush();
  assert.equal(a.status().count, 240);
  const b = agent(p, async (x) => assert.equal(x.length, 60));
  await b.flush();
  assert.equal(b.status().count, 180);
});
test('No cleartext or credential-bearing URLs', (t) => {
  const p = folder(t);
  for (const endpoint of [
    'http://example.org/v1/samples',
    'https://user@example.org/v1/samples',
    'https://example.org/v1/samples?key=1',
  ]) {
    fs.writeFileSync(
      path.join(p, 'sync.json'),
      JSON.stringify({ endpoint, token: process.env.DRIVE_WRITE })
    );
    assert.equal(config(p), null);
  }
});
test('Real HTTP + database: read/write separation, reconnect, ordering, replay and persistence', async (t) => {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'aument-db-')),
    dir = path.join(p, 'db');
  let svc = await launch(0, dir);
  t.after(async () => {
    await svc.stop();
    fs.rmSync(p, { recursive: true, force: true });
  });
  const get = (key = process.env.DRIVE_READ) =>
    fetch(svc.url + '/v1/status', {
      headers: { Authorization: 'Bearer ' + key },
    });
  const post = (x, key = process.env.DRIVE_WRITE) =>
    fetch(svc.url + '/v1/samples', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(x),
    });
  assert.equal((await get(process.env.DRIVE_WRITE)).status, 401);
  assert.equal((await post([], process.env.DRIVE_READ)).status, 401);
  const at = Date.now();
  assert.equal((await post([{ at, ...sample }])).status, 400);
  assert.equal(
    (await post([{ at: at + 100000, rpm: 0, speed: 0 }])).status,
    400
  );
  const a = agent(p);
  a.sample({ ...sample, oil: 98, pFL: 2.55, range: 231 }, at);
  const b = agent(p, async (points) => {
    assert.ok((await post(points)).ok);
    assert.ok((await post(points)).ok);
  });
  await b.flush();
  assert.equal(b.status().count, 0);
  await post([{ at: at - 40000, rpm: 2000, speed: 53 }]);
  await svc.stop();
  svc = await launch(0, dir);
  const data = await (await get()).json();
  assert.equal(data.samples.length, 2);
  assert.deepEqual(data.samples[1], {
    at,
    rpm: 1650,
    speed: 34,
    oil: 98,
    pFL: 2.55,
    range: 231,
  });
  assert.equal(data.demo, false);
});
test('Agent HTTPS POST through a local TLS terminator to Nest, including a bad token', async (t) => {
  const https = require('node:https'),
    http = require('node:http'),
    cp = require('node:child_process');
  const { post } = require('../../apps/aument_drive/main');
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'aument-https-'));
  const svc = await launch(0, path.join(p, 'db'));
  const cert = path.join(p, 'test.pem'),
    key = path.join(p, 'key.pem');
  const ssl = path.join(p, 'test.cnf');
  fs.writeFileSync(
    ssl,
    '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n'
  );
  cp.execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
      '-config',
      ssl,
    ],
    { stdio: 'ignore' }
  );
  const proxy = https.createServer(
    { cert: fs.readFileSync(cert), key: fs.readFileSync(key) },
    (req, res) => {
      const out = http.request(
        svc.url + req.url,
        { method: 'POST', headers: req.headers },
        (r) => {
          res.writeHead(r.statusCode, r.headers);
          r.pipe(res);
        }
      );
      req.pipe(out);
    }
  );
  const old = https.globalAgent;
  t.after(async () => {
    https.globalAgent.destroy();
    https.globalAgent = old;
    proxy.close();
    await svc.stop();
    fs.rmSync(p, { recursive: true, force: true });
  });
  https.globalAgent = new https.Agent({ ca: fs.readFileSync(cert) });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const endpoint = 'https://127.0.0.1:' + proxy.address().port + '/v1/samples';
  let token = process.env.DRIVE_READ;
  const a = agent(p, (pts) => post({ endpoint, token }, pts));
  assert.ok(a.sample(sample, Date.now()));
  await a.flush();
  assert.equal(a.status().count, 1);
  token = process.env.DRIVE_WRITE;
  await a.flush();
  assert.equal(a.status().count, 0);
  const r = await fetch(svc.url + '/v1/status', {
    headers: { Authorization: 'Bearer ' + process.env.DRIVE_READ },
  });
  assert.equal((await r.json()).samples[0].rpm, 1650);
});
