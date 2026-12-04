import { test } from "node:test";
import assert from "node:assert/strict";

import { releaseAngles } from "../js/attitude.js";
import { makeFastThrow } from "../js/fast-sim.js";
import { RAD } from "../js/rotation.js";

// Every test makes a throw whose true angles are known and asks the maths for them.
// Angles are in degrees, speed in m/s.

function close(result, truth, { angle = 0.5, launch = angle, speed = 0.2 } = {}, label = "") {
  assert.equal(result.ok, true, `${label} ${result.reason ?? ""}`);
  const off = {
    hyzer: result.hyzerDeg - truth.hyzerDeg,
    nose: result.noseDeg - truth.noseDeg,
    launch: result.launchDeg - truth.launchDeg,
    speed: result.speedMps - truth.speedMps,
  };
  const said = `${label} off by hyzer ${off.hyzer.toFixed(2)}, nose ${off.nose.toFixed(2)}, launch ${off.launch.toFixed(2)}, speed ${off.speed.toFixed(2)}`;
  assert.ok(Math.abs(off.hyzer) <= angle, said);
  assert.ok(Math.abs(off.nose) <= angle, said);
  assert.ok(Math.abs(off.launch) <= launch, said);
  assert.ok(Math.abs(off.speed) <= speed, said);
}

// The real sensors' faults, all at once: the gyro's ceiling, the IMU accelerometer's
// ceiling, the offsets measured on the pod on Nov 27, step sizes and noise.
const REAL = {
  gyroClipDps: 2294, imuAccelClipG: 16, highBiasG: [0.43, 0.59, 0.13], gyroBiasDps: [1.5, -2, 0.8],
  quantize: true, noise: 1,
};

// Clean data -------------------------------------------------------------------------------
test("a flat throw reads flat", () => {
  const { imu, high, truth } = makeFastThrow({ hyzerDeg: 0, noseDeg: 0, launchDeg: 0 });
  const result = releaseAngles({ imu, high });
  close(result, truth, { angle: 0.3, speed: 0.1 });
  assert.ok(Math.abs(result.releaseMs - truth.releaseMs) <= 3, `release ${result.releaseMs} against ${truth.releaseMs}`);
});

test("hyzer, nose and launch are each found, backhand and forehand", () => {
  for (const backhand of [true, false]) {
    for (const hyzerDeg of [-20, 0, 15]) {
      for (const noseDeg of [-6, 0, 5]) {
        for (const launchDeg of [-5, 8]) {
          const { imu, high, truth } = makeFastThrow({ hyzerDeg, noseDeg, launchDeg, backhand });
          close(releaseAngles({ imu, high }), truth, { angle: 0.5 },
            `${backhand ? "backhand" : "forehand"} ${hyzerDeg}/${noseDeg}/${launchDeg}:`);
        }
      }
    }
  }
});

test("which way the thrower faces makes no difference", () => {
  const facing = (headingDeg) => {
    const { imu, high } = makeFastThrow({ hyzerDeg: 10, noseDeg: 3, launchDeg: 6, headingDeg });
    return releaseAngles({ imu, high });
  };
  const one = facing(20);
  const other = facing(200);
  for (const key of ["hyzerDeg", "noseDeg", "launchDeg"]) assert.ok(Math.abs(one[key] - other[key]) < 0.2, key);
});

test("how the disc is held during the still moment makes no difference", () => {
  for (const startTiltDeg of [5, 60]) {
    const { imu, high, truth } = makeFastThrow({ hyzerDeg: -8, noseDeg: 2, launchDeg: 4, startTiltDeg });
    close(releaseAngles({ imu, high }), truth, { angle: 0.5 }, `held at ${startTiltDeg}:`);
  }
});

test("speed and spin at release are measured", () => {
  for (const [speedMps, spinRpm, backhand] of [[12, 300, true], [18, 500, false], [26, 1100, true]]) {
    const { imu, high, truth } = makeFastThrow({ speedMps, spinRpm, backhand, launchDeg: 7 });
    const result = releaseAngles({ imu, high });
    close(result, truth, { angle: 0.6, speed: 0.2 }, `${speedMps} m/s:`);
    assert.ok(Math.abs(result.spinRadS - truth.spinRadS) / Math.abs(truth.spinRadS) < 0.02, `spin ${result.spinRadS}`);
  }
});

// The sensors' limits ------------------------------------------------------------------------
test("a gyro that clips before release costs under a degree", () => {
  const { imu, high, truth } = makeFastThrow({ hyzerDeg: 12, noseDeg: -3, launchDeg: 6, spinRpm: 680, gyroClipDps: 2294 });
  const result = releaseAngles({ imu, high });
  close(result, truth, { angle: 1, speed: 0.4 });
  assert.ok(result.clippedMs > 0 && result.clippedMs < 100, `clipped for ${result.clippedMs} ms`);
});

