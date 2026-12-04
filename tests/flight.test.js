import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { G, DEFAULT_OFFSET_G } from "../js/metrics.js";
import { HEADER_9, parseCapturedText } from "../js/protocol.js";
import { simulateCapture } from "../js/transport-sim.js";
import { analyseFlight, tuneDragConstant, DEFAULT_DRAG_CONSTANT, MIN_TUNING_THROWS } from "../js/flight.js";

const RAD_PER_RPM = Math.PI / 30;
const GYRO_CLIP_RAD_S = 40.03;        // where the raw gyro reading stops
const GYRO_FLAG_RAD_S = (1900 * Math.PI) / 180;
const OFFSET = DEFAULT_OFFSET_G;

const within = (actual, expected, tolerance, what = "value") =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);

/** A throw as the pod would record it, in the sensor's own frame.
 *  - Before the pull the disc is held still.
 *  - The pull ramps the in-plane reading up to `pullG` and the spin up to `spinRpm`.
 *  - In flight the sensor feels the spin's inward pull (fixed in its frame),
 *    air drag (fixed in space, so it circles at minus the spin rate) and lift
 *    along z. Gravity is not felt in flight.
 *  - Landing is one hard sample, then the disc lies still. */
function throwCapture({
  spinRpm = 600, radiusMm = 26.8, releaseMs = 200, flightMs = 2500, pullMs = 120, pullG = 22,
  dragG = () => 0.2, liftG = -0.7, from = -300, to = 5000, stepMs = 10, offset = OFFSET, restZ = -1,
  landingG = 20, wobble = () => 0, wobbleHz = 8, tilt = [0, 0], rollMs = 0,
} = {}) {
  const w = spinRpm * RAD_PER_RPM;
  const centripetal = (w * w * radiusMm) / 1000 / G;
  const landMs = releaseMs + flightMs;
  const rows = [];
  for (let t = from; t <= to; t += stepMs) {
    let ax = offset.ax;
    let ay = offset.ay;
    let az = offset.az + restZ;
    let gz = 0;
    let gx = 0;
    let gy = 0;
    if (t >= releaseMs - pullMs && t < releaseMs) {
      const part = (t - (releaseMs - pullMs)) / pullMs;
      ax += -0.42 * pullG * part;
      ay += -0.91 * pullG * part;
      gz = w * part;
      az = offset.az + (typeof liftG === "function" ? liftG(0) : liftG) * part;
    } else if (t >= releaseMs && t < landMs) {
      const s = (t - releaseMs) / 1000;
      const drag = dragG(s);
      const phase = -w * s;
      ax += -0.42 * centripetal + drag * Math.cos(phase);
      ay += -0.91 * centripetal + drag * Math.sin(phase);
      az = offset.az + (typeof liftG === "function" ? liftG(s) : liftG);
      gz = w;
      gx = tilt[0] + wobble(s) * Math.cos(2 * Math.PI * wobbleHz * s);
      gy = tilt[1] + wobble(s) * Math.sin(2 * Math.PI * wobbleHz * s);
    } else if (t >= landMs && t < landMs + stepMs) {
      az = offset.az - landingG;
      ax += 6;
    } else if (t >= landMs && t < landMs + rollMs) {
      gz = 5;       // skipping or rolling on the ground
      gx = 1;
    }
    const clipped = Math.max(-GYRO_CLIP_RAD_S, Math.min(GYRO_CLIP_RAD_S, gz));
    const nearLimit = Math.abs(clipped) >= GYRO_FLAG_RAD_S;
    rows.push({
      t, ax, ay, az, gx, gy, gz: clipped,
      rpm: nearLimit ? null : clipped / RAD_PER_RPM, nearLimit, imu: null,
    });
  }
  return rows;
}

// Finding the flight -----------------------------------------------------------------

test("finds the release and the landing of a throw", () => {
  const flight = analyseFlight(throwCapture({ releaseMs: 200, flightMs: 2500 }), { radiusMm: 26.8 });
  assert.equal(flight.found, true);
  assert.equal(flight.complete, true);
  within(flight.releaseS, 0.2, 0.03, "release");
  within(flight.landS, 2.7, 0.02, "landing");
  within(flight.flightS, 2.5, 0.04, "flight time");
});

test("a throw late in the recording is still found", () => {
  const flight = analyseFlight(throwCapture({ releaseMs: 2500, flightMs: 2000 }), { radiusMm: 26.8 });
  within(flight.releaseS, 2.5, 0.03, "release");
  within(flight.flightS, 2.0, 0.04, "flight time");
});

test("a recording where the disc was only held finds no throw", () => {
  const rows = throwCapture({ releaseMs: 9000 });   // the pull never starts inside the recording
  assert.deepEqual(analyseFlight(rows, { radiusMm: 26.8 }), { found: false });
});

test("a gentle hand spin is not called a throw", () => {
  // Spun up by hand and left to run down: no knock ends it. With a knock it would be a putt.
  const rows = gentleCapture({ spinRpm: 124, pushG: 2.9, flightMs: 600, knock: false, fadeMs: 1500 });
  assert.equal(analyseFlight(rows, { radiusMm: 26.8 }).found, false);
});

