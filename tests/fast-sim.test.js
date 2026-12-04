import { test } from "node:test";
import assert from "node:assert/strict";

import { makeFastThrow } from "../js/fast-sim.js";
import { G, RAD, cross, dot, norm, unit } from "../js/rotation.js";

// The made-up throw is the "known answer" every angle test leans on, so it is
// checked here against physics that does not depend on the angle maths.

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const within = (imu, fromMs, toMs) => imu.t.map((t, i) => i).filter((i) => imu.t[i] >= fromMs && imu.t[i] < toMs);

test("held still, the disc reads one g and no turning", () => {
  const { imu } = makeFastThrow({ stillMs: 600 });
  const still = within(imu, 50, 550);
  assert.ok(still.length > 150);
  for (const i of still) {
    assert.ok(Math.abs(Math.hypot(imu.ax[i], imu.ay[i], imu.az[i]) - 1) < 1e-3);
    assert.ok(Math.hypot(imu.gx[i], imu.gy[i], imu.gz[i]) < 1e-3);
  }
});

test("held still, the two accelerometers agree", () => {
  const { imu, high } = makeFastThrow();
  const a = within(imu, 50, 550);
  const h = within(high, 50, 550);
  for (const [fromImu, fromHigh] of [[imu.ax, high.x], [imu.ay, high.y], [imu.az, high.z]]) {
    assert.ok(Math.abs(mean(a.map((i) => fromImu[i])) - mean(h.map((i) => fromHigh[i]))) < 1e-3);
  }
});

test("the samples arrive at the asked rates", () => {
  const { imu, high } = makeFastThrow({ imuHz: 416, highHz: 400 });
  assert.ok(Math.abs((imu.t[101] - imu.t[1]) - 100000 / 416) < 1e-6);
  assert.ok(Math.abs((high.t[101] - high.t[1]) - 250) < 1e-6);
});

test("a backhand spins the gyro's z positive, a forehand negative, at the asked speed", () => {
  for (const backhand of [true, false]) {
    const { imu, truth } = makeFastThrow({ spinRpm: 300, backhand });
    const flight = within(imu, truth.releaseMs + 20, truth.releaseMs + 300);
    const gz = mean(flight.map((i) => imu.gz[i]));
    assert.ok(Math.abs(gz - (backhand ? 1 : -1) * 300 * 2 * Math.PI / 60) < 0.05, `gz ${gz}`);
  }
});

test("in flight the high-g sensor feels the spin pulling it outward", () => {
  const { high, truth } = makeFastThrow({ spinRpm: 600, radiusMm: 26.8 });
  const flight = within(high, truth.releaseMs + 20, truth.releaseMs + 300);
  // 26.8 mm from the centre, along (0.4226, 0.9063) in the sensor's own axes.
  const inward = flight.map((i) => -(high.x[i] * 0.4226 + high.y[i] * 0.9063));
  const expected = (600 * 2 * Math.PI / 60) ** 2 * 0.0268 / G;
  assert.ok(Math.abs(mean(inward) - expected) / expected < 0.03, `${mean(inward)} against ${expected}`);
});

test("the disc reaches the asked speed and direction at release", () => {
  const { truth } = makeFastThrow({ speedMps: 21, launchDeg: 9, headingDeg: -40 });
  assert.ok(Math.abs(norm(truth.velocity) - 21) < 1e-9);
  assert.ok(Math.abs(Math.asin(truth.velocity[2] / 21) / RAD - 9) < 1e-9);
  assert.ok(Math.abs(Math.atan2(truth.velocity[1], truth.velocity[0]) / RAD - -40) < 1e-9);
});

