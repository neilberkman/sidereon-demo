import assert from "node:assert/strict";
import test from "node:test";
import { formatCivil, receptionInstant } from "../src/reception-time.js";

const ABMF_EPOCH = { year: 2026, month: 6, day: 24, hour: 15, minute: 32, second: 0 };

test("ABMF epoch is GPS time: 315,120 s of week, fractional day 175.647222", () => {
  const t = receptionInstant(ABMF_EPOCH, "GPST", 18);
  assert.equal(t.gpsWeek, 2424);
  assert.equal(t.gpsSecondOfWeekS, 315120);
  assert.equal(t.gpsSecondOfDayS, 55920);
  assert.equal(t.gpsDayOfYear.toFixed(6), "175.647222");
  assert.equal(t.gpsJ2000S, 835587120);
});

test("UTC is GPS time minus the leap-second count, applied once", () => {
  const t = receptionInstant(ABMF_EPOCH, "GPST", 18);
  assert.equal(formatCivil(t.file), "2026-06-24 15:32:00");
  assert.ok(t.utc);
  assert.equal(formatCivil(t.utc), "2026-06-24 15:31:42");
});

test("fractional seconds carry into GPS and UTC", () => {
  const t = receptionInstant({ ...ABMF_EPOCH, second: 30.5 }, "GPST", 18);
  assert.equal(t.gpsSecondOfWeekS, 315150.5);
  assert.equal(t.gpsSecondOfDayS, 55950.5);
  assert.ok(t.utc);
  assert.equal(formatCivil(t.utc), "2026-06-24 15:32:12.5");
});

test("a sub-microsecond fraction survives the GPS and UTC conversions", () => {
  const t = receptionInstant({ ...ABMF_EPOCH, second: 0.0000001 }, "GPST", 18);
  assert.equal(formatCivil(t.file), "2026-06-24 15:32:00.0000001");
  assert.ok(t.utc);
  assert.equal(formatCivil(t.utc), "2026-06-24 15:31:42.0000001");
  assert.equal(t.gpsSecondOfWeekS, 315120.0000001);
  assert.equal(t.gpsSecondOfDayS, 55920.0000001);
  assert.equal(t.gpsDayOfYear, 175 + 55920.0000001 / 86400);
  // Near 8.4e8 s doubles are about 1.2e-7 s apart: the count is the nearest
  // double to the exact instant, not the whole second.
  assert.equal(t.gpsJ2000S, 835587120 + 0.0000001);
  assert.notEqual(t.gpsJ2000S, 835587120);
});

test("a UTC-stamped file keeps its fraction on the way to GPS time", () => {
  const t = receptionInstant({ ...ABMF_EPOCH, minute: 31, second: 42.0000001 }, "UTC", 18);
  assert.equal(t.gpsSecondOfWeekS, 315120.0000001);
  assert.ok(t.utc);
  assert.equal(formatCivil(t.utc), "2026-06-24 15:31:42.0000001");
});

test("a UTC-stamped file reaches the same GPS instant", () => {
  const t = receptionInstant({ ...ABMF_EPOCH, minute: 31, second: 42 }, "UTC", 18);
  assert.equal(t.gpsSecondOfWeekS, 315120);
});

test("an unknown leap-second count leaves UTC unknown and refuses UTC input", () => {
  const t = receptionInstant(ABMF_EPOCH, "GPST", null);
  assert.equal(t.gpsSecondOfWeekS, 315120);
  assert.equal(t.utc, null);
  assert.throws(() => receptionInstant(ABMF_EPOCH, "UTC", null), /leap-second/);
});