test("a capture too short to hold a throw finds none and does not fail", () => {
  assert.deepEqual(analyseFlight([], { radiusMm: 26.8 }), { found: false });
  assert.deepEqual(analyseFlight(throwCapture().slice(0, 3), { radiusMm: 26.8 }), { found: false });
});

test("a recording that ends in mid-flight is marked incomplete and runs to its last row", () => {
  const rows = throwCapture({ releaseMs: 200, flightMs: 6000, to: 3000 });
  const flight = analyseFlight(rows, { radiusMm: 26.8 });
  assert.equal(flight.found, true);
  assert.equal(flight.complete, false);
  within(flight.landS, 3.0, 0.011, "end of recording");
});

test("flight is timed from the rows' own clock, so a slower sample rate still works", () => {
  const flight = analyseFlight(throwCapture({ stepMs: 20, flightMs: 2400 }), { radiusMm: 26.8 });
  within(flight.flightS, 2.4, 0.06, "flight time");
});

// Spin -----------------------------------------------------------------------------------

test("spin at release and at landing come from the accelerometer, offset removed", () => {
  const flight = analyseFlight(throwCapture({ spinRpm: 680 }), { radiusMm: 26.8 });
  within(flight.spinReleaseRpm, 680, 7, "spin at release");
  within(flight.spinLandRpm, 680, 7, "spin at landing");
});

test("air drag circling in the sensor's frame does not disturb the spin reading", () => {
  const flight = analyseFlight(throwCapture({ spinRpm: 400, dragG: () => 0.35 }), { radiusMm: 26.8 });
  within(flight.spinReleaseRpm, 400, 4, "spin at release");
});

test("spin direction is the sign of gyro z during the flight", () => {
  assert.equal(analyseFlight(throwCapture({ spinRpm: 600 }), { radiusMm: 26.8 }).spinSign, 1);
  assert.equal(analyseFlight(throwCapture({ spinRpm: -600 }), { radiusMm: 26.8 }).spinSign, -1);
});

test("spin at landing is not given when the recording ended first", () => {
  const flight = analyseFlight(throwCapture({ flightMs: 6000, to: 3000 }), { radiusMm: 26.8 });
  assert.equal(flight.spinLandRpm, null);
  within(flight.spinReleaseRpm, 600, 6, "spin at release");
});

test("a flight the gyro can read gives the sensor's real distance from the centre", () => {
  const rows = throwCapture({ spinRpm: 350, radiusMm: 31 });     // 350 RPM is under the gyro's raw ceiling
  const { radius } = analyseFlight(rows, { radiusMm: 26.8 });
  within(radius.radiusMm, 31, 0.2, "sensor distance");
  assert.ok(radius.samples >= 100, `only ${radius.samples} samples`);
});

test("no sensor distance is offered when the gyro was at its ceiling for the whole flight", () => {
  assert.equal(analyseFlight(throwCapture({ spinRpm: 680 }), { radiusMm: 26.8 }).radius, null);
});

// Throw type -----------------------------------------------------------------------------

test("positive spin with lift on the usual face is a backhand", () => {
  const flight = analyseFlight(throwCapture({ spinRpm: 680, liftG: -0.6 }), { radiusMm: 26.8 });
  assert.equal(flight.type, "backhand");
  assert.equal(flight.inverted, false);
});

test("negative spin with lift on the usual face is a forehand", () => {
  assert.equal(analyseFlight(throwCapture({ spinRpm: -470, liftG: -0.7 }), { radiusMm: 26.8 }).type, "forehand");
});

test("lift on the opposite face is an overhand, whichever way the disc spins", () => {
  const tomahawk = analyseFlight(throwCapture({ spinRpm: -500, liftG: 1.0, restZ: 1 }), { radiusMm: 26.8 });
  assert.equal(tomahawk.type, "overhand");
  assert.equal(tomahawk.inverted, true);
  assert.equal(analyseFlight(throwCapture({ spinRpm: 500, liftG: 1.0, restZ: 1 }), { radiusMm: 26.8 }).type, "overhand");
});

test("a left-handed thrower's backhand and forehand are mirrored", () => {
  const left = { radiusMm: 26.8, handedness: "left" };
  assert.equal(analyseFlight(throwCapture({ spinRpm: 680 }), left).type, "forehand");
  assert.equal(analyseFlight(throwCapture({ spinRpm: -470 }), left).type, "backhand");
  assert.equal(analyseFlight(throwCapture({ spinRpm: -500, liftG: 1.0 }), left).type, "overhand");
});

test("a flat throw with little lift just after release is not called an overhand", () => {
  const lift = (s) => (s < 0.3 ? 0.3 : -0.5);      // as in the 127 ft backhand of 27 Nov
  assert.equal(analyseFlight(throwCapture({ spinRpm: 680, liftG: lift }), { radiusMm: 26.8 }).type, "backhand");
});

// Distance -------------------------------------------------------------------------------
// Air drag shows in the in-plane reading as a force fixed in space. Airspeed is
// taken as K * sqrt(drag in g) and added up from release to landing.

test("steady drag for the whole flight gives K x sqrt(drag) x flight time", () => {
  const rows = throwCapture({ spinRpm: 600, dragG: () => 0.25, flightMs: 2500 });
  const flight = analyseFlight(rows, { radiusMm: 26.8, dragConstant: 28 });
  within(flight.dragIntegral, 0.5 * 2.5, 0.04, "drag integral");
  within(flight.distanceM, 28 * 0.5 * 2.5, 1.2, "distance");
});

