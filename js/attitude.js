// Hyzer, nose and launch angle, and speed, at the moment of release, from the
// pod's fast recording of a throw.
//
// How: the disc is held still for a moment before the throw. From that moment
// the maths knows which way is down. It then follows every turn of the disc
// (the gyro) and adds up every push on it (the high-g sensor) until the hand
// lets go, which gives the disc's tilt and the direction and speed it left at.
//
// Everything here works in the IMU's own axes. Ground axes have z up.
// No browser features: runs in Node for the tests.

import {
  G, RAD, add, sub, scale, dot, cross, norm, unit, clamp, multiply, rotate, fromTurn, between,
} from "./rotation.js";

/** How the sensors sit on the disc. Each can be overridden in the second argument of releaseAngles. */
export const MOUNT = {
  radiusMm: 26.8,                    // the high-g sensor's distance from the centre as its spin pull reads it
                                     //   (the real distance times highReads)
  highReads: 1,                      // how many times too large the high-g sensor reads: its scale can be several
                                     //   percent off, and it has to be measured once for each pod
  highLateMs: null,                  // how late the high-g sensor's clock runs against the IMU's; null to measure
                                     //   it from each throw
  highAlong: [0.4226, 0.9063, 0],    // its direction from the centre, in its own axes (opposite the pull seen in flight)
  highToImu: [1, 0, 0, 0],           // the rotation from the high-g sensor's axes to the IMU's
  top: [0, 0, -1],                   // the disc's top, in the IMU's axes (the air's lift reads as negative z)
  imuAtMm: null,                     // where the IMU sits from the centre, in its own axes; null to measure it from the flight
  gyroClipDps: 2250,                 // a gyro reading at or past this has hit the sensor's ceiling
  imuAccelBiasG: [0, 0, 0],          // the IMU accelerometer's offset, if it has been measured
};

const STILL_MIN_MS = 200;            // a still moment lasts at least this long,
const STILL_TURNING = 15 * RAD;      // reads slower than this (a gyro's own offset can be several degrees a second),
const STILL_OFF_ONE_G = 0.12;        // feels this close to one g,
// and keeps its readings steady. Two grades: a disc held properly still, and one held loosely.
// The last properly still moment is used if there is one, however far back. A small tilt error
// in "down" pushes the worked-out velocity sideways for as long as the maths has to carry it.
const STEADY = [
  { grade: "still", turning: 1 * RAD, felt: 0.02 },
  { grade: "loose", turning: 4 * RAD, felt: 0.05 },
];
const STILL_USE_MS = 500;            // average over at most this much
const HAND_G = 3;                    // a sideways or along-the-axis push above this means a hand is on the disc
const THROW_G = 6;                   // and one above this means the disc was thrown
const AFTER_MS = 40;                 // the recording has to run this far past release
const SPIN_FROM_MS = 20;             // flight spin is read from here
const SPIN_TO_MS = 150;              // to here after release
const AXIS_FROM_MS = 30;             // the disc's own axis is read from here after release
const MIN_SPEED_MPS = 2;
const GENTLE_TURNING = 3.5;          // rad/s. Slower than this, and
const GENTLE_G = 4;                  // pushed less than this, the IMU's finer accelerometer is used
const LINE_UP_TURNING = 8;           // rad/s. The two sensors' clocks are compared while turning is slower than this
const LINE_UP_MAX_G = 12;            // and the IMU's accelerometer is clear of its ceiling
const LINE_UP_REACH_MS = 8;          // how far apart the clocks are allowed to be
const LINE_UP_STEP_MS = 0.25;

const mean = (vectors) => scale(vectors.reduce(add, [0, 0, 0]), 1 / vectors.length);

/** The reading of a series of vectors at a time between its samples. */
function reader(times, vectors) {
  return (ms) => {
    let low = 0;
    let high = times.length - 1;
    if (ms <= times[0]) return vectors[0];
    if (ms >= times[high]) return vectors[high];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (times[middle] <= ms) low = middle; else high = middle;
    }
    const part = (ms - times[low]) / (times[high] - times[low]);
    return add(scale(vectors[low], 1 - part), scale(vectors[high], part));
  };
}

/** The last stretch before `beforeMs` where the disc was held still, as sample indexes, or null.
 *  Still means steady: every reading in the stretch stays close to the stretch's own average.
 *  A disc that is merely moving slowly, or slowing to a stop, turns a little and would hand the
 *  maths a wrong "down" and a wrong gyro offset. */