test("the disc's tilt at release matches the asked hyzer and nose angles", () => {
  // Worked out here from the top-of-disc direction, not by the angle maths.
  for (const backhand of [true, false]) {
    const { truth } = makeFastThrow({ hyzerDeg: 12, noseDeg: -4, launchDeg: 6, backhand });
    const forward = unit(truth.velocity);
    const right = unit(cross(forward, [0, 0, 1]));
    assert.ok(Math.abs(-Math.asin(dot(truth.top, forward)) / RAD - -4) < 1e-6, "nose");
    // Hyzer drops the left edge on a backhand and the right edge on a forehand.
    const tiltRight = Math.asin(dot(truth.top, right)) / RAD;
    assert.ok(Math.abs(tiltRight - (backhand ? -12 : 12)) < 1e-6, `tilt right ${tiltRight}`);
    assert.ok(truth.top[2] > 0.9, "the top faces up");
  }
});

test("the gyro and the IMU's accelerometer clip where the real ones do", () => {
  const { imu } = makeFastThrow({ spinRpm: 700, gyroClipDps: 2294, imuAccelClipG: 16 });
  assert.ok(Math.max(...imu.gz) <= 2294 * RAD + 1e-9);
  assert.ok(Math.max(...imu.gz) > 2293 * RAD);
  for (const axis of [imu.ax, imu.ay, imu.az]) assert.ok(Math.max(...axis.map(Math.abs)) <= 16 + 1e-9);
});

test("the same seed gives the same noisy throw", () => {
  const one = makeFastThrow({ noise: 1, seed: 3 });
  const two = makeFastThrow({ noise: 1, seed: 3 });
  const other = makeFastThrow({ noise: 1, seed: 4 });
  assert.deepEqual(one.high.x.slice(0, 50), two.high.x.slice(0, 50));
  assert.notDeepEqual(one.high.x.slice(0, 50), other.high.x.slice(0, 50));
});

// More ways the real thing differs from the ideal --------------------------------------------
test("the disc can be moved about between the still moment and the wind-up", () => {
  const plain = makeFastThrow({ stillMs: 600 });
  const { imu, truth } = makeFastThrow({ stillMs: 600, wanderMs: 2000 });
  assert.ok(Math.abs(truth.releaseMs - plain.truth.releaseMs - 2000) < 1e-6);
  const moving = within(imu, 900, 2300).map((i) => Math.hypot(imu.gx[i], imu.gy[i], imu.gz[i]));
  assert.ok(Math.max(...moving) > 60 * RAD, "it turns well past what counts as still");
  assert.ok(Math.abs(norm(truth.velocity) - 18) < 1e-9, "and the throw itself is unchanged");
});

test("a gyro or a high-g sensor that reads a few percent off can be made up", () => {
  const { imu, truth } = makeFastThrow({ spinRpm: 300, gyroScale: 1.02 });
  const flight = within(imu, truth.releaseMs + 20, truth.releaseMs + 300);
  assert.ok(Math.abs(mean(flight.map((i) => imu.gz[i])) / truth.spinRadS - 1.02) < 1e-3);
  const plain = makeFastThrow({ spinRpm: 600 });
  const scaled = makeFastThrow({ spinRpm: 600, highScale: 1.05 });
  const at = within(plain.high, plain.truth.releaseMs + 50, plain.truth.releaseMs + 60)[0];
  assert.ok(Math.abs(scaled.high.x[at] / plain.high.x[at] - 1.05) < 1e-9);
});

test("the high-g sensor's clock can run late against the IMU's", () => {
  const plain = makeFastThrow();
  const late = makeFastThrow({ highDelayMs: 2.5 });       // one sample at 400 a second
  assert.ok(Math.abs(late.high.x[401] - plain.high.x[400]) < 1e-9);
  assert.deepEqual(late.imu.gz.slice(500, 520), plain.imu.gz.slice(500, 520));
});

test("the IMU's accelerometer can read a few percent off", () => {
  const { imu } = makeFastThrow({ imuAccelScale: 1.02 });
  const still = within(imu, 50, 550);
  assert.ok(Math.abs(mean(still.map((i) => Math.hypot(imu.ax[i], imu.ay[i], imu.az[i]))) - 1.02) < 1e-6);
});