test("drag that fades through the flight is added up as it goes", () => {
  const rows = throwCapture({ spinRpm: 600, dragG: (s) => (0.6 - 0.1 * s) ** 2, flightMs: 2500 });
  const flight = analyseFlight(rows, { radiusMm: 26.8, dragConstant: 28 });
  within(flight.distanceM, 28 * (0.6 * 2.5 - 0.05 * 2.5 ** 2), 1.2, "distance");
});

test("distance scales with the drag constant, and has a default", () => {
  const rows = throwCapture({ dragG: () => 0.25 });
  const base = analyseFlight(rows, { radiusMm: 26.8, dragConstant: 28 }).distanceM;
  within(analyseFlight(rows, { radiusMm: 26.8, dragConstant: 14 }).distanceM, base / 2, 1e-9, "half the constant");
  within(analyseFlight(rows, { radiusMm: 26.8 }).distanceM, (base * DEFAULT_DRAG_CONSTANT) / 28, 1e-9, "default constant");
});

test("drag is read the same whichever way the disc spins", () => {
  const rows = throwCapture({ spinRpm: -470, dragG: () => 0.16, flightMs: 3000 });
  within(analyseFlight(rows, { radiusMm: 26.8, dragConstant: 28 }).distanceM, 28 * 0.4 * 3, 1.2, "distance");
});

test("a wrong sensor-distance setting does not change the distance", () => {
  const rows = throwCapture({ spinRpm: 680, dragG: (s) => 0.3 - 0.05 * s });
  const right = analyseFlight(rows, { radiusMm: 26.8 }).distanceM;
  within(analyseFlight(rows, { radiusMm: 34.6 }).distanceM, right, 0.3, "distance at 34.6 mm");
  within(analyseFlight(rows, { radiusMm: 20 }).distanceM, right, 0.3, "distance at 20 mm");
});

test("a recording that ended in mid-flight gives the distance so far", () => {
  const rows = throwCapture({ releaseMs: 200, flightMs: 6000, to: 3000, dragG: () => 0.25 });
  const flight = analyseFlight(rows, { radiusMm: 26.8, dragConstant: 28 });
  within(flight.distanceM, 28 * 0.5 * 2.8, 1.2, "distance so far");
});

test("a flight too short to read drag from has no distance", () => {
  const flight = analyseFlight(throwCapture({ flightMs: 600 }), { radiusMm: 26.8 });
  assert.equal(flight.found, true);
  assert.equal(flight.distanceM, null);
});

// Speed --------------------------------------------------------------------------------
// The same reading as distance: airspeed is K * sqrt(drag in g) at each moment.

const MPH_PER_MPS = 2.23694;

test("speed after release is K x sqrt(drag) at the first reading of the flight", () => {
  const flight = analyseFlight(throwCapture({ dragG: () => 0.25 }), { radiusMm: 26.8, dragConstant: 28 });
  within(flight.releaseSpeedMps, 14, 0.5, "speed after release");
});

test("speed through the flight follows the drag as it fades", () => {
  const rows = throwCapture({ releaseMs: 200, flightMs: 2500, dragG: (s) => (0.6 - 0.1 * s) ** 2 });
  const flight = analyseFlight(rows, { radiusMm: 26.8, dragConstant: 28 });
  assert.equal(flight.speedMps.length, rows.length);
  const at = (ms) => flight.speedMps[rows.findIndex((row) => row.t === ms)];
  within(at(1200), 28 * 0.5, 0.6, "speed one second into the flight");
  within(at(2200), 28 * 0.4, 0.6, "speed two seconds into the flight");
});

test("speed is only given between release and landing", () => {
  const rows = throwCapture({ releaseMs: 200, flightMs: 2500 });
  const { speedMps } = analyseFlight(rows, { radiusMm: 26.8 });
  rows.forEach((row, i) => {
    if (row.t < 150 || row.t > 2750) assert.equal(speedMps[i], null, `speed at ${row.t} ms`);
    if (row.t > 250 && row.t < 2650) assert.ok(speedMps[i] > 0, `no speed at ${row.t} ms`);
  });
});

test("the speed curve adds up to the distance", () => {
  const rows = throwCapture({ dragG: (s) => 0.3 - 0.05 * s });
  const flight = analyseFlight(rows, { radiusMm: 26.8 });
  let travelled = 0;
  for (let i = 1; i < rows.length; i++) {
    if (flight.speedMps[i] !== null && flight.speedMps[i - 1] !== null) {
      travelled += ((flight.speedMps[i] + flight.speedMps[i - 1]) / 2) * ((rows[i].t - rows[i - 1].t) / 1000);
    }
  }
  within(travelled, flight.distanceM, flight.distanceM * 0.02, "area under the speed curve");
});

test("a flight too short to read drag from has no speed", () => {
  const flight = analyseFlight(throwCapture({ flightMs: 600 }), { radiusMm: 26.8 });
  assert.equal(flight.releaseSpeedMps, null);
  assert.ok(flight.speedMps.every((value) => value === null));
});