function stillBefore(t, turning, felt, beforeMs, limit) {
  const steady = (from, to) => {
    const turn = mean(turning.slice(from, to + 1));
    const feel = mean(felt.slice(from, to + 1));
    if (norm(turn) > STILL_TURNING || Math.abs(norm(feel) - 1) > STILL_OFF_ONE_G) return false;
    for (let i = from; i <= to; i += 1) {
      if (norm(sub(turning[i], turn)) > limit.turning || norm(sub(felt[i], feel)) > limit.felt) return false;
    }
    return true;
  };
  let to = t.length - 1;
  while (to >= 0 && t[to] >= beforeMs) to -= 1;
  for (; to > 0; to -= 1) {
    let from = to;
    while (from > 0 && t[to] - t[from] < STILL_MIN_MS) from -= 1;
    if (t[to] - t[from] < STILL_MIN_MS) return null;
    if (!steady(from, to)) continue;
    // Reach back for a longer average while it stays steady.
    while (from > 0 && t[to] - t[from - 1] <= STILL_USE_MS && steady(from - 1, to)) from -= 1;
    return { from, to };
  }
  return null;
}

/** How late the high-g sensor's clock runs against the IMU's, in ms. Both sensors feel the
 *  same push while the disc is being pulled but not yet spinning, so the delay that makes their
 *  readings agree best is the answer. Zero when there is too little to go on. The high-g
 *  sensor's scale has to be right first: on a steadily rising push, a scale error looks just
 *  like a delay. */
function highLate(times, feltSize, turning, pushSizeAt, fromMs, toMs) {
  const used = times.map((ms, i) => i).filter((i) => times[i] >= fromMs && times[i] <= toMs
    && feltSize[i] < LINE_UP_MAX_G && norm(turning[i]) < LINE_UP_TURNING);
  const lively = used.reduce((sum, i) => sum + (feltSize[i] - 1) ** 2, 0);
  if (used.length < 20 || lively < 5) return 0;
  const miss = (late) => used.reduce((sum, i) => sum + (feltSize[i] - pushSizeAt(times[i] + late)) ** 2, 0);
  let best = { late: 0, miss: Infinity };
  for (let late = -LINE_UP_REACH_MS; late <= LINE_UP_REACH_MS; late += LINE_UP_STEP_MS) {
    const value = miss(late);
    if (value < best.miss) best = { late, miss: value };
  }
  // The bottom of the dip, between the steps tried.
  const below = miss(best.late - LINE_UP_STEP_MS);
  const above = miss(best.late + LINE_UP_STEP_MS);
  const curve = below - 2 * best.miss + above;
  return curve > 0 ? best.late + LINE_UP_STEP_MS * (below - above) / (2 * curve) : best.late;
}

/**
 * The angles of a throw at release.
 *   fast: { imu: { t, gx, gy, gz, ax, ay, az }, high: { t, x, y, z } }, times in ms,
 *         turning in rad/s, acceleration in g. The two sensors keep their own clocks.
 *   mount: any of MOUNT's settings.
 * Returns { ok: true, hyzerDeg, noseDeg, launchDeg, speedMps, spinRadS, releaseMs, stillFromMs, stillToMs,
 *           sinceStillMs, stillGrade, clippedMs, boardTiltDeg, highLateMs, imuAtMm }, with times on the IMU's clock
 *           and stillGrade "still" (held properly still) or "loose" (held loosely: expect a degree or so more error),
 *      or { ok: false, reason } with reason "no-data", "no-throw", "no-release" or "no-still".
 * Hyzer is positive and anhyzer negative for backhand and forehand alike. Nose up and an upward
 * launch are positive. spinRadS keeps the gyro's sign: positive for a backhand on this board.
 */