test("with every real sensor fault at once the angles hold within a degree and a half", () => {
  const cases = [
    { hyzerDeg: 14, noseDeg: -2, launchDeg: 5, spinRpm: 680, backhand: true, seed: 1 },
    { hyzerDeg: -9, noseDeg: 4, launchDeg: 9, spinRpm: 470, backhand: false, seed: 2 },
    { hyzerDeg: 3, noseDeg: 0, launchDeg: -2, spinRpm: 390, backhand: true, seed: 3 },
    { hyzerDeg: 20, noseDeg: 6, launchDeg: 12, spinRpm: 900, backhand: false, seed: 4 },
  ];
  for (const one of cases) {
    const { imu, high, truth } = makeFastThrow({ ...one, ...REAL });
    close(releaseAngles({ imu, high }), truth, { angle: 1.5, launch: 2, speed: 0.6 }, `seed ${one.seed}:`);
  }
});

test("a disc that leaves the hand wobbling is still read at release", () => {
  const { imu, high, truth } = makeFastThrow({ hyzerDeg: 8, noseDeg: 3, launchDeg: 6, wobble: true });
  close(releaseAngles({ imu, high }), truth, { angle: 1 });
});

test("a sensor board tilted on the disc is found from the flight and taken out", () => {
  const { imu, high, truth } = makeFastThrow({ hyzerDeg: 6, noseDeg: -2, launchDeg: 5, boardTiltDeg: 3, wobble: true });
  const result = releaseAngles({ imu, high });
  close(result, truth, { angle: 0.8, speed: 0.3 });
  assert.ok(Math.abs(result.boardTiltDeg - 3) < 0.5, `board tilt ${result.boardTiltDeg}`);
});

test("half the sample rate still works", () => {
  const { imu, high, truth } = makeFastThrow({ hyzerDeg: 10, noseDeg: 2, launchDeg: 6, imuHz: 208, highHz: 200 });
  close(releaseAngles({ imu, high }), truth, { angle: 1, speed: 0.4 });
});

test("a known offset in the IMU's accelerometer can be taken out", () => {
  const { imu, high, truth } = makeFastThrow({ hyzerDeg: 10, noseDeg: 2, launchDeg: 6, imuAccelBiasG: [0.03, -0.02, 0.01] });
  // An offset tilts where the maths thinks "down" is. Here most of it lands on the launch angle.
  const uncorrected = releaseAngles({ imu, high });
  const worst = Math.max(Math.abs(uncorrected.hyzerDeg - 10), Math.abs(uncorrected.noseDeg - 2), Math.abs(uncorrected.launchDeg - 6));
  assert.ok(worst > 0.8, `an uncorrected offset tilts the answer, here by ${worst.toFixed(2)}`);
  close(releaseAngles({ imu, high }, { imuAccelBiasG: [0.03, -0.02, 0.01] }), truth, { angle: 0.5 });
});

test("the sensor distance from the centre can be set", () => {
  const { imu, high, truth } = makeFastThrow({ launchDeg: 6, radiusMm: 31 });
  close(releaseAngles({ imu, high }, { radiusMm: 31 }), truth, { angle: 0.5 });
});

// When there is no answer --------------------------------------------------------------------
test("no still moment before the throw means no angles, with the reason", () => {
  const { imu, high } = makeFastThrow({ stillMs: 0 });
  assert.deepEqual(releaseAngles({ imu, high }), { ok: false, reason: "no-still" });
});

test("a recording with no throw in it says so", () => {
  const { imu, high } = makeFastThrow();
  const first = (series, ms) => Object.fromEntries(Object.entries(series).map(([key, values]) =>
    [key, values.filter((value, i) => series.t[i] < ms)]));
  assert.deepEqual(releaseAngles({ imu: first(imu, 500), high: first(high, 500) }), { ok: false, reason: "no-throw" });
});

test("missing or empty data says so", () => {
  assert.deepEqual(releaseAngles(null), { ok: false, reason: "no-data" });
  assert.deepEqual(releaseAngles({ imu: { t: [] }, high: { t: [] } }), { ok: false, reason: "no-data" });
});

test("a recording that stops at release, with no flight after it, says so", () => {
  const { imu, high, truth } = makeFastThrow();
  const first = (series, ms) => Object.fromEntries(Object.entries(series).map(([key, values]) =>
    [key, values.filter((value, i) => series.t[i] < ms)]));
  const cut = truth.releaseMs - 5;
  assert.deepEqual(releaseAngles({ imu: first(imu, cut), high: first(high, cut) }), { ok: false, reason: "no-release" });
});

