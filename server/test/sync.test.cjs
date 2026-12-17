const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { once } = require('node:events'),
  { randomBytes } = require('node:crypto');
const { valid } = require('../setup.cjs');
const wire = require('../../apps/aument_drive/link');
const { fetchLog, poll } = require('../dist/sync');
const key = randomBytes(32).toString('hex'),
  pair = { host: '127.0.0.1', key };
test('Pairing CLI accepts only tailnet IPv4', () => {
  for (const h of [
    'localhost',
    '100.63.255.255',
    '100.128.0.0',
    '100.70.0.999',
    '100.68.1.2/abc',
    '127.0.0.1',
  ])
    assert.equal(valid(h), false);
  for (const h of ['100.64.0.1', '100.127.255.254']) assert.ok(valid(h));
});
test('Loopback, authenticated incremental reads, key revocation', async (t) => {
  const s = wire.serve(
    key,
    (after) => [{ at: 1 }, { at: 2 }].filter((p) => p.at > after),
    assert.fail,
    0
  );
  await once(s, 'listening');
  t.after(() => s.close());
  assert.equal(s.address().address, '127.0.0.1');
  const get = (after, p = pair) =>
    fetchLog(p, after, new AbortController().signal, s.address().port);
  assert.deepEqual(await get(1), [{ at: 2 }]);
  assert.deepEqual(await get(2), []);
  await assert.rejects(
    get(0, { ...pair, key: randomBytes(32).toString('hex') }),
    /denied/
  );
});
test('Offline and failed insert do not advance cursor; no overlapping requests', async (t) => {
  const cursors = [];
  let writes = 0;
  const w = poll(
    pair,
    async (data) => {
      if (!writes++) throw Error('transaction');
      return data;
    },
    async (_, after) => {
      cursors.push(after);
      if (cursors.length === 1) throw Error('offline');
      return 50;
    },
    5
  );
  t.after(() => w.stop());
  for (let i = 0; i < 100 && cursors.length < 4; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(cursors.slice(0, 4), [0, 0, 0, 50]);
  assert.equal(w.status.state, 'online');
  assert.ok(!JSON.stringify(w.status).includes(key));
});
