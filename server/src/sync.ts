import { get } from 'node:http';
import { randomBytes } from 'node:crypto';
const wire = require('../../apps/aument_drive/link.js');
export type Pair = { host: string; key: string };
export function fetchLog(
  pair: Pair,
  after: number,
  signal: AbortSignal,
  port = wire.port
): Promise<unknown> {
  const path =
    '/v1/log?after=' + after + '&nonce=' + randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    const req = get(
      {
        host: pair.host,
        port,
        path,
        agent: false,
        signal,
        headers: { Authorization: 'Bearer ' + wire.mac(pair.key, path) },
      },
      (res) => {
        res.on('error', reject);
        if (res.statusCode !== 200) {
          res.resume();
          return reject(Error(res.statusCode === 403 ? 'denied' : 'offline'));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 131072) req.destroy(Error('oversize'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            resolve(wire.open(pair.key, path, Buffer.concat(chunks)));
          } catch {
            reject(Error('invalid'));
          }
        });
      }
    );
    const timeout = setTimeout(() => req.destroy(Error('timeout')), 8000);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timeout));
  });
}
export function poll(
  pair: Pair,
  save: (data: unknown) => Promise<number>,
  fetcher = fetchLog,
  interval = 15000
) {
  const status = {
    mode: 'pull',
    state: 'starting',
    lastContact: 0,
    lastSample: 0,
    next: 0,
  };
  let timer: NodeJS.Timeout,
    delay = interval,
    task: Promise<void>;
  const control = new AbortController();
  async function run() {
    try {
      const data = await fetcher(pair, status.lastSample, control.signal);
      status.lastContact = Date.now();
      try {
        const last = await save(data);
        status.lastSample = Math.max(last, status.lastSample);
        status.state = 'online';
        delay = interval;
      } catch {
        status.state = 'invalid';
      }
    } catch (e) {
      status.state =
        e instanceof Error && ['denied', 'invalid'].includes(e.message)
          ? e.message
          : 'offline';
    }
    if (control.signal.aborted) return;
    status.next = Date.now() + delay;
    timer = setTimeout(() => {
      task = run();
    }, delay);
    if (status.state !== 'online') delay = Math.min(delay * 2, 120000);
  }
  task = run();
  return {
    status,
    async stop() {
      control.abort();
      clearTimeout(timer);
      await task;
    },
  };
}