// Real captures --------------------------------------------------------------------------
// Six throws from the field test of 27 Nov 2026 (firmware 1.0). The type and
// distance come from the GPS app used that day; flight time and spin from a
// separate analysis of the same files, with Throw 8's flight time also read
// from video (about 3.7 s).

const fieldRows = (n) => parseCapturedText(
  readFileSync(new URL(`./fixtures/field-2026-11-27/throw-${n}.csv`, import.meta.url), "utf8"),
).rows;
const FEET_PER_M = 1 / 0.3048;

const FIELD = [
  { n: 4, type: "backhand", gpsFt: 60, flightS: 2.07, spinRpm: 390, radiusMm: 26.8, mph: 22, wobble: [219, 28], restS: null, face: null },
  { n: 5, type: "backhand", gpsFt: 127, flightS: 2.85, spinRpm: 681, radiusMm: null, mph: 37.5, wobble: [419, 17], restS: 1.1, face: "up" },
  { n: 6, type: "overhand", gpsFt: 104, flightS: 2.21, spinRpm: 506, radiusMm: null, mph: 34, wobble: [568, 385], restS: 1.79, face: "down" },
  { n: 7, type: "forehand", gpsFt: 62, flightS: 2.46, spinRpm: 363, radiusMm: 26.7, mph: 26.5, wobble: [790, 50], restS: 1.59, face: "up" },
  { n: 8, type: "forehand", gpsFt: 97, flightS: 3.69, spinRpm: 466, radiusMm: null, mph: 34, wobble: [826, 13], restS: null, face: null },
];

for (const expected of FIELD) {
  test(`field throw ${expected.n}: ${expected.type}, ${expected.gpsFt} ft`, () => {
    const flight = analyseFlight(fieldRows(expected.n), { radiusMm: 26.8 });
    assert.equal(flight.found, true);
    assert.equal(flight.complete, true);
    assert.equal(flight.type, expected.type);
    within(flight.flightS, expected.flightS, 0.03, "flight time");
    within(flight.spinReleaseRpm, expected.spinRpm, expected.spinRpm * 0.02, "spin at release");
    within(flight.distanceM * FEET_PER_M, expected.gpsFt, 15, "distance in feet");
    within(flight.releaseSpeedMps * MPH_PER_MPS, expected.mph, 1.5, "speed after release in mph");
    within(flight.wobble.releaseDps, expected.wobble[0], expected.wobble[0] * 0.08, "wobble at release");
    within(flight.wobble.landDps, expected.wobble[1], Math.max(5, expected.wobble[1] * 0.08), "wobble before landing");
    assert.equal(flight.landing.face, expected.face);
    if (expected.restS === null) assert.equal(flight.landing.restS, null);
    else within(flight.landing.restS, expected.restS, 0.1, "time to rest");
    if (expected.radiusMm === null) assert.equal(flight.radius, null);
    else within(flight.radius.radiusMm, expected.radiusMm, 0.3, "sensor distance");
  });
}

test("field throw 9: the recording ended during the wind-up, so no throw is found", () => {
  assert.deepEqual(analyseFlight(fieldRows(9), { radiusMm: 26.8 }), { found: false });
});

test("field throws: a sensor distance of 34.6 mm moves no distance by more than a foot", () => {
  for (const { n } of FIELD) {
    const right = analyseFlight(fieldRows(n), { radiusMm: 26.8 }).distanceM;
    within(analyseFlight(fieldRows(n), { radiusMm: 34.6 }).distanceM * FEET_PER_M, right * FEET_PER_M, 1, `throw ${n}`);
  }
});

test("field throw 4 cut off before its landing is incomplete, with a shorter distance", () => {
  const rows = fieldRows(4).filter((row) => row.t < 4000);     // it landed at 4.57 s
  const cut = analyseFlight(rows, { radiusMm: 26.8 });
  assert.equal(cut.complete, false);
  assert.equal(cut.type, "backhand");
  assert.ok(cut.distanceM < analyseFlight(fieldRows(4), { radiusMm: 26.8 }).distanceM);
});

// Wobble ---------------------------------------------------------------------------------
// Off-axis turning seen by gyro x and y. A steady reading there is only the
// board sitting a few degrees off the spin axis, and is taken out.

const DEG_PER_RAD = 180 / Math.PI;

test("wobble at release is the off-axis turning rate with the steady tilt taken out", () => {
  const flight = analyseFlight(throwCapture({ spinRpm: 600, wobble: () => 6, tilt: [2, -3] }), { radiusMm: 26.8 });
  within(flight.wobble.releaseDps, 6 * DEG_PER_RAD, 18, "wobble rate");
  // A flat disc wobbling at w_t while spinning at w_s is tilted by atan(w_t / 2 w_s).
  within(flight.wobble.releaseDeg, Math.atan(6 / (2 * 600 * RAD_PER_RPM)) * DEG_PER_RAD, 0.2, "wobble angle");
});

test("a wobble that dies away reports when it settled", () => {
  const flight = analyseFlight(throwCapture({ wobble: (s) => 10 * Math.exp(-s / 0.3) }), { radiusMm: 26.8 });
  within(flight.wobble.settleS, 0.55, 0.2, "settling time");
  assert.ok(flight.wobble.landDps < 20, `still ${flight.wobble.landDps} deg/s at landing`);
});