export function releaseAngles(fast, mount = {}) {
  const m = { ...MOUNT, ...mount };
  const imu = fast?.imu;
  const high = fast?.high;
  if (!imu?.t || !high?.t || imu.t.length < 20 || high.t.length < 20) return { ok: false, reason: "no-data" };

  // Centre to high-g sensor, metres: the real distance, now that its readings are put on the right scale.
  const arm = scale(rotate(m.highToImu, unit(m.highAlong)), m.radiusMm / m.highReads / 1000);
  const along = unit(arm);
  const topHint = unit(m.top);
  const sideways = unit(cross(topHint, along));
  const spinAxis = [0, 1, 2].reduce((best, i) => (Math.abs(topHint[i]) > Math.abs(topHint[best]) ? i : best), 0);
  const clip = m.gyroClipDps * RAD;

  // The high-g readings, in the IMU's axes. Their offset is not known yet.
  const pushes = high.t.map((ms, j) => rotate(m.highToImu, [high.x[j], high.y[j], high.z[j]]));

  // Release: in free flight the only strong force on the sensor is the spin pulling it
  // outward along the arm. A hand shows up as force across the arm or along the axis.
  const hand = pushes.map((push) => Math.hypot(dot(push, sideways), dot(push, topHint)));
  let lastHand = -1;
  let hardest = 0;
  hand.forEach((value, j) => {
    hardest = Math.max(hardest, value);
    if (value > HAND_G) lastHand = j;
  });
  if (hardest < THROW_G) return { ok: false, reason: "no-throw" };
  if (lastHand + 1 >= high.t.length) return { ok: false, reason: "no-release" };
  const releaseHighMs = high.t[lastHand]
    + (high.t[lastHand + 1] - high.t[lastHand]) * (hand[lastHand] - HAND_G) / (hand[lastHand] - hand[lastHand + 1]);
  if (Math.min(high.t[high.t.length - 1], imu.t[imu.t.length - 1]) < releaseHighMs + AFTER_MS + LINE_UP_REACH_MS) {
    return { ok: false, reason: "no-release" };
  }

  // The still moment: which way is down, and what each sensor reads when nothing is happening.
  const rawTurning = imu.t.map((ms, i) => [imu.gx[i], imu.gy[i], imu.gz[i]]);
  const felt = imu.t.map((ms, i) => sub([imu.ax[i], imu.ay[i], imu.az[i]], m.imuAccelBiasG));
  let still = null;
  let stillGrade = null;
  for (const limit of STEADY) {
    still = stillBefore(imu.t, rawTurning, felt, releaseHighMs - 2 * LINE_UP_REACH_MS, limit);
    stillGrade = limit.grade;
    if (still) break;
  }
  if (!still) return { ok: false, reason: "no-still" };
  const stillFrom = still.from;
  const stillTo = still.to;
  const gyroBias = mean(rawTurning.slice(stillFrom, stillTo + 1));
  const feltStill = mean(felt.slice(stillFrom, stillTo + 1));
  const unitG = G / norm(feltStill);       // one g on this IMU, from the still moment: every reading goes on that scale
  const stillPushes = pushes.filter((push, j) => high.t[j] >= imu.t[stillFrom] && high.t[j] <= imu.t[stillTo]);
  if (!stillPushes.length) return { ok: false, reason: "no-still" };
  const stillPush = mean(stillPushes);
  const plainTurning = rawTurning.map((turning) => sub(turning, gyroBias));
  const plainAt = reader(imu.t, plainTurning);
  const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

  // A high-g reading in the IMU's axes, m/s², with its offset and its scale error taken out.
  const corrected = (push) => add(scale(sub(push, stillPush), G / m.highReads), scale(feltStill, unitG));

  // Flight spin, from the outward pull just after release. It has no ceiling.
  const spinOver = (toMs) => {
    const pulls = pushes
      .filter((push, j) => high.t[j] >= releaseHighMs + SPIN_FROM_MS && high.t[j] < toMs)
      .map((push) => -dot(corrected(push), along));
    return pulls.length ? Math.sqrt(Math.max(0, average(pulls)) / norm(arm)) : 0;
  };
  let spinSize = spinOver(releaseHighMs + SPIN_TO_MS);
  if (spinSize) {
    // The air's drag turns with the disc, so it only averages away over whole turns.
    const turnMs = 2000 * Math.PI / spinSize;
    const turns = Math.floor((high.t[high.t.length - 1] - releaseHighMs - SPIN_FROM_MS) / turnMs);
    if (turns >= 1) spinSize = spinOver(releaseHighMs + SPIN_FROM_MS + turns * turnMs);
  }

  // Where the IMU sits, from the flight: averaged over whole turns, what its accelerometer
  // feels across the disc's axis is the spin pulling it outward. Unknown until measured, so it
  // is measured on every throw unless the mount gives it.
  let imuArm = m.imuAtMm ? scale(m.imuAtMm, 1 / 1000) : [0, 0, 0];
  if (!m.imuAtMm && spinSize) {
    const turnMs = 2000 * Math.PI / spinSize;
    const fromMs = releaseHighMs + SPIN_FROM_MS + LINE_UP_REACH_MS;
    const turns = Math.floor((imu.t[imu.t.length - 1] - fromMs) / turnMs);
    const whole = felt.filter((value, i) => imu.t[i] >= fromMs && imu.t[i] < fromMs + turns * turnMs);
    if (turns >= 1 && whole.every((value) => Math.max(...value.map(Math.abs)) < LINE_UP_MAX_G)) {
      const inward = mean(whole);
      const across = sub(inward, scale(topHint, dot(inward, topHint)));
      imuArm = scale(across, -unitG / (spinSize * spinSize));
    }
  }
  // What the IMU's accelerometer would feel at the disc's centre, m/s². Only trusted while the
  // gyro is under its ceiling, which is the only time it is used.
  const feltCentre = felt.map((value, i) => {
    const before = Math.max(i - 1, 0);
    const after = Math.min(i + 1, imu.t.length - 1);
    const speeding = scale(sub(plainTurning[after], plainTurning[before]), 1000 / (imu.t[after] - imu.t[before]));
    return sub(sub(scale(value, unitG), cross(speeding, imuArm)), cross(plainTurning[i], cross(plainTurning[i], imuArm)));
  });

  // Line the two clocks up. Both readings are compared at the disc's centre, or the part that
  // comes from sitting off-centre would pass for a delay.
  let highLateMs = m.highLateMs;
  if (highLateMs === null) {
    const readSize = reader(high.t, pushes.map((push, j) => {
      const rate = plainAt(high.t[j]);
      const speeding = scale(sub(plainAt(high.t[j] + 2), plainAt(high.t[j] - 2)), 1000 / 4);
      const centre = sub(sub(corrected(push), cross(speeding, arm)), cross(rate, cross(rate, arm)));
      return [norm(centre) / G, 0, 0];
    }));
    highLateMs = highLate(imu.t, feltCentre.map((value) => norm(value) / G), plainTurning,
      (ms) => readSize(ms)[0], imu.t[stillTo], releaseHighMs - 2 * LINE_UP_REACH_MS);
  }
  const flightTurning = rawTurning
    .filter((turning, i) => imu.t[i] >= releaseHighMs + SPIN_FROM_MS && imu.t[i] <= releaseHighMs + SPIN_TO_MS)
    .map((turning) => turning[spinAxis] - gyroBias[spinAxis]);
  const spin = (flightTurning.length && average(flightTurning) < 0 ? -1 : 1) * spinSize;

  // From here on, times are on the IMU's clock.
  const releaseMs = releaseHighMs - highLateMs;
  const readPush = reader(high.t, pushes.map(corrected));
  const pushAt = (ms) => readPush(ms + highLateMs);
  const feltAt = reader(imu.t, feltCentre);

  // The gyro with its offset removed, and its ceiling patched: after release the spin is the
  // flight spin, and in the last moments before release it climbs to it in a straight line.
  const clipped = rawTurning.map((turning) => Math.abs(turning[spinAxis]) >= clip);
  let clipFrom = null;
  for (let i = 0; i < imu.t.length && imu.t[i] <= releaseMs; i += 1) {
    if (!clipped[i]) clipFrom = null; else if (clipFrom === null) clipFrom = i;
  }
  // The climb is a curve, not a line: it leaves the ceiling at the rate the gyro was last
  // seen rising and bends to arrive at the flight spin when the hand lets go.
  let climb = null;
  if (clipFrom !== null && clipFrom >= 2 && spinSize) {
    const from = rawTurning[clipFrom - 1][spinAxis] - gyroBias[spinAxis];
    const fromMs = imu.t[clipFrom - 1];
    const rise = (from - (rawTurning[clipFrom - 2][spinAxis] - gyroBias[spinAxis])) / (fromMs - imu.t[clipFrom - 2]);
    const span = releaseMs - fromMs;
    climb = { from, fromMs, rise, bend: (spin - from - rise * span) / (span * span) };
  }
  const turning = rawTurning.map((raw, i) => {
    const value = sub(raw, gyroBias);
    if (!clipped[i] || !spinSize) return value;
    if (imu.t[i] >= releaseMs) value[spinAxis] = spin;
    else if (climb && i >= clipFrom) {
      const since = imu.t[i] - climb.fromMs;
      value[spinAxis] = climb.from + climb.rise * since + climb.bend * since * since;
    }
    return value;
  });
  const turningAt = reader(imu.t, turning);

  // From the still moment to release: follow the tilt, and add up the push on the disc's centre.
  let pose = between(unit(feltStill), [0, 0, 1]);          // IMU axes to ground axes; the heading is arbitrary
  let velocity = [0, 0, 0];
  const speedingAt = (i) => {
    const after = imu.t[i + 1] <= releaseMs ? i + 1 : i;   // do not reach across the release
    const before = after === i ? i - 1 : Math.max(i - 1, stillTo);
    return scale(sub(turning[after], turning[before]), 1000 / (imu.t[after] - imu.t[before]));
  };
  // The push on the disc's centre, in ground axes, with gravity taken out. While the disc is
  // moved gently the IMU's accelerometer is used: it is far finer than the high-g sensor, whose
  // coarse steps would otherwise add up to a drift. Once the throw is on, only the high-g sensor
  // can keep up, and the part of its reading that comes from sitting off-centre is removed.
  const groundPush = (ms, rate, speeding, at) => {
    const fine = feltAt(ms);
    const centre = norm(rate) < GENTLE_TURNING && norm(fine) < GENTLE_G * G
      ? fine
      : sub(sub(pushAt(ms), cross(speeding, arm)), cross(rate, cross(rate, arm)));
    return sub(rotate(at, centre), [0, 0, G]);
  };
  let pushNow = groundPush(imu.t[stillTo], turning[stillTo], [0, 0, 0], pose);
  let last = stillTo;
  for (let i = stillTo; imu.t[i + 1] <= releaseMs; i += 1) {
    const seconds = (imu.t[i + 1] - imu.t[i]) / 1000;
    pose = multiply(pose, fromTurn(scale(add(turning[i], turning[i + 1]), seconds / 2)));
    const pushNext = groundPush(imu.t[i + 1], turning[i + 1], speedingAt(i + 1), pose);
    velocity = add(velocity, scale(add(pushNow, pushNext), seconds / 2));
    pushNow = pushNext;
    last = i + 1;
  }
  // The part of a sample left before the hand lets go.
  const left = (releaseMs - imu.t[last]) / 1000;
  const atRelease = turningAt(releaseMs);
  pose = multiply(pose, fromTurn(scale(add(turning[last], atRelease), left / 2)));
  velocity = add(velocity, scale(pushNow, left));
  const speedMps = norm(velocity);
  if (speedMps < MIN_SPEED_MPS) return { ok: false, reason: "no-throw" };

  // The disc's own axis, from the flight: averaged over whole turns, the turning points along it.
  let axis = topHint;
  let boardTiltDeg = null;
  if (spinSize) {
    const turnMs = 2000 * Math.PI / spinSize;
    const fromMs = releaseMs + AXIS_FROM_MS;
    const turns = Math.floor((imu.t[imu.t.length - 1] - fromMs) / turnMs);
    if (turns >= 1) {
      const whole = turning.filter((value, i) => imu.t[i] >= fromMs && imu.t[i] < fromMs + turns * turnMs);
      const around = unit(mean(whole));
      axis = dot(around, topHint) < 0 ? scale(around, -1) : around;
      boardTiltDeg = Math.acos(clamp(dot(axis, topHint), -1, 1)) / RAD;
    }
  }

  const top = rotate(pose, axis);
  const forward = scale(velocity, 1 / speedMps);
  const right = unit(cross(forward, [0, 0, 1]));
  // Hyzer drops the edge the disc will fade toward, which depends on which way it spins.
  const spinsAboutTop = spin * axis[spinAxis] < 0 ? -1 : 1;
  return {
    ok: true,
    hyzerDeg: spinsAboutTop * Math.asin(clamp(dot(top, right), -1, 1)) / RAD,
    noseDeg: -Math.asin(clamp(dot(top, forward), -1, 1)) / RAD,
    launchDeg: Math.asin(clamp(forward[2], -1, 1)) / RAD,
    speedMps,
    spinRadS: spin,
    releaseMs,
    stillFromMs: imu.t[stillFrom],
    stillToMs: imu.t[stillTo],
    sinceStillMs: releaseMs - imu.t[stillTo],
    stillGrade,
    clippedMs: clipFrom === null ? 0 : releaseMs - imu.t[clipFrom],
    boardTiltDeg,
    highLateMs,
    imuAtMm: scale(imuArm, 1000),
  };
}
