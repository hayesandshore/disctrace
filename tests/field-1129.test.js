// The eight recordings of the field test of 29 Nov 2026 (throws 11 to 18).
// Distances are from the GPS app used that day, types from its labels and the
// videos. Time in the air was read from video for throws 14 (0.70 s, give or
// take 0.03) and 17 (1.62 s, give or take 0.05).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { parseCapturedText } from "../js/protocol.js";
import { analyseFlight } from "../js/flight.js";
import { flightStats, historyLine, triggerNote } from "../js/view.js";

const rowsOf = (n) => parseCapturedText(
  readFileSync(new URL(`./fixtures/field-2026-11-29/throw-${n}.csv`, import.meta.url), "utf8"),
).rows;
const read = (n) => analyseFlight(rowsOf(n), { radiusMm: 26.8 });
const FEET_PER_M = 1 / 0.3048;

const within = (actual, expected, tolerance, what = "value") =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);

// Full throws ------------------------------------------------------------------------------

const THROWS = [
  { n: 11, type: "backhand", complete: true, flightS: 2.72, spinRpm: 740, gpsFt: 141, face: "up" },
  { n: 12, type: "backhand", complete: false, flightS: 3.23, spinRpm: 746, startedEarlyS: 1.8 },
  { n: 13, type: "backhand", complete: true, flightS: 2.55, spinRpm: 486, gpsFt: 82, face: "up" },
  { n: 15, type: "overhand", complete: true, flightS: 1.62, spinRpm: 455, face: "down" },
  { n: 16, type: "forehand", complete: false, flightS: 2.11, spinRpm: 434, gpsFt: 95, startedEarlyS: 2.9 },
  { n: 17, type: "backhand", complete: true, flightS: 1.66, spinRpm: 188, gpsFt: 37, face: "up" },
];

for (const expected of THROWS) {
  const ending = expected.complete ? "to the landing" : "cut short by the 5-second window";
  test(`29 Nov throw ${expected.n}: ${expected.type}, read ${ending}`, () => {
    const flight = read(expected.n);
    assert.equal(flight.found, true);
    assert.equal(flight.complete, expected.complete);
    assert.equal(flight.type, expected.type);
    within(flight.flightS, expected.flightS, 0.03, "time in the air");
    within(flight.spinReleaseRpm, expected.spinRpm, expected.spinRpm * 0.02, "spin at release");
    if (expected.complete) {
      assert.equal(flight.landing.face, expected.face);
      if (expected.gpsFt) within(flight.distanceM * FEET_PER_M, expected.gpsFt, 15, "distance in feet");
    } else {
      assert.equal(flight.landing, null);
      if (expected.gpsFt) assert.ok(flight.distanceM * FEET_PER_M < expected.gpsFt, "a cut-short distance is a lower bound");
    }
  });
}

test("29 Nov throws 12 and 16: the page says the recording was set off early and gives lower bounds", () => {
  for (const { n, startedEarlyS } of THROWS.filter((each) => each.startedEarlyS)) {
    const flight = read(n);
    within(flight.releaseS, startedEarlyS, 0.1, `throw ${n} release`);
    assert.match(triggerNote(flight), /set the pod off early/);
    const stats = Object.fromEntries(flightStats(flight).map((stat) => [stat.name, stat]));
    assert.match(stats["Estimated distance"].value, /^At least \d+ ft$/);
    assert.match(stats["Time in air"].value, /^Over \d\.\d\d s$/);
    assert.match(historyLine(flight), /at least \d+ ft/);
  }
});

test("29 Nov throws that started on time carry no early-start warning", () => {
  for (const n of [11, 13, 15, 17]) assert.equal(triggerNote(read(n)), null, `throw ${n}`);
});

// Putts --------------------------------------------------------------------------------------
// Throws 14 and 18 were putts from 18 ft and 13 ft that went in the basket.
// Their pushes peak under the 5 g a full throw needs. The first knock is the
// chains; the drop into the tray comes about 0.3 s later.

const PUTTS = [
  { n: 14, flightS: 0.72, spinRpm: 149, landS: 0.89 },
  { n: 18, flightS: 0.58, spinRpm: 102, landS: 0.74 },
];

for (const expected of PUTTS) {
  test(`29 Nov throw ${expected.n}: a putt is found, timed to the chains, with its spin from the gyro`, () => {
    const flight = read(expected.n);
    assert.equal(flight.found, true);
    assert.equal(flight.gentle, true);
    assert.equal(flight.complete, true);
    assert.equal(flight.type, "backhand");
    within(flight.flightS, expected.flightS, 0.04, "time in the air");
    within(flight.landS, expected.landS, 0.03, "first knock");
    within(flight.spinReleaseRpm, expected.spinRpm, 2, "spin at release");
    within(flight.spinLandRpm, expected.spinRpm, 3, "spin at the chains");
    assert.ok(flight.landing.peakG > 5, `knock of ${flight.landing.peakG} g`);
  });

  test(`29 Nov throw ${expected.n}: a putt gets no distance, speed or sensor-distance suggestion`, () => {
    const flight = read(expected.n);
    assert.equal(flight.distanceM, null);
    assert.equal(flight.dragIntegral, null);
    assert.equal(flight.releaseSpeedMps, null);
    assert.ok(flight.speedMps.every((value) => value === null));
    assert.equal(flight.radius, null);
  });

  test(`29 Nov throw ${expected.n}: the spin through a putt follows the gyro row by row`, () => {
    const rows = rowsOf(expected.n);
    const flight = analyseFlight(rows, { radiusMm: 26.8 });
    const inAir = flight.spinRpm.filter((value) => value !== null);
    assert.ok(inAir.length >= 40, `${inAir.length} rows in the air`);
    for (const value of inAir) within(value, expected.spinRpm, expected.spinRpm * 0.06, "spin in the air");
    rows.forEach((row, i) => {
      if (row.t < flight.releaseS * 1000 || row.t > flight.landS * 1000) assert.equal(flight.spinRpm[i], null);
    });
  });
}

test("29 Nov putts: a wrong sensor distance does not move a putt's spin", () => {
  for (const { n } of PUTTS) {
    assert.equal(analyseFlight(rowsOf(n), { radiusMm: 34.6 }).spinReleaseRpm, read(n).spinReleaseRpm, `throw ${n}`);
  }
});

test("29 Nov throw 17: a putt thrown with a full push is still read as a throw", () => {
  const flight = read(17);
  assert.equal(flight.gentle, false);
  within(flight.distanceM * FEET_PER_M, 28, 2, "distance in feet");
});

test("29 Nov: none of the six full throws is called a putt", () => {
  for (const { n } of THROWS) assert.equal(read(n).gentle, false, `throw ${n}`);
});

test("29 Nov putts on the throw page: called a putt, with no distance or speed", () => {
  const stats = Object.fromEntries(flightStats(read(14)).map((stat) => [stat.name, stat]));
  assert.equal(stats["Throw type"].value, "Putt");
  assert.match(stats["Throw type"].small, /gentle throw with backhand spin/);
  assert.equal(stats["Estimated distance"].value, "Not estimated");
  assert.match(stats["Estimated distance"].small, /too gentle/);
  assert.equal(stats["Speed at release"].value, "Not estimated");
  assert.equal(stats["Spin at release"].value, "150 RPM");        // 149.6
  assert.match(stats["Spin at release"].small, /read by the gyro/);
  assert.match(stats["Time in air"].value, /^0\.7\d s$/);
  assert.match(stats["Time in air"].small, /first knock/);
  assert.equal(historyLine(read(18)), "Putt");
});
