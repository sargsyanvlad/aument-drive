const test = require('node:test'),
  assert = require('node:assert/strict');
const {
  capture,
  serialize,
  fields,
} = require('../../apps/aument_drive/snapshot');
const spec = require('../../apps/aument_drive/app.json');
test('App subscriptions are read-only and match the manifest', () => {
  const { handlers } = capture();
  for (const [iface, map] of Object.entries(handlers)) {
    for (const k of Object.keys(map))
      assert.equal(spec.signals[iface][k], 'rs');
  }
  assert.deepEqual(
    Object.keys(handlers).sort(),
    Object.keys(spec.signals).sort()
  );
});
test('Units, missing data and expiry', () => {
  const { handlers, read } = capture();
  const unit =
    handlers['de.bmw.infotainment.vehicle.Vehicle']
      .statusNewCurrentUnitsStatusExt;
  const t = handlers['de.bmw.infotainment.vehicle.TPMS'];
  const pressure = (n) =>
    t.statusTyrePressure({ actualValuePressureTyreFLH: n });
  pressure(25);
  assert.equal(read(Date.now()).pFL, undefined);
  for (const [setting, value, bar] of [
    [1, 25, 2.5],
    ['PSI', 363, 2.5],
    [2, 2700, 2.7],
  ]) {
    unit({ unitOfMeasurementAirPressure: setting });
    assert.equal(read(Date.now()).pFL, undefined);
    pressure(value);
    assert.equal(read(Date.now()).pFL, bar);
  }
  pressure(65535);
  assert.equal(read(Date.now()).pFL, undefined);
  t.statusTyreTemperature({
    actualValueTemperatureTyreFLH: 65535,
    actualValueTemperatureTyreRRH: 58,
  });
  assert.deepEqual(read(Date.now()), { tRR: 18 });
  assert.deepEqual(read(Date.now() + 301000), {});
});
test('Rejected sensor values do not appear in QR', () => {
  const { handlers, read } = capture();
  handlers['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({
    range: 4095,
    fluidLevelFuelTank: 255,
    mileageKilometre: 16777215,
  });
  const cds = handlers['de.bmw.infotainment.vehicle.CDS'];
  cds.statusEngineSpeed2({ actualValueRPMEngineCrankshaft: 65535 });
  cds.statusEngineTemperature({
    temperatureEngineDrive: 255,
    temperatureEngineOilDrive: 147,
  });
  assert.deepEqual(read(Date.now()), { oil: 99 });
  const result = serialize({
    at: 1700000000000,
    speed: 0,
    rpm: 805,
    oil: 99,
    token: 'hidden',
    vin: 'private',
  });
  assert.equal(result.split('|').length, 17);
  assert(!result.includes('hidden') && !result.includes('private'));
  assert.equal(fields.length, 13);
});
