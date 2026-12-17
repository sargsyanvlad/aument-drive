const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const dir = path.join(require('node:os').homedir(), '.aument-drive'),
  file = path.join(dir, 'config.json');
function valid(h) {
  return (
    require('node:net').isIPv4(h) &&
    h.startsWith('100.') &&
    +h.split('.')[1] >= 64 &&
    +h.split('.')[1] <= 127
  );
}
function load() {
  if (!fs.existsSync(file)) return null;
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!valid(cfg.host) || !/^[0-9a-f]{64}$/.test(cfg.key))
    throw Error('Invalid pairing');
  return cfg;
}
module.exports = { valid, load };
if (require.main === module) {
  process.umask(0o077);
  const [, , cmd, host, photo] = process.argv;
  if (cmd === 'key') {
    const cfg = load();
    if (!cfg) throw Error('Run npm run pair first');
    if (process.platform === 'darwin') {
      require('node:child_process').execFileSync('/usr/bin/pbcopy', {
        input: cfg.read,
      });
      console.log('Ключ просмотра в буфере обмена.');
    } else console.log(cfg.read);
  } else {
    if (!valid(host) || !photo)
      throw Error('npm run pair -- <MGU Tailscale IPv4> <QR.png or QR.jpg>');
    const b = fs.readFileSync(photo);
    const img =
      b[0] === 137
        ? require('pngjs').PNG.sync.read(b)
        : require('jpeg-js').decode(b, { maxResolutionInMP: 24 });
    const qr = require('jsqr')(
      new Uint8ClampedArray(img.data),
      img.width,
      img.height
    );
    if (!qr || !/^AD3\|[a-f0-9]{64}$/.test(qr.data))
      throw Error('Нужен QR из Sync. Обрежь фото вокруг кода с белой рамкой.');
    const secret = () => crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + secret();
    fs.writeFileSync(
      tmp,
      JSON.stringify({
        host,
        key: qr.data.slice(4),
        read: secret(),
        write: secret(),
      }),
      { mode: 0o600, flag: 'wx' }
    );
    fs.renameSync(tmp, file);
    console.log('Ключи обновлены. Перезапусти сервер и выполни npm run key.');
  }
}
