'use strict';
// Public kit signal scales. No diagnostic requests. Missing data stays missing.
const fields = [
  'oil',
  'coolant',
  'fuel',
  'range',
  'odo',
  'pFL',
  'pFR',
  'pRL',
  'pRR',
  'tFL',
  'tFR',
  'tRL',
  'tRR',
];
const wheels = ['FL', 'FR', 'RL', 'RR'];
function capture() {
  const values = {},
    times = {};
  let unit = null;
  function put(key, raw, factor, offset, lo, hi) {
    const n = Number.isFinite(raw) ? raw * factor + offset : NaN;
    if (!Number.isFinite(n) || n < lo || n > hi) {
      delete values[key];
      delete times[key];
      return;
    }
    values[key] = Math.round(n * 100) / 100;
    times[key] = Date.now();
  }
  const handlers = {
    'de.bmw.infotainment.vehicle.CDS': {
      statusEngineSpeed2: (v) =>
        put('rpm', v.actualValueRPMEngineCrankshaft, 0.25, 0, 0, 10000),
      statusEngineTemperature: (v) => {
        put('oil', v.temperatureEngineOilDrive, 1, -48, -48, 200);
        put('coolant', v.temperatureEngineDrive, 1, -48, -48, 200);
      },
    },
    'de.bmw.infotainment.vehicle.Vehicle2': {
      statusCarSpeed2: (v) =>
        put('speed', v.speedVehicleCentreOfGravity, 1 / 64, 0, 0, 350),
    },
    'de.bmw.infotainment.KombiIF': {
      statusRangeTankStatus: (v) => {
        put('fuel', v.fluidLevelFuelTank, 1, 0, 0, 120);
        put('range', v.range, 1, 0, 0, 2500);
        put('odo', v.mileageKilometre, 1, 0, 0, 2999999);
      },
    },
    'de.bmw.infotainment.vehicle.Vehicle': {
      statusNewCurrentUnitsStatusExt: (v) => {
        const key = v.unitOfMeasurementAirPressure;
        const next =
          { 1: 'BAR', 2: 'KPA', 3: 'PSI', BAR: 'BAR', KPA: 'KPA', PSI: 'PSI' }[
            key
          ] || null;
        if (next !== unit) wheels.forEach((k) => delete values['p' + k]);
        unit = next;
      },
    },
    'de.bmw.infotainment.vehicle.TPMS': {
      statusTyrePressure: (v) =>
        wheels.forEach((k) => {
          const factor = { BAR: 0.1, KPA: 0.001, PSI: 0.1 / 14.5038 }[unit];
          put('p' + k, v['actualValuePressureTyre' + k + 'H'], factor, 0, 0, 6);
        }),
      statusTyreTemperature: (v) =>
        wheels.forEach((k) =>
          put(
            't' + k,
            v['actualValueTemperatureTyre' + k + 'H'],
            1,
            -40,
            -40,
            150
          )
        ),
    },
  };
  function read(now) {
    const obj = {};
    Object.keys(values).forEach((k) => {
      const age = now - times[k],
        max = k === 'speed' || k === 'rpm' ? 30000 : 300000;
      if (age >= 0 && age <= max) obj[k] = values[k];
    });
    return obj;
  }
  return { handlers, read };
}
function serialize(d) {
  return (
    'AD2|' +
    ['at', 'speed', 'rpm']
      .concat(fields)
      .map((k) => (Number.isFinite(d[k]) ? d[k] : ''))
      .join('|')
  );
}
module.exports = { fields, capture, serialize };
