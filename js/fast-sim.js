// A made-up throw with known answers. It moves a disc through a still moment,
// a wind-up and the first part of the flight, and reports what the pod's two
// sensors would read at the fast rate, together with the true angles at
// release. The angle maths is tested against it, and the simulated pod uses it.
//
// Ground axes: z is up. Sensor axes are the board's own, with the disc's top
// along the sensor's negative z, as on the DGT-1.
// No browser features: runs in Node for the tests.

import {
  G, RAD, add, sub, scale, dot, cross, norm, unit, clamp, multiply, inverse, rotate, fromTurn, toTurn, between, blend,
} from "./rotation.js";

const STEP_S = 1e-4;                       // the motion is worked out every 0.1 ms
const FLIP = [0, 1, 0, 0];                 // half a turn about x: the sensor's -z, the disc's top, faces up
const GROUND_G = [0, 0, -G];
const HIGH_ALONG = [0.4226, 0.9063, 0];    // the high-g sensor's direction from the centre, in its own axes

/** The rotation that stands the disc with its top along the ground direction n. */
const standing = (n) => multiply(between([0, 0, 1], n), FLIP);
const aboutZ = (angle) => [Math.cos(angle / 2), 0, 0, Math.sin(angle / 2)];

function randomness(seed) {
  let state = (seed >>> 0) || 1;
  const next = () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(next() || 1e-12)) * Math.cos(2 * Math.PI * next());
}

/**
 * A throw. Options, all optional:
 *   hyzerDeg, noseDeg, launchDeg, speedMps, spinRpm, backhand, headingDeg   what the throw is
 *   stillMs, wanderMs, windupMs, flightMs                                   how long each part lasts; wandering is
 *                                                                           moving the disc about before the wind-up
 *   imuHz, highHz, radiusMm, imuAtMm                                        the sensors, and where they sit
 *   startTiltDeg, wobble                                                    how the disc is held, and whether it leaves the hand wobbling
 *   gyroClipDps, imuAccelClipG, highBiasG, gyroBiasDps, imuAccelBiasG,
 *   noise (1 is realistic), quantize, boardTiltDeg, seed,
 *   gyroScale, highScale, imuAccelScale, highDelayMs                        what is wrong with the sensors
 * Returns { imu: { t, gx, gy, gz, ax, ay, az }, high: { t, x, y, z }, truth }.
 * Times are ms, turning is rad/s, acceleration is g.
 */