test("a wobble that lasts the whole flight has no settling time", () => {
  const flight = analyseFlight(throwCapture({ wobble: () => 6 }), { radiusMm: 26.8 });
  assert.equal(flight.wobble.settleS, null);
  within(flight.wobble.landDps, 6 * DEG_PER_RAD, 18, "wobble before landing");
});

test("a clean release reads next to no wobble and settles at once", () => {
  const flight = analyseFlight(throwCapture({ tilt: [2, -3] }), { radiusMm: 26.8 });
  assert.ok(flight.wobble.releaseDps < 5, `wobble ${flight.wobble.releaseDps}`);
  assert.ok(flight.wobble.settleS <= 0.2, `settled at ${flight.wobble.settleS}`);
});

// Landing --------------------------------------------------------------------------------

test("landing reports how hard the disc hit, and when and which way up it came to rest", () => {
  const { landing } = analyseFlight(throwCapture({ landingG: 20, rollMs: 800 }), { radiusMm: 26.8 });
  within(landing.peakG, 20.9, 0.5, "hardest knock");
  within(landing.restS, 0.8, 0.06, "time to rest");
  assert.equal(landing.face, "up");
});

test("a disc that comes to rest upside down says so", () => {
  const { landing } = analyseFlight(throwCapture({ liftG: 1.0, restZ: 1, rollMs: 300 }), { radiusMm: 26.8 });
  assert.equal(landing.face, "down");
});

test("a disc still moving when the recording ends has no time to rest and no face", () => {
  const { landing } = analyseFlight(throwCapture({ flightMs: 2500, rollMs: 9000 }), { radiusMm: 26.8 });
  assert.equal(landing.restS, null);
  assert.equal(landing.face, null);
  assert.ok(landing.peakG > 15);
});

test("there are no landing details when the recording ended in mid-flight", () => {
  assert.equal(analyseFlight(throwCapture({ flightMs: 6000, to: 3000 }), { radiusMm: 26.8 }).landing, null);
});

// Tuning the distance constant ---------------------------------------------------------
// Each throw with a measured distance gives its own constant: metres travelled
// over its drag integral. The page uses the middle one.

test("the tuned constant is the middle of the measured throws' own constants", () => {
  const samples = [{ dragIntegral: 1, distanceM: 28 }, { dragIntegral: 2, distanceM: 64 }, { dragIntegral: 1, distanceM: 30 }];
  assert.equal(tuneDragConstant(samples), 30);
});

test("an even number of measured throws takes the mean of the middle two", () => {
  const samples = [28, 30, 32, 34].map((distanceM) => ({ dragIntegral: 1, distanceM }));
  assert.equal(tuneDragConstant(samples), 31);
});

test("one mistyped distance barely moves the tuned constant", () => {
  const samples = [28, 30, 32, 300].map((distanceM) => ({ dragIntegral: 1, distanceM }));
  assert.equal(tuneDragConstant(samples), 31);
});

test("fewer than three measured throws gives no tuned constant", () => {
  assert.equal(MIN_TUNING_THROWS, 3);
  assert.equal(tuneDragConstant([]), null);
  assert.equal(tuneDragConstant([{ dragIntegral: 1, distanceM: 28 }, { dragIntegral: 1, distanceM: 30 }]), null);
});

test("throws with no readable drag or no sensible distance are left out of the tuning", () => {
  const good = [{ dragIntegral: 1, distanceM: 28 }, { dragIntegral: 1, distanceM: 30 }];
  const bad = [{ dragIntegral: null, distanceM: 40 }, { dragIntegral: 1, distanceM: 0 }, { dragIntegral: 1, distanceM: NaN },
    { dragIntegral: 0, distanceM: 30 }];
  assert.equal(tuneDragConstant([...good, ...bad]), null);
  assert.equal(tuneDragConstant([...good, ...bad, { dragIntegral: 1, distanceM: 32 }]), 30);
});

// The simulated pod --------------------------------------------------------------------
// "Use simulated pod" has to show the same kind of result a real throw does.

const simRows = (kind, options = {}) => parseCapturedText(
  [HEADER_9, ...simulateCapture(kind, { windowMs: 5000, columns: 9, trueRadiusMm: 26.8, ...options }).rows, "END"].join("\n"),
).rows;

test("the simulated pod's throw reads as a complete backhand with a believable distance", () => {
  const flight = analyseFlight(simRows("throw"), { radiusMm: 26.8 });
  assert.equal(flight.found, true);
  assert.equal(flight.complete, true);
  assert.equal(flight.type, "backhand");
  within(flight.flightS, 3.48, 0.04, "flight time");
  within(flight.spinReleaseRpm, 1127, 23, "spin at release");
  assert.ok(flight.distanceM > 30 && flight.distanceM < 90, `distance ${flight.distanceM} m`);
});

test("the simulated pod's gyro stops where the real one does, so no sensor distance is offered from a fast throw", () => {
  assert.equal(analyseFlight(simRows("throw"), { radiusMm: 26.8 }).radius, null);
});

test("the simulated pod's hand spin is not called a throw", () => {
  assert.equal(analyseFlight(simRows("handspin"), { radiusMm: 26.8 }).found, false);
});

