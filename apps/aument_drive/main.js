'use strict';
// Source for the idrive7-apps kit. This file also runs under Node in the test suite.
const fs = require('fs');
const path = require('path');
const snap = require('./snapshot');

function config(dir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'sync.json'), 'utf8'));
    const u = new (require('url').URL)(c.endpoint);
    if (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === '/v1/samples' &&
      /^[a-zA-Z0-9_-]{32,128}$/.test(c.token)
    )
      return c;
  } catch (_) {}
  return null;
}
function post(c, points) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(points);
    const req = require('https').request(
      c.endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: 'Bearer ' + c.token,
        },
      },
      (res) => {
        let out = '';
        res.on('error', reject);
        res.on('data', (b) => {
          out += b;
          if (out.length > 1024) res.destroy(new Error('Oversize response'));
        });
        res.on('end', () => {
          try {
            if (res.statusCode === 200 && JSON.parse(out).ok === true)
              return resolve();
          } catch (_) {}
          reject(new Error('No acknowledgement'));
        });
      }
    );
    const timer = setTimeout(() => req.destroy(new Error('Timeout')), 8000);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
    req.end(body);
  });
}
function agent(dir, send) {
  const file = path.join(dir, 'pending.json');
  let q = [],
    busy = false,
    last = 0,
    state = send ? 'Ready' : 'Local only';
  try {
    q = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      !Array.isArray(q) ||
      q.length > 240 ||
      q.some(
        (x) =>
          !x ||
          !Number.isSafeInteger(x.at) ||
          !Number.isFinite(x.rpm) ||
          !Number.isFinite(x.speed)
      )
    )
      throw new Error('Bad queue');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (q.length) last = q[q.length - 1].at;
  function persist(next) {
    fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    q = next;
  }
  async function flush() {
    if (!send || busy || !q.length) return;
    busy = true;
    const end = q.slice(0, 60);
    try {
      await send(end);
      persist(q.filter((x) => x.at > end[end.length - 1].at));
      state = 'Sent';
    } catch (_) {
      state = 'Retry pending';
    } finally {
      busy = false;
    }
  }
  return {
    sample(d, at) {
      if (
        !d ||
        !Number.isSafeInteger(at) ||
        at < Date.UTC(2020, 0) ||
        d.demo !== false ||
        !Number.isFinite(d.rpm) ||
        !Number.isFinite(d.speed) ||
        d.rpm < 0 ||
        d.rpm > 10000 ||
        d.speed < 0 ||
        d.speed > 350 ||
        at - last < 15000
      )
        return false;
      const extra = {};
      snap.fields.forEach((k) => {
        if (Number.isFinite(d[k])) extra[k] = d[k];
      });
      persist(
        q
          .concat(
            Object.assign(extra, {
              at: at,
              rpm: Math.round(d.rpm),
              speed: Math.round(d.speed),
            })
          )
          .slice(-240)
      );
      last = at;
      return true;
    },
    readAfter: (at) => q.filter((p) => p.at > at),
    latest: () => (q.length ? q[q.length - 1] : null),
    flush: flush,
    status: () => ({ count: q.length, state: state, last: last }),
  };
}
module.exports = { agent, config, post };
function boot(mgu) {
  const qr = require('./kit/qr');
  mgu.run({
    async start(ctx) {
      const c = config(ctx.dataDir);
      let queue,
        fault = false;
      try {
        queue = agent(ctx.dataDir, c ? (batch) => post(c, batch) : null);
      } catch (_) {
        fault = true;
      }
      const feed = snap.capture(),
        subscriptions = [];
      let page = 0,
        last = queue && queue.latest(),
        frozen = null,
        code = null;
      const value = (n, dp) => (Number.isFinite(n) ? n.toFixed(dp || 0) : '--');
      const keyFile = path.join(ctx.dataDir, 'pair.key');
      let server = null,
        linkError = false,
        expires = 0;
      function enable(key) {
        if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid key');
        linkError = false;
        const active = require('./link').serve(
          key,
          (at) =>
            server === active && fs.existsSync(keyFile)
              ? queue.readAfter(at)
              : [],
          () => {
            if (server === active) linkError = true;
          }
        );
        server = active;
        active.once('listening', () => {
          if (server !== active) active.close();
        });
      }
      if (!c && queue && fs.existsSync(keyFile)) {
        try {
          enable(fs.readFileSync(keyFile, 'utf8'));
        } catch (_) {
          linkError = true;
        }
      }
      function receive() {
        const at = Date.now(),
          d = feed.read(at);
        try {
          if (queue && queue.sample(Object.assign({ demo: false }, d), at)) {
            last = queue.latest();
            if (c) queue.flush();
          }
        } catch (_) {
          fault = true;
        }
      }
      Object.keys(feed.handlers).forEach((iface) => {
        const listeners = {};
        Object.keys(feed.handlers[iface]).forEach((key) => {
          listeners[key] = (v) => {
            if (!v) return;
            feed.handlers[iface][key](v);
            if (key === 'statusEngineSpeed2' || key === 'statusCarSpeed2')
              receive();
          };
        });
        Promise.resolve(ctx.signals.watch(iface, '1', listeners, ctx.log))
          .then((s) => subscriptions.push(s))
          .catch(() => ctx.log.warn('Signal unavailable: ' + iface));
      });
      if (c && queue) queue.flush();
      ctx.ui.onClick('BTN_HOME', () => {
        page = 0;
      });
      ctx.ui.onClick('BTN_TYRES', () => {
        page = 1;
      });
      ctx.ui.onClick('BTN_SYNC', () => {
        if (!queue) return;
        if (c) return queue.flush();
        code = null;
        if (feed.read(Date.now()).speed !== 0) {
          page = 3;
          return;
        }
        if (page !== 4) {
          page = 4;
          return;
        }
        try {
          if (fs.existsSync(keyFile)) {
            fs.unlinkSync(keyFile);
            const old = server;
            server = null;
            linkError = false;
            page = 0;
            if (old && old.listening) old.close();
            return;
          }
          const key = require('crypto').randomBytes(32).toString('hex');
          fs.writeFileSync(keyFile, key, { mode: 0o600, flag: 'wx' });
          enable(key);
          code = qr.encode(Buffer.from('AD3|' + key), { version: 8, ecl: 'M' });
          expires = Date.now() + 90000;
          page = 5;
        } catch (_) {
          page = 0;
          linkError = true;
        }
      });
      ctx.ui.onClick('BTN_EXPORT', () => {
        const at = Date.now(),
          now = feed.read(at);
        if (now.speed !== 0) {
          page = 3;
          return;
        }
        page = 2;
        frozen = Number.isFinite(now.rpm) ? Object.assign({ at }, now) : null;
        code = frozen
          ? qr.encode(Buffer.from(snap.serialize(frozen)), {
              version: 8,
              ecl: 'M',
            })
          : null;
      });
      ctx.loop('MAIN', 2, () => {
        const d = feed.read(Date.now()),
          q = queue ? queue.status() : { count: 0 };
        if (page === 5 && Date.now() >= expires) {
          page = 0;
          code = null;
        }
        if ([2, 4, 5].indexOf(page) !== -1 && d.speed !== 0) {
          code = null;
          page = 3;
        }
        const cv = ctx.canvas(1600, 520).clear('#09121f');
        const blue = '#78ddff',
          mint = '#8df2cd',
          white = '#f6faff',
          dim = '#afc3d8';
        const text = (s, x, y, z, col, bold) =>
          cv.text(s, x, y, z, col, { font: bold ? 'bold' : 'label' });
        const tile = (x, y, w, name, n, u, col) => {
          cv.roundRect(x, y, w, 153, 15, '#15263a');
          text(name, x + 24, y + 43, 26, dim);
          text(n, x + 24, y + 119, 54, col, true);
          cv.text(u, x + w - 24, y + 117, 26, dim, { align: 'right' });
        };
        cv.fillRect(30, 26, 9, 33, blue);
        text(
          'AUMENT   /   ' +
            (page === 0
              ? 'DRIVE'
              : page === 1
                ? 'TYRES'
                : page >= 4
                  ? 'SYNC'
                  : 'SNAPSHOT'),
          58,
          55,
          33,
          white,
          true
        );
        const label = fault
          ? 'STORAGE ERROR'
          : c
            ? q.state + '   /   ' + q.count + ' queued'
            : linkError
              ? 'SYNC ERROR'
              : server
                ? server.listening
                  ? 'SYNC ON'
                  : 'STARTING'
                : 'LOCAL ONLY';
        cv.text(label, 1565, 53, 25, fault ? '#ffbf79' : mint, {
          align: 'right',
          font: 'bold',
        });
        if (page === 0) {
          [
            ['Speed', d.speed, 'km/h'],
            ['Engine', d.rpm, 'rpm'],
            ['Oil', d.oil, 'C'],
            ['Coolant', d.coolant, 'C'],
            ['Fuel', d.fuel, 'L'],
            ['Range', d.range, 'km'],
            ['Odometer', d.odo, 'km'],
            ['Saved locally', q.count, '/ 240'],
          ].forEach((row, i) =>
            tile(
              30 + (i % 4) * 390,
              88 + Math.floor(i / 4) * 170,
              372,
              row[0],
              value(row[1]),
              row[2],
              i < 2 ? blue : white
            )
          );
        } else if (page === 1) {
          ['FL', 'FR', 'RL', 'RR'].forEach((k, i) => {
            const x = 30 + (i % 2) * 780,
              y = 88 + Math.floor(i / 2) * 170;
            tile(
              x,
              y,
              762,
              ['Front left', 'Front right', 'Rear left', 'Rear right'][i],
              value(d['p' + k], 2),
              'C',
              blue
            );
            text('bar', x + 225, y + 116, 27, dim);
            text(value(d['t' + k]), x + 520, y + 118, 46, white, true);
          });
        } else if (page === 4) {
          const off = fs.existsSync(keyFile);
          text(
            off ? 'Disconnect Mac?' : 'Connect your Mac?',
            50,
            160,
            48,
            white,
            true
          );
          text(
            off
              ? 'This removes the key and stops sharing.'
              : 'Share up to 240 saved samples and future readings with the paired Mac.',
            50,
            242,
            31,
            dim
          );
          text(
            off
              ? 'Records already on the Mac will remain there.'
              : 'Anyone with the QR and network access can read this log. Keep it private.',
            50,
            298,
            30,
            dim
          );
          text(
            off
              ? 'Press Sync again to disconnect. Home cancels.'
              : 'Press Sync again to enable. Home cancels.',
            50,
            406,
            34,
            blue,
            true
          );
        } else if (code && (page === 2 || page === 5)) {
          const size = code.size,
            step = 7;
          cv.fillRect(50, 81, (size + 8) * step, (size + 8) * step, '#ffffff');
          for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++)
              if (code.get(x, y))
                cv.fillRect(
                  50 + (x + 4) * step,
                  81 + (y + 4) * step,
                  step,
                  step,
                  '#000000'
                );
          if (page === 5) {
            text('Private pairing code', 520, 170, 46, white, true);
            text('Save a photo for setup on your Mac.', 520, 245, 32, blue);
            text(
              'QR hides in ' +
                Math.ceil((expires - Date.now()) / 1000) +
                ' s. The key stays active.',
              520,
              315,
              28,
              dim
            );
            text('Press Sync twice to revoke access.', 520, 377, 28, mint);
          } else {
            text('Saved snapshot', 520, 185, 46, white, true);
            text(
              new Date(frozen.at).toISOString().replace('T', ' ').slice(0, 19) +
                ' UTC',
              520,
              248,
              32,
              blue
            );
            text(
              'Copy the QR text to Aument Drive on your phone.',
              520,
              322,
              28,
              dim
            );
            text('No location or VIN included.', 520, 375, 27, mint);
          }
        } else {
          text('Snapshot unavailable', 60, 225, 48, white, true);
          text(
            'Park safely and wait for speed and RPM data.',
            60,
            308,
            32,
            dim
          );
        }
        if (page < 2)
          text(
            (last
              ? 'Last sample   ' +
                new Date(last.at).toISOString().slice(11, 19) +
                ' UTC'
              : 'Waiting for speed and RPM') +
              '     /     ' +
              (page === 1 ? 'Check readings against iDrive' : 'Read only'),
            42,
            473,
            26,
            dim
          );
        return ctx.ui.image('MAIN_GFX', cv);
      });
    },
  });
}
if (fs.existsSync(path.join(__dirname, 'kit', 'mgu.js')))
  boot(require('./kit/mgu'));