test("the result says how long the maths had to carry the tilt, and where it found the still moment", () => {
  // 300 RPM is 1,800 degrees a second, under the gyro's ceiling, so nothing is patched.
  const { imu, high, truth } = makeFastThrow({ stillMs: 600, windupMs: 700, spinRpm: 300 });
  const result = releaseAngles({ imu, high });
  assert.ok(result.stillToMs > 400 && result.stillToMs <= 640, `still until ${result.stillToMs}`);
  assert.ok(Math.abs(result.sinceStillMs - (truth.releaseMs - result.stillToMs)) < 5);
  assert.equal(result.clippedMs, 0);
});

// Drift and clocks -----------------------------------------------------------------------------
const worstOver = (options, mount) => {
  const worst = { angle: 0, launch: 0, speed: 0 };
  for (let seed = 1; seed <= 6; seed += 1) {
    const { imu, high, truth } = makeFastThrow({
      hyzerDeg: [-15, 0, 12][seed % 3], noseDeg: [-4, 3][seed % 2], launchDeg: [-3, 5, 11][(seed + 1) % 3],
      backhand: seed % 2 === 0, spinRpm: 680, seed, ...REAL, ...options,
    });
    const result = releaseAngles({ imu, high }, mount);
    assert.equal(result.ok, true, result.reason);
    worst.angle = Math.max(worst.angle, Math.abs(result.hyzerDeg - truth.hyzerDeg), Math.abs(result.noseDeg - truth.noseDeg));
    worst.launch = Math.max(worst.launch, Math.abs(result.launchDeg - truth.launchDeg));
    worst.speed = Math.max(worst.speed, Math.abs(result.speedMps - truth.speedMps));
  }
  return worst;
};

test("three seconds of moving about between the still moment and the wind-up costs about a degree", () => {
  const worst = worstOver({ wanderMs: 3000 });
  assert.ok(worst.angle < 1 && worst.launch < 1.2, `hyzer or nose ${worst.angle.toFixed(2)}, launch ${worst.launch.toFixed(2)}`);
});

test("a high-g sensor whose clock runs late against the IMU's is lined up from the throw itself", () => {
  for (const highDelayMs of [-4, 2.5, 5]) {
    const worst = worstOver({ highDelayMs });
    assert.ok(worst.angle < 0.8 && worst.launch < 0.8, `${highDelayMs} ms: hyzer or nose ${worst.angle.toFixed(2)}, launch ${worst.launch.toFixed(2)}`);
  }
  const { imu, high } = makeFastThrow({ highDelayMs: 5, ...REAL });
  const result = releaseAngles({ imu, high });
  assert.ok(Math.abs(result.highLateMs - 5) < 0.6, `found ${result.highLateMs} ms`);
});

// Sensors that read a few percent off -----------------------------------------------------------
test("a high-g sensor that reads 5% high or low is corrected once its scale has been measured", () => {
  // The radius setting is the distance as the spin pull reads it: the real 26.8 mm times the scale error.
  for (const highScale of [1.05, 0.94]) {
    const mount = { highReads: highScale, radiusMm: 26.8 * highScale };
    const worst = worstOver({ highScale }, mount);
    assert.ok(worst.angle < 0.8 && worst.launch < 0.8 && worst.speed < 0.45,
      `${highScale}: hyzer or nose ${worst.angle.toFixed(2)}, launch ${worst.launch.toFixed(2)}, speed ${worst.speed.toFixed(2)}`);
  }
});

test("an unmeasured 5% scale error in the high-g sensor costs speed and a degree or two", () => {
  // Kept as a record of why the scale has to be measured: the error shows up as a false delay too.
  const worst = worstOver({ highScale: 1.05 });
  assert.ok(worst.speed > 0.5 && worst.launch > 0.8, `launch ${worst.launch.toFixed(2)}, speed ${worst.speed.toFixed(2)}`);
  assert.ok(worst.angle < 3 && worst.launch < 4, "but nothing wild");
});

test("an IMU accelerometer that reads 2% high is corrected from the still moment", () => {
  const worst = worstOver({ imuAccelScale: 1.02 });
  assert.ok(worst.angle < 0.8 && worst.launch < 0.8 && worst.speed < 0.45,
    `hyzer or nose ${worst.angle.toFixed(2)}, launch ${worst.launch.toFixed(2)}, speed ${worst.speed.toFixed(2)}`);
});