test("field throws: tuning on the five GPS distances lands close to the built-in constant", () => {
  const samples = FIELD.map(({ n, gpsFt }) => ({
    dragIntegral: analyseFlight(fieldRows(n), { radiusMm: 26.8 }).dragIntegral, distanceM: gpsFt / FEET_PER_M,
  }));
  within(tuneDragConstant(samples), DEFAULT_DRAG_CONSTANT, 0.5, "tuned constant");
});

// A capture that is still arriving ------------------------------------------------------------
// The live card runs the same calculation on the rows so far. These pin what
// it can say and when, on the five field throws, so a change to the flight
// detection that would make the live numbers late or wrong shows up here.
const soFar = (rows, releaseS, afterS) => rows.filter((row) => row.t / 1000 <= releaseS + afterS);

for (const { n } of FIELD) {
  const rows = fieldRows(n);
  const whole = analyseFlight(rows, { radiusMm: 26.8 });

  test(`field throw ${n}: nothing is claimed until 0.4 s after release`, () => {
    for (const afterS of [0, 0.2, 0.4]) {
      assert.equal(analyseFlight(soFar(rows, whole.releaseS, afterS), { radiusMm: 26.8 }).found, false, `${afterS} s after release`);
    }
  });

  test(`field throw ${n}: half a second after release the type and spin are the final ones`, () => {
    const early = analyseFlight(soFar(rows, whole.releaseS, 0.52), { radiusMm: 26.8 });
    assert.equal(early.found, true);
    assert.equal(early.complete, false);
    assert.equal(early.type, whole.type);
    within(early.spinReleaseRpm, whole.spinReleaseRpm, 1, "spin at release, RPM");
    assert.equal(early.releaseSpeedMps, null);       // too little flight yet to read the air drag
  });

  test(`field throw ${n}: 0.8 s after release the speed is the final one`, () => {
    const early = analyseFlight(soFar(rows, whole.releaseS, 0.82), { radiusMm: 26.8 });
    assert.equal(early.complete, false);
    within(early.releaseSpeedMps, whole.releaseSpeedMps, 0.05, "speed at release, m/s");
    assert.equal(early.type, whole.type);
  });

  test(`field throw ${n}: the distance so far grows to the final distance and is final at the landing`, () => {
    // The drag at the very end of the rows is read from a part-filled window,
    // so the running figure can sit a foot either side of where it settles.
    const FOOT = 0.3048;
    let last = 0;
    for (let afterS = 0.9; afterS < whole.flightS; afterS += 0.2) {
      const early = analyseFlight(soFar(rows, whole.releaseS, afterS), { radiusMm: 26.8 });
      assert.equal(early.complete, false, `${afterS.toFixed(1)} s after release`);
      assert.ok(early.distanceM >= last - FOOT, `distance fell by over a foot ${afterS.toFixed(1)} s after release`);
      assert.ok(early.distanceM <= whole.distanceM + FOOT, `distance over a foot past the final one ${afterS.toFixed(1)} s after release`);
      last = early.distanceM;
    }
    assert.ok(last > 0.9 * whole.distanceM, "just before the landing the running distance is most of the final one");
    const landed = analyseFlight(soFar(rows, whole.releaseS, whole.flightS + 0.05), { radiusMm: 26.8 });
    assert.equal(landed.complete, true);
    within(landed.distanceM, whole.distanceM, 0.01, "distance at the landing, m");
    within(landed.flightS, whole.flightS, 0.011, "time in air, s");
  });
}

// Spin through the flight ---------------------------------------------------------------------
test("spin through the flight has one value for each row, and none outside the flight", () => {
  const rows = throwCapture({ spinRpm: 600, releaseMs: 200, flightMs: 2500 });
  const flight = analyseFlight(rows, { radiusMm: 26.8 });
  assert.equal(flight.spinRpm.length, rows.length);
  rows.forEach((row, i) => {
    const flying = row.t / 1000 >= flight.releaseS && row.t / 1000 <= flight.landS;
    if (!flying) assert.equal(flight.spinRpm[i], null, `row at ${row.t} ms is outside the flight`);
  });
  assert.ok(flight.spinRpm.some((value) => value !== null));
});

test("spin through the flight reads the true spin, above the gyro's limit", () => {
  const rows = throwCapture({ spinRpm: 600, dragG: (s) => 0.5 * Math.exp(-s) });
  const flight = analyseFlight(rows, { radiusMm: 26.8 });
  const values = flight.spinRpm.filter((value) => value !== null);
  assert.ok(values.length > 200);
  for (const value of values) within(value, 600, 12, "spin in flight, RPM");     // within 2 %
});

test("spin through the flight is steady from row to row, with the drag's circling averaged out", () => {
  // Read one row at a time, half a g of drag on a 300 RPM throw swings the figure by about 25 RPM.
  const rows = throwCapture({ spinRpm: 300, dragG: () => 0.5 });
  const flight = analyseFlight(rows, { radiusMm: 26.8 });
  const values = flight.spinRpm.filter((value) => value !== null).slice(15, -15);
  for (let i = 1; i < values.length; i++) within(values[i], values[i - 1], 3, "spin, one row to the next");
});