export function makeFastThrow(options = {}) {
  const o = {
    hyzerDeg: 0, noseDeg: 0, launchDeg: 5, speedMps: 18, spinRpm: 500, backhand: true, headingDeg: 20,
    stillMs: 600, wanderMs: 0, windupMs: 700, flightMs: 350,
    imuHz: 416, highHz: 400, radiusMm: 26.8, imuAtMm: [-8, 5, 0],
    startTiltDeg: 25, wobble: false,
    gyroClipDps: null, imuAccelClipG: null, highBiasG: [0, 0, 0], gyroBiasDps: [0, 0, 0], imuAccelBiasG: [0, 0, 0],
    noise: 0, quantize: false, boardTiltDeg: 0, seed: 7, gyroScale: 1, highScale: 1, imuAccelScale: 1, highDelayMs: 0,
    ...options,
  };

  // What the throw is, at release ----------------------------------------------------------
  const heading = o.headingDeg * RAD;
  const launch = o.launchDeg * RAD;
  const forward = [Math.cos(launch) * Math.cos(heading), Math.cos(launch) * Math.sin(heading), Math.sin(launch)];
  const right = unit(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  const velocity = scale(forward, o.speedMps);
  const turnSign = o.backhand ? 1 : -1;               // a backhand turns the sensor's z positive
  // Hyzer drops the left edge on a backhand and the right edge on a forehand.
  const tiltRight = Math.sin(o.hyzerDeg * RAD * -turnSign);
  const tiltBack = Math.sin(o.noseDeg * RAD);
  const top = add(add(scale(forward, -tiltBack), scale(right, tiltRight)),
    scale(up, Math.sqrt(1 - tiltBack * tiltBack - tiltRight * tiltRight)));
  const spin = o.spinRpm * 2 * Math.PI / 60;

  const startTilt = o.startTiltDeg * RAD;
  const startTop = [Math.sin(startTilt) * Math.cos(1.1), Math.sin(startTilt) * Math.sin(1.1), Math.cos(startTilt)];
  const held = standing(startTop);
  const released = standing(top);

  // The motion, every 0.1 ms -----------------------------------------------------------------
  const stillS = o.stillMs / 1000;
  const windupS = stillS + o.wanderMs / 1000;
  const releaseS = windupS + o.windupMs / 1000;
  const endS = releaseS + o.flightMs / 1000;
  const count = Math.round(endS / STEP_S) + 1;
  const releaseAt = Math.round(releaseS / STEP_S);
  const pose = new Array(count);                       // sensor axes to ground axes
  const speed = new Array(count);                      // ground axes, m/s
  const turning = new Array(count);                    // disc axes, rad/s
  const swing = unit(add(scale(right, 0.6), scale(up, 0.8)));

  let angle = 0;
  for (let k = 0; k <= releaseAt; k += 1) {
    const seconds = k * STEP_S;
    const u = clamp((seconds - windupS) / (releaseS - windupS), 0, 1);
    // Wandering: the disc is tipped and carried about, starting and ending at rest.
    let roam = [1, 0, 0, 0];
    let roaming = [0, 0, 0];
    if (seconds > stillS && seconds < windupS) {
      const swell = Math.sin(Math.PI * (seconds - stillS) / (windupS - stillS)) ** 2;
      const wave = (period, shift = 0) => swell * Math.sin(2 * Math.PI * seconds / period + shift);
      roam = fromTurn(scale([wave(1.3), wave(0.9, 1), 0.6 * wave(1.7)], 25 * RAD));
      roaming = scale([wave(1.1), wave(0.8, 2), 0.5 * wave(1.5)], 0.6);
    }
    // The arm swings the disc gently, then the spin arrives in the last few hundredths of a second.
    angle += turnSign * (spin * u ** 16 + 3 * Math.sin(Math.PI * u)) * STEP_S;
    const tilt = o.wobble ? (u * u + u * u * u) / 2 : u * u * u * (10 - 15 * u + 6 * u * u);
    pose[k] = multiply(multiply(blend(held, released, tilt), roam), aboutZ(angle));
    speed[k] = add(add(scale(velocity, u ** 6), scale(swing, 2 * Math.sin(Math.PI * u) ** 2)), roaming);
  }
  for (let k = 1; k < releaseAt; k += 1) {
    turning[k] = scale(toTurn(multiply(inverse(pose[k - 1]), pose[k + 1])), 1 / (2 * STEP_S));
  }
  turning[0] = [0, 0, 0];
  turning[releaseAt] = scale(toTurn(multiply(inverse(pose[releaseAt - 1]), pose[releaseAt])), 1 / STEP_S);

  // Free flight: a spinning disc with nothing twisting it, pushed by gravity and the air.
  for (let k = releaseAt; k < count - 1; k += 1) {
    const [wx, wy, wz] = turning[k];
    const a = wz * STEP_S;                             // a flat disc: the off-axis turning circles at the spin rate
    turning[k + 1] = [wx * Math.cos(a) - wy * Math.sin(a), wx * Math.sin(a) + wy * Math.cos(a), wz];
    pose[k + 1] = multiply(pose[k], fromTurn(scale(add(turning[k], turning[k + 1]), STEP_S / 2)));
    const topNow = rotate(pose[k], [0, 0, -1]);
    const air = sub(scale(topNow, 0.7 * G), scale(unit(speed[k]), 0.3 * G));
    speed[k + 1] = add(speed[k], scale(add(GROUND_G, air), STEP_S));
  }

  // What each sensor reads -------------------------------------------------------------------
  const board = fromTurn(scale(unit([1, 0.5, 0]), o.boardTiltDeg * RAD));   // sensor axes to disc axes
  const toBoard = inverse(board);
  const highAt = rotate(board, scale(HIGH_ALONG, o.radiusMm / 1000));
  const imuAt = rotate(board, scale(o.imuAtMm, 1 / 1000));
  const fine = { g: new Array(count), a: new Array(count), h: new Array(count) };
  for (let k = 0; k < count; k += 1) {
    const before = Math.max(k - 1, 0);
    const after = Math.min(k + 1, count - 1);
    const span = (after - before) * STEP_S;
    const push = sub(scale(sub(speed[after], speed[before]), 1 / span), GROUND_G);
    const speeding = scale(sub(turning[after], turning[before]), 1 / span);
    const felt = (at) => add(rotate(inverse(pose[k]), push),
      add(cross(speeding, at), cross(turning[k], cross(turning[k], at))));
    fine.g[k] = rotate(toBoard, turning[k]);
    fine.a[k] = scale(rotate(toBoard, felt(imuAt)), 1 / G);
    fine.h[k] = scale(rotate(toBoard, felt(highAt)), 1 / G);
  }

  const noise = randomness(o.seed);
  const read = (series, seconds) => {
    const place = clamp(seconds / STEP_S, 0, count - 1);
    const k = Math.min(Math.floor(place), count - 2);
    const part = place - k;
    return add(scale(series[k], 1 - part), scale(series[k + 1], part));
  };
  const spoil = (value, { bias, sigma, step, limit }) => {
    let out = value + bias + (o.noise ? sigma * o.noise * noise() : 0);
    if (o.quantize) out = Math.round(out / step) * step;
    return limit === null ? out : clamp(out, -limit, limit);
  };

  const imu = { t: [], gx: [], gy: [], gz: [], ax: [], ay: [], az: [] };
  for (let j = 0; j / o.imuHz <= endS; j += 1) {
    const g = read(fine.g, j / o.imuHz);
    const a = read(fine.a, j / o.imuHz);
    imu.t.push(1000 * j / o.imuHz);
    ["gx", "gy", "gz"].forEach((key, axis) => imu[key].push(spoil(g[axis] * o.gyroScale, {
      bias: o.gyroBiasDps[axis] * RAD, sigma: 0.07 * RAD, step: 0.07 * RAD,
      limit: o.gyroClipDps === null ? null : o.gyroClipDps * RAD,
    })));
    ["ax", "ay", "az"].forEach((key, axis) => imu[key].push(spoil(a[axis] * o.imuAccelScale, {
      bias: o.imuAccelBiasG[axis], sigma: 0.0015, step: 0.000488, limit: o.imuAccelClipG,
    })));
  }
  const high = { t: [], x: [], y: [], z: [] };
  for (let j = 0; j / o.highHz <= endS; j += 1) {
    const h = scale(read(fine.h, j / o.highHz - o.highDelayMs / 1000), o.highScale);
    high.t.push(1000 * j / o.highHz);
    ["x", "y", "z"].forEach((key, axis) => high[key].push(spoil(h[axis], {
      bias: o.highBiasG[axis], sigma: 0.07, step: 0.049, limit: null,
    })));
  }

  return {
    imu,
    high,
    truth: {
      releaseMs: releaseAt * STEP_S * 1000,
      stillMs: [0, o.stillMs],
      hyzerDeg: o.hyzerDeg,
      noseDeg: o.noseDeg,
      launchDeg: o.launchDeg,
      speedMps: o.speedMps,
      spinRadS: turnSign * spin,
      velocity: speed[releaseAt],
      top: rotate(pose[releaseAt], [0, 0, -1]),
      topInSensor: rotate(toBoard, [0, 0, -1]),
    },
  };
}
