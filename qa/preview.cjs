'use strict';
const { headUnit } = require('../kit/tools/hu-stub');
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  assert = require('assert');
const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || 'preview');
if (!fs.existsSync(out)) fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aument-'));
let page = 'overview';
const hu = headUnit(path.join(root, 'dist/aument_drive'), {
  dataDir: dir,
  feed: true,
  fresh: true,
  image: async (name, cv) => {
    const b = Buffer.isBuffer(cv) ? cv : cv.png();
    assert(b.length > 3000);
    if (page === 'pair') {
      if (process.env.AD_TEST_QR)
        fs.writeFileSync(process.env.AD_TEST_QR, b, { mode: 0o600 });
      return;
    }
    fs.writeFileSync(path.join(out, page + '.png'), b);
  },
});
(async () => {
  hu.start();
  await new Promise((resolve) => setTimeout(resolve, 90));
  const pressure = {},
    temp = {};
  ['FL', 'FR', 'RL', 'RR'].forEach((k, i) => {
    pressure['actualValuePressureTyre' + k + 'H'] = [363, 362, 392, 390][i];
    temp['actualValueTemperatureTyre' + k + 'H'] = 67 + i;
  });
  const feed = (i, k, v) => hu.feed('de.bmw.infotainment.' + i, k, v);
  feed('vehicle.Vehicle', 'statusNewCurrentUnitsStatusExt', {
    unitOfMeasurementAirPressure: 3,
  });
  feed('vehicle.TPMS', 'statusTyrePressure', pressure);
  feed('vehicle.TPMS', 'statusTyreTemperature', temp);
  feed('vehicle.CDS', 'statusEngineTemperature', {
    temperatureEngineOilDrive: 148,
    temperatureEngineDrive: 141,
  });
  feed('KombiIF', 'statusRangeTankStatus', {
    fluidLevelFuelTank: 58,
    range: 453,
    mileageKilometre: 106284,
  });
  feed('vehicle.CDS', 'statusEngineSpeed2', {
    actualValueRPMEngineCrankshaft: 2820,
  });
  feed('vehicle.Vehicle2', 'statusCarSpeed2', {
    speedVehicleCentreOfGravity: 0,
  });
  const d = JSON.parse(fs.readFileSync(path.join(dir, 'pending.json')))[0];
  assert.equal(d.rpm, 705);
  assert.equal(d.pFL, 2.5);
  assert.equal(d.oil, 100);
  assert.equal(d.fuel, 58);
  await hu.loopFn();
  page = 'tyres';
  hu.handlers.BTN_TYRES();
  await hu.loopFn();
  page = 'qr';
  hu.handlers.BTN_EXPORT();
  await hu.loopFn();
  page = 'confirm';
  hu.handlers.BTN_SYNC();
  await hu.loopFn();
  assert(!fs.existsSync(path.join(dir, 'pair.key')));
  page = 'pair';
  hu.handlers.BTN_SYNC();
  await hu.loopFn();
  assert(fs.existsSync(path.join(dir, 'pair.key')));
  hu.handlers.BTN_SYNC();
  hu.handlers.BTN_SYNC();
  assert(!fs.existsSync(path.join(dir, 'pair.key')));
  hu.handlers.BTN_EXPORT();
  page = 'moving';
  feed('vehicle.Vehicle2', 'statusCarSpeed2', {
    speedVehicleCentreOfGravity: 640,
  });
  await hu.loopFn();
  if (fs.rmSync) fs.rmSync(dir, { recursive: true, force: true });
  console.log('Preview OK');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