test("spin through the flight follows a spin that is slowing down", () => {
  // Made of short stretches at 600, 560 and 520 RPM.
  const rows = [];
  [600, 560, 520].forEach((spinRpm, part) => {
    const piece = throwCapture({ spinRpm, releaseMs: 200, flightMs: 3000 });
    rows.push(...piece.filter((row) => (part === 0 ? row.t < 1200 : part === 1 ? row.t >= 1200 && row.t < 2200 : row.t >= 2200)));
  });
  const flight = analyseFlight(rows, { radiusMm: 26.8 });
  const at = (ms) => flight.spinRpm[rows.findIndex((row) => row.t >= ms)];
  within(at(700), 600, 12);
  within(at(1700), 560, 12);
  within(at(2700), 520, 12);
});

for (const { n } of FIELD) {
  test(`field throw ${n}: spin through the flight starts at the release figure and ends at the landing figure`, () => {
    const rows = fieldRows(n);
    const flight = analyseFlight(rows, { radiusMm: 26.8 });
    const at = (seconds) => flight.spinRpm[rows.findIndex((row) => row.t / 1000 >= seconds)];
    within(at(flight.releaseS + 0.3), flight.spinReleaseRpm, 0.03 * flight.spinReleaseRpm, "spin 0.3 s after release");
    within(at(flight.landS - 0.2), flight.spinLandRpm, 0.03 * flight.spinLandRpm, "spin 0.2 s before landing");
  });

  test(`field throw ${n}: spin through a flight that is still arriving has a value up to the newest row`, () => {
    const rows = fieldRows(n);
    const whole = analyseFlight(rows, { radiusMm: 26.8 });
    const soon = soFar(rows, whole.releaseS, 1.2);
    const early = analyseFlight(soon, { radiusMm: 26.8 });
    assert.notEqual(early.spinRpm[soon.length - 1], null);
    // What it said a second in still stands when the whole flight is in.
    const index = soon.findIndex((row) => row.t / 1000 >= whole.releaseS + 0.8);
    within(early.spinRpm[index], whole.spinRpm[index], 0.5, "spin 0.8 s after release, read early and late");
  });
}

// Where the speed readings end --------------------------------------------------------------------
for (const { n } of FIELD) {
  test(`field throw ${n}: the flight says when its last speed reading was taken`, () => {
    const rows = fieldRows(n);
    const whole = analyseFlight(rows, { radiusMm: 26.8 });
    // Each reading needs 0.6 s of rows around it, so the last one sits 0.3 to 0.55 s short of the end.
    const soon = soFar(rows, whole.releaseS, 1.5);
    const early = analyseFlight(soon, { radiusMm: 26.8 });
    const lastRowS = soon[soon.length - 1].t / 1000;
    assert.ok(early.speedToS <= lastRowS - 0.3 && early.speedToS >= lastRowS - 0.55, `last reading at ${early.speedToS} s, rows to ${lastRowS} s`);
    assert.ok(whole.speedToS <= whole.landS - 0.3 && whole.speedToS >= whole.landS - 0.55);
    // After it, the per-row speed only repeats that reading.
    const after = soon.map((row, i) => (row.t / 1000 > early.speedToS ? early.speedMps[i] : null)).filter((value) => value !== null);
    assert.ok(after.length >= 25 && after.every((value) => value === after[0]));
  });
}

test("a flight too short for a speed reading has no time for one", () => {
  const rows = throwCapture({ flightMs: 500 });
  const flight = analyseFlight(rows, { radiusMm: 26.8 });
  assert.equal(flight.found, true);
  assert.equal(flight.releaseSpeedMps, null);
  assert.equal(flight.speedToS, null);
});

// Putts and other gentle throws -------------------------------------------------------------
// A push too soft for the rule above. The gyro stays in range for the whole
// of one, so the release is where the spin stops rising and the flight lasts
// while the spin holds steady, up to a knock.

/** A gentle throw as the pod would record it. The push rises and falls over
 *  `pushMs` while the spin ramps up; in the air the sensor feels only the
 *  spin's own pull; the flight ends in a knock, or with `knock: false` the
 *  spin fades away over `fadeMs` as if the disc were caught. */
function gentleCapture({
  spinRpm = 120, pushG = 3, pushMs = 150, releaseMs = 200, flightMs = 600, knockG = 10, knock = true,
  fadeMs = 300, uneven = 0, from = -300, to = 3000, stepMs = 10, radiusMm = 26.8, laterKnockMs = null,
} = {}) {
  const w = spinRpm * RAD_PER_RPM;
  const centripetal = (w * w * radiusMm) / 1000 / G;
  const landMs = releaseMs + flightMs;
  const rows = [];
  for (let t = from; t <= to; t += stepMs) {
    let ax = OFFSET.ax;
    let ay = OFFSET.ay;
    let az = OFFSET.az - 1;
    let [gx, gy, gz] = [0, 0, 0];
    if (t >= releaseMs - pushMs && t < releaseMs) {
      const part = (t - (releaseMs - pushMs)) / pushMs;
      const inPlane = pushG * Math.sin(Math.PI * part) + centripetal * part * part;
      ax += -0.42 * inPlane;
      ay += -0.91 * inPlane;
      gz = w * part;
    } else if (t >= releaseMs && t < landMs) {
      const s = (t - releaseMs) / 1000;
      ax += -0.42 * centripetal;
      ay += -0.91 * centripetal;
      az = OFFSET.az - 0.2;
      gz = w * (1 + uneven * Math.sin(2 * Math.PI * 3 * s));
    } else if (knock && t >= landMs && t < landMs + stepMs) {
      az = OFFSET.az - knockG;
      [gx, gy] = [6, -4];
    } else if (knock && t >= landMs && t < landMs + 150) {
      [gx, gy, gz] = [5, 3, 0.4 * w];        // rattling to rest
    } else if (!knock && t >= landMs && t < landMs + fadeMs) {
      gz = w * (1 - (t - landMs) / fadeMs);
    } else if (laterKnockMs !== null && t >= laterKnockMs && t < laterKnockMs + stepMs) {
      az = OFFSET.az - knockG;       // put down hard, long after the spin was stopped
    }
    rows.push({ t, ax, ay, az, gx, gy, gz, rpm: gz / RAD_PER_RPM, nearLimit: false, imu: null });
  }
  return rows;
}

test("a gentle push that leaves the disc spinning steadily until a knock is a putt", () => {
  const flight = analyseFlight(gentleCapture({ spinRpm: 120, releaseMs: 200, flightMs: 600 }), { radiusMm: 26.8 });
  assert.equal(flight.found, true);
  assert.equal(flight.gentle, true);
  assert.equal(flight.complete, true);
  within(flight.releaseS, 0.2, 0.02, "release");
  within(flight.landS, 0.8, 0.02, "landing");
  within(flight.spinReleaseRpm, 120, 1, "spin at release");
  assert.equal(flight.type, "backhand");
});

test("a putt that spins the other way is a forehand putt, mirrored for a left-hander", () => {
  const rows = gentleCapture({ spinRpm: -120 });
  assert.equal(analyseFlight(rows, { radiusMm: 26.8 }).type, "forehand");
  assert.equal(analyseFlight(rows, { radiusMm: 26.8, handedness: "left" }).type, "backhand");
});

test("a putt only 0.3 s in the air is still found", () => {
  const flight = analyseFlight(gentleCapture({ flightMs: 300 }), { radiusMm: 26.8 });
  assert.equal(flight.gentle, true);
  within(flight.flightS, 0.3, 0.03, "time in the air");
});

test("a full throw is not marked gentle", () => {
  assert.equal(analyseFlight(throwCapture(), { radiusMm: 26.8 }).gentle, false);
});

test("a disc twirled in the hand, with no push behind it, is not a throw", () => {
  const rows = gentleCapture({ pushG: 0.5, flightMs: 1000 });
  assert.deepEqual(analyseFlight(rows, { radiusMm: 26.8 }), { found: false });
});

test("a gentle push whose spin fades away with no knock, as in a catch, is not a throw", () => {
  const rows = gentleCapture({ knock: false, flightMs: 600 });
  assert.deepEqual(analyseFlight(rows, { radiusMm: 26.8 }), { found: false });
});

test("a spin stopped by hand is not a flight, even if the disc is knocked later", () => {
  // Steady for 0.4 s, slowed to a stop over 0.3 s, then put down hard a second after that.
  const rows = gentleCapture({ knock: false, flightMs: 400, fadeMs: 300, laterKnockMs: 1900 });
  assert.deepEqual(analyseFlight(rows, { radiusMm: 26.8 }), { found: false });
});

test("a spin that wanders by a fifth, as a disc turned in the hand does, is not a flight", () => {
  const rows = gentleCapture({ uneven: 0.2, flightMs: 1000 });
  assert.deepEqual(analyseFlight(rows, { radiusMm: 26.8 }), { found: false });
});

test("a spin under 60 RPM is too slow to call a putt", () => {
  assert.deepEqual(analyseFlight(gentleCapture({ spinRpm: 45 }), { radiusMm: 26.8 }), { found: false });
});

test("a hard push with only a third of a second in the air is not called a putt", () => {
  const rows = gentleCapture({ pushG: 9, spinRpm: 200, flightMs: 300 });
  assert.deepEqual(analyseFlight(rows, { radiusMm: 26.8 }), { found: false });
});

test("the rows of a putt before it lands hold no throw yet, so the live card waits", () => {
  const rows = gentleCapture({ releaseMs: 200, flightMs: 600 }).filter((row) => row.t < 700);
  assert.deepEqual(analyseFlight(rows, { radiusMm: 26.8 }), { found: false });
});

test("the first rows of a full throw are not mistaken for a putt", () => {
  // Spin the gyro can follow, and a jolt early in the flight that could pass for a knock.
  const rows = throwCapture({ spinRpm: 300, releaseMs: 200, flightMs: 2500 });
  rows.find((row) => row.t === 500).az -= 6;
  for (const upTo of [450, 520, 600, 700]) {
    const flight = analyseFlight(rows.filter((row) => row.t <= upTo), { radiusMm: 26.8 });
    assert.ok(!flight.found || !flight.gentle, `rows up to ${upTo} ms`);
  }
});

test("a short flight's wobble is read only from rows in the air", () => {
  const flight = analyseFlight(gentleCapture({ flightMs: 350 }), { radiusMm: 26.8 });
  assert.ok(flight.wobble.releaseDps < 5, `wobble at release ${flight.wobble.releaseDps}`);
  assert.ok(flight.wobble.landDps === null || flight.wobble.landDps < 5, `wobble before landing ${flight.wobble.landDps}`);
});
