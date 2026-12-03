// The throw inside a capture: when the disc left the hand, when it landed, and
// what it did in between. Pure functions, no Bluetooth and no DOM.

import { G, DEFAULT_OFFSET_G } from "./metrics.js";

/** Metres per second of airspeed per square root of a g of air drag. Fitted to
 *  the five throws of 27 Nov 2026 (60 to 127 ft by phone GPS), so it belongs to
 *  the Prototype 1 pod on that one disc. Another disc needs its own. */
export const DEFAULT_DRAG_CONSTANT = 28.7;

/** How many throws need a measured distance before the page trusts its own
 *  tuning over the built-in constant. */
export const MIN_TUNING_THROWS = 3;

const RPM_PER_RAD_S = 30 / Math.PI;

// What counts as a throw: a hard in-plane push that leaves the disc spinning.
const MIN_PUSH_G = 5;
const MIN_SPIN_RAD_S = 100 / RPM_PER_RAD_S;
const SPIN_HOLD_MS = 500;
const MIN_FLIGHT_MS = 400;
// What counts as a putt or other gentle throw: a push too soft for the rule
// above, then a spin the gyro can follow that holds steady until a knock. Set
// from the two putts of 29 Nov 2026, which pushed at 3.9 and 4.4 g and spun at
// 102 and 149 RPM.
const GENTLE_PUSH_G = 2.5;            // Total, offset removed. A disc lying still reads 1.
const GENTLE_PUSH_WITHIN_MS = 300;    // The push comes this soon before the release.
const GENTLE_SPIN_RAD_S = 60 / RPM_PER_RAD_S;
const GENTLE_HOLD_MS = 250;           // Shortest flight, and how long the spin is watched to call it steady.
const GENTLE_RELEASE_BAND = 0.05;     // The spin has stopped rising: every row this close to the mean.
const GENTLE_FLIGHT_BAND = 0.1;       // In the air the spin stays this close to it.
// What counts as a landing: a sudden change in the reading, well after release.
const LANDING_JUMP_G = 4;
const LANDING_Z_G = 5;
// The raw gyro reading stops at 40.03 rad/s (382 RPM). Below this it is still
// tracking the spin, even though the firmware flags everything above 317 RPM.
const GYRO_CEILING_RAD_S = 39.9;
const RADIUS_WINDOW_MS = 300;
// Mean z reading in mid-flight, offset removed, above which the disc is flying
// upside down. Flat throws on 27 Nov read -0.5 to -0.8 g, the overhand +1.1 g.
const INVERTED_LIFT_G = 0.25;
// Reading air drag: 0.6 s windows every 0.2 s, searched in 0.05 Hz steps.
const DRAG_WINDOW_MS = 600;
const DRAG_STEP_MS = 200;
const DRAG_SEARCH_HZ = 0.05;
// Spin through the flight is read over this long either side of each row. Air
// drag circles in the sensor's readings once a turn, so it averages out.
const SPIN_HALF_WINDOW_MS = 100;
// Wobble counts as settled below this off-axis turning rate, in degrees a second.
const WOBBLE_SETTLED_DPS = 100;
// The disc is at rest once the gyro has stayed this quiet for this long.
const REST_RAD_S = 0.15;
const REST_HOLD_MS = 300;
const DEG_PER_RAD = 180 / Math.PI;

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Index of the first row at or after a time, searching from `from`. */
function indexAt(rows, ms, from = 0) {
  let i = from;
  while (i < rows.length && rows[i].t < ms) i += 1;
  return i;
}

/** Where the flight is in the rows: { release, land, complete, level }, or
 *  null when the capture holds no throw. `land` is the last row when the
 *  recording ended first. `level` is the steady in-plane pull early in flight. */
function findFlight(rows, offset) {
  const count = rows.length;
  if (count < 10) return null;
  const lastMs = rows[count - 1].t;
  const pull = rows.map((row) => Math.hypot(row.ax - offset.ax, row.ay - offset.ay));
  const size = rows.map((row) => Math.hypot(row.ax, row.ay, row.az));

  // The throw: the hardest push that is followed by half a second of spin.
  let peak = -1;
  for (let i = 0; i < count; i++) {
    if (peak >= 0 && rows[i].t - rows[peak].t > 200) break;
    if (pull[i] < MIN_PUSH_G) continue;
    const from = rows[i].t + 50;
    if (from + SPIN_HOLD_MS > lastMs) break;
    const start = indexAt(rows, from, i);
    const end = indexAt(rows, from + SPIN_HOLD_MS, start);
    let spinning = true;
    for (let k = start; k < end && spinning; k++) spinning = Math.abs(rows[k].gz) >= MIN_SPIN_RAD_S;
    if (spinning && (peak < 0 || pull[i] > pull[peak])) peak = i;
  }
  if (peak < 0) return findGentleFlight(rows, offset, pull, size);

  // Release: the push has fallen back to the steady pull of the spin alone.
  const peakMs = rows[peak].t;
  const level = mean(pull.slice(indexAt(rows, peakMs + 300, peak), indexAt(rows, peakMs + 600, peak)));
  let release = indexAt(rows, peakMs + 50, peak);
  for (let i = peak; i < count && rows[i].t <= peakMs + 300; i++) {
    if (pull[i] < 1.25 * level) {
      release = i;
      break;
    }
  }

  // Landing: the first hard knock at least half a second into the flight.
  const releaseMs = rows[release].t;
  const steadyZ = mean(rows.slice(indexAt(rows, releaseMs + 200, release), indexAt(rows, releaseMs + 600, release))
    .map((row) => row.az));
  const jump = Math.max(LANDING_JUMP_G, 0.3 * level);
  let land = count - 1;
  let complete = false;
  for (let i = Math.max(1, indexAt(rows, releaseMs + 500, release)); i < count; i++) {
    if (Math.abs(size[i] - size[i - 1]) > jump || Math.abs(rows[i].az - steadyZ) > LANDING_Z_G) {
      land = i;
      complete = true;
      break;
    }
  }
  if (rows[land].t - releaseMs < MIN_FLIGHT_MS) return null;
  return { release, land, complete, level, gentle: false };
}

/** A putt or other gentle throw in the rows, in the shape `findFlight` gives,
 *  or null. Read from the gyro, which stays in range for the whole of one.
 *  - Release: the first row from which the spin holds steady.
 *  - Before it, a push: more than handling the disc gives, less than a throw's.
 *  - Landing: the first knock. A spin that changes with no knock was a hand on
 *    the disc, not a flight, so a putt is only found once it has landed. */
function findGentleFlight(rows, offset, pull, size) {
  const count = rows.length;
  for (let release = 0; release < count; release++) {
    const releaseMs = rows[release].t;
    const held = indexAt(rows, releaseMs + GENTLE_HOLD_MS, release);
    if (held >= count) return null;
    const level = mean(rows.slice(release, held).map((row) => row.gz));
    const size0 = Math.abs(level);
    if (size0 < GENTLE_SPIN_RAD_S || size0 > GYRO_CEILING_RAD_S) continue;
    if (rows.slice(release, held).some((row) => Math.abs(row.gz - level) > GENTLE_RELEASE_BAND * size0)) continue;

    let push = 0;
    let hardest = 0;
    for (let i = indexAt(rows, releaseMs - GENTLE_PUSH_WITHIN_MS); i <= release; i++) {
      push = Math.max(push, Math.hypot(rows[i].ax - offset.ax, rows[i].ay - offset.ay, rows[i].az - offset.az));
      hardest = Math.max(hardest, pull[i]);
    }
    if (push < GENTLE_PUSH_G || hardest >= MIN_PUSH_G) continue;

    const steadyZ = mean(rows.slice(release, held).map((row) => row.az));
    for (let i = held; i < count; i++) {
      if (Math.abs(size[i] - size[i - 1]) > LANDING_JUMP_G || Math.abs(rows[i].az - steadyZ) > LANDING_Z_G) {
        return { release, land: i, complete: true, level: mean(pull.slice(release, held)), gentle: true };
      }
      if (Math.abs(rows[i].gz - level) > GENTLE_FLIGHT_BAND * size0) break;
    }
  }
  return null;
}

const between = (rows, fromMs, toMs) => rows.filter((row) => row.t >= fromMs && row.t < toMs);

/** The spin's inward pull in g over a stretch of flight. The readings are
 *  averaged as a vector first: drag and lift circle in the sensor's frame and
 *  cancel, the pull of the spin does not. */
function spinPull(rows, offset) {
  return Math.hypot(mean(rows.map((row) => row.ax)) - offset.ax, mean(rows.map((row) => row.ay)) - offset.ay);
}

const pullToRadS = (pull, radiusMm) => Math.sqrt((pull * G) / (radiusMm / 1000));

/** The sensor's real distance from the spin axis, from stretches of flight
 *  where the gyro was below its ceiling: least-squares fit of pull = w^2 * r
 *  over 0.3 s windows. Null without at least one such window. */
function radiusFromFlight(rows, offset, fromMs, toMs) {
  let top = 0;
  let bottom = 0;
  let samples = 0;
  for (let start = fromMs; start + RADIUS_WINDOW_MS <= toMs; start += RADIUS_WINDOW_MS) {
    const window = between(rows, start, start + RADIUS_WINDOW_MS);
    if (window.length < 5 || window.some((row) => Math.abs(row.gz) > GYRO_CEILING_RAD_S)) continue;
    const w2 = mean(window.map((row) => row.gx ** 2 + row.gy ** 2 + row.gz ** 2));
    top += spinPull(window, offset) * G * w2;
    bottom += w2 * w2;
    samples += window.length;
  }
  return samples ? { radiusMm: (top / bottom) * 1000, samples } : null;
}

/** Size of the part of the in-plane reading that turns at `hz` (signed) over
 *  a window, in g. Each row is weighted by a Hann taper on its own time stamp,
 *  so uneven sampling does not matter. */
function turningPart(window, startMs, hz) {
  let re = 0;
  let im = 0;
  let weights = 0;
  for (const { t, x, y } of window) {
    const weight = 0.5 - 0.5 * Math.cos((2 * Math.PI * (t - startMs)) / DRAG_WINDOW_MS);
    const angle = (-2 * Math.PI * hz * t) / 1000;
    re += weight * (x * Math.cos(angle) - y * Math.sin(angle));
    im += weight * (x * Math.sin(angle) + y * Math.cos(angle));
    weights += weight;
  }
  return Math.hypot(re, im) / weights;
}

/** Largest turning part between two frequencies: { size, hz }. */
function strongestTurn(window, startMs, lowHz, highHz) {
  let best = { size: 0, hz: lowHz };
  for (let hz = lowHz; hz <= highHz; hz += DRAG_SEARCH_HZ) {
    const size = turningPart(window, startMs, hz);
    if (size > best.size) best = { size, hz };
  }
  return best;
}

/** Air drag through the flight, as { ms, dragG } at the centre of each window.
 *  Drag stays fixed in space while the sensor turns with the disc, so in the
 *  sensor's frame it circles once per turn, against the spin. Wobble circles the
 *  other way and is left out. The spin rate is first taken from the spin's own
 *  pull, then corrected by where the drag actually shows up, so a wrong
 *  sensor-distance setting does not move the answer. */
function dragThroughFlight(rows, offset, radiusMm, spinSign, fromMs, toMs) {
  const windows = [];
  for (let start = fromMs; start + DRAG_WINDOW_MS <= toMs; start += DRAG_STEP_MS) {
    const slice = between(rows, start, start + DRAG_WINDOW_MS);
    if (slice.length < 8) continue;
    const meanX = mean(slice.map((row) => row.ax));
    const meanY = mean(slice.map((row) => row.ay));
    const spinHz = pullToRadS(Math.hypot(meanX - offset.ax, meanY - offset.ay), radiusMm) / (2 * Math.PI);
    windows.push({
      start, spinHz, turning: slice.map((row) => ({ t: row.t, x: row.ax - meanX, y: row.ay - meanY })),
    });
  }
  // Where the drag shows up relative to the first guess, weighted towards the
  // windows where it is strongest.
  let weighted = 0;
  let weight = 0;
  for (const window of windows) {
    const [low, high] = [0.75 * window.spinHz, 1.25 * window.spinHz];
    const found = spinSign > 0 ? strongestTurn(window.turning, window.start, -high, -low)
      : strongestTurn(window.turning, window.start, low, high);
    weighted += found.size ** 2 * (Math.abs(found.hz) / window.spinHz);
    weight += found.size ** 2;
  }
  const correction = weight > 0 ? weighted / weight : 1;
  return windows.map((window) => {
    const centre = -spinSign * correction * window.spinHz;
    return {
      ms: window.start + DRAG_WINDOW_MS / 2,
      dragG: strongestTurn(window.turning, window.start, centre - 0.8, centre + 0.8).size,
    };
  });
}

/** Adds up sqrt(drag) over the flight, in sqrt(g) x seconds: straight lines
 *  between window centres, held level before the first and after the last. */
function dragIntegral(points, fromMs, toMs) {
  if (!points.length) return null;
  const root = points.map((point) => Math.sqrt(point.dragG));
  let total = root[0] * (points[0].ms - fromMs) + root[root.length - 1] * (toMs - points[points.length - 1].ms);
  for (let i = 1; i < points.length; i++) total += ((root[i] + root[i - 1]) / 2) * (points[i].ms - points[i - 1].ms);
  return total / 1000;
}

/** Off-axis turning over a stretch of flight, in degrees a second (RMS). The
 *  steady part of gyro x and y is only the board sitting a few degrees off the
 *  spin axis, so it is taken out first. Null for too short a stretch. */
function wobbleDps(rows) {
  if (rows.length < 5) return null;
  const meanX = mean(rows.map((row) => row.gx));
  const meanY = mean(rows.map((row) => row.gy));
  return Math.sqrt(mean(rows.map((row) => (row.gx - meanX) ** 2 + (row.gy - meanY) ** 2))) * DEG_PER_RAD;
}

/** How much the disc wobbled: just after release, just before landing, and
 *  how long after release it took to settle (null if it never did).
 *  `releaseDeg` is the tilt that wobble amounts to, for a flat disc, which
 *  turns off-axis at w_t when tilted by atan(w_t / 2 w_s) from its spin axis. */
function wobbleThroughFlight(rows, releaseMs, landMs, complete, spinReleaseRpm) {
  // Both stretches stay inside the flight, however short it was.
  const releaseDps = wobbleDps(between(rows, releaseMs + 100, Math.min(releaseMs + 500, landMs - 50)));
  let settleS = null;
  for (let start = releaseMs + 100; start + 200 <= landMs - 50 && settleS === null; start += 100) {
    const dps = wobbleDps(between(rows, start, start + 200));
    if (dps !== null && dps < WOBBLE_SETTLED_DPS) settleS = (start - releaseMs) / 1000;
  }
  return {
    releaseDps,
    releaseDeg: releaseDps === null || !spinReleaseRpm ? null
      : Math.atan(releaseDps / DEG_PER_RAD / ((2 * spinReleaseRpm) / RPM_PER_RAD_S)) * DEG_PER_RAD,
    landDps: complete ? wobbleDps(between(rows, Math.max(releaseMs + 100, landMs - 600), landMs - 100)) : null,
    settleS,
  };
}

/** The landing: the hardest knock in its first tenth of a second, how long
 *  the disc kept moving, and which way up it ended ("up" as it flies, "down"
 *  flipped, "edge" neither). `restS` and `face` are null when the recording
 *  ended with the disc still moving. */
function landingDetails(rows, land, offset) {
  const landMs = rows[land].t;
  let peakG = 0;
  for (let i = land; i < rows.length && rows[i].t <= landMs + 100; i++) {
    peakG = Math.max(peakG, Math.hypot(rows[i].ax, rows[i].ay, rows[i].az));
  }
  let quietFrom = -1;
  for (let i = land; i < rows.length; i++) {
    if (Math.hypot(rows[i].gx, rows[i].gy, rows[i].gz) >= REST_RAD_S) {
      quietFrom = -1;
      continue;
    }
    if (quietFrom < 0) quietFrom = i;
    if (rows[i].t - rows[quietFrom].t >= REST_HOLD_MS) {
      const z = mean(rows.slice(quietFrom, i + 1).map((row) => row.az)) - offset.az;
      return { peakG, restS: (rows[quietFrom].t - landMs) / 1000, face: z < -0.5 ? "up" : z > 0.5 ? "down" : "edge" };
    }
  }
  return { peakG, restS: null, face: null };
}

/** Airspeed at a moment of the flight, from { ms, mps } readings at the window
 *  centres: straight lines between them, held level out to the release and the
 *  landing, and null outside the flight. The same shape `dragIntegral` adds up,
 *  so the area under this curve is the distance. */
function speedAt(points, ms, fromMs, toMs) {
  if (!points.length || ms < fromMs || ms > toMs) return null;
  if (ms <= points[0].ms) return points[0].mps;
  for (let i = 1; i < points.length; i++) {
    if (ms <= points[i].ms) {
      const part = (ms - points[i - 1].ms) / (points[i].ms - points[i - 1].ms);
      return points[i - 1].mps + part * (points[i].mps - points[i - 1].mps);
    }
  }
  return points[points.length - 1].mps;
}

/** Spin in RPM at each row of the flight, from the steady inward pull over a
 *  short stretch around the row. Null outside the flight. The stretch stops
 *  at the release, and just short of the knock of a landing. */
function spinThroughFlight(rows, offset, radiusMm, releaseMs, landMs, landed) {
  const out = new Array(rows.length).fill(null);
  const endMs = landed ? landMs - 30 : landMs + 1;
  let first = 0;      // rows[first] to rows[next - 1] are the stretch being averaged
  let next = 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i].t;
    if (t < releaseMs || t > landMs) continue;
    const fromMs = Math.max(releaseMs, t - SPIN_HALF_WINDOW_MS);
    const toMs = Math.min(endMs, t + SPIN_HALF_WINDOW_MS);
    while (next < rows.length && rows[next].t < toMs) {
      sumX += rows[next].ax;
      sumY += rows[next].ay;
      next += 1;
    }
    while (first < next && rows[first].t < fromMs) {
      sumX -= rows[first].ax;
      sumY -= rows[first].ay;
      first += 1;
    }
    const count = next - first;
    if (count < 5) continue;
    const pull = Math.hypot(sumX / count - offset.ax, sumY / count - offset.ay);
    out[i] = pullToRadS(pull, radiusMm) * RPM_PER_RAD_S;
  }
  return out;
}

/** What the page says about a putt or other gentle throw, in the shape
 *  `analyseFlight` returns. Spin is the gyro's own reading. There is no
 *  distance or speed: at a putt's pace the air drag in the disc's plane is
 *  too small to read (throw 14 of 29 Nov came out at 10 ft against 18 ft
 *  measured). No sensor distance is suggested either, because the spin's pull
 *  is only a few tenths of a g. The type goes by spin alone: at this pace the
 *  lift is too small to tell which way up the disc flew. */
function gentleFlight(rows, span, offset, type) {
  const releaseMs = rows[span.release].t;
  const landMs = rows[span.land].t;
  const flightMs = landMs - releaseMs;
  const gyroRpm = (fromMs, toMs) => {
    const window = between(rows, fromMs, toMs);
    return window.length ? Math.abs(mean(window.map((row) => row.gz))) * RPM_PER_RAD_S : null;
  };
  const spinReleaseRpm = gyroRpm(releaseMs, releaseMs + GENTLE_HOLD_MS);
  return {
    found: true,
    gentle: true,
    complete: true,
    releaseS: releaseMs / 1000,
    landS: landMs / 1000,
    flightS: flightMs / 1000,
    spinSign: Math.sign(mean(between(rows, releaseMs, landMs).map((row) => row.gz))) || 1,
    spinReleaseRpm,
    spinLandRpm: gyroRpm(landMs - 180, landMs - 30),
    spinRpm: rows.map((row) => (row.t < releaseMs || row.t > landMs ? null : Math.abs(row.gz) * RPM_PER_RAD_S)),
    radius: null,
    liftG: mean(between(rows, releaseMs + 0.2 * flightMs, releaseMs + 0.8 * flightMs).map((row) => row.az)) - offset.az,
    inverted: false,
    type,
    dragIntegral: null,
    distanceM: null,
    releaseSpeedMps: null,
    speedMps: rows.map(() => null),
    speedToS: null,
    wobble: wobbleThroughFlight(rows, releaseMs, landMs, true, spinReleaseRpm),
    landing: landingDetails(rows, span.land, offset),
  };
}

/** Everything the page says about the throw in a capture. `{ found: false }`
 *  when the recording holds no throw.
 *  - `handedness` is "right" or "left": a left-hander's spin is mirrored.
 *  - `distanceM` is an estimate of travel through the air, up to the landing or
 *    to the end of the recording when `complete` is false.
 *  - `speedMps` has one estimated airspeed per row, null outside the flight.
 *    `releaseSpeedMps` is the first reading, about 0.4 s after the release.
 *    `speedToS` is when the last reading was taken: each needs 0.6 s of rows
 *    around it, so rows after that time repeat it. Null with no reading.
 *  - `spinRpm` has one estimated spin per row, null outside the flight.
 *  - `gentle` is true for a putt or other gentle throw: see `gentleFlight`. */
export function analyseFlight(rows, {
  radiusMm, offset = DEFAULT_OFFSET_G, handedness = "right", dragConstant = DEFAULT_DRAG_CONSTANT,
} = {}) {
  const span = findFlight(rows, offset);
  if (!span) return { found: false };
  const releaseMs = rows[span.release].t;
  const landMs = rows[span.land].t;
  const flightMs = landMs - releaseMs;

  const spinSign = mean(between(rows, releaseMs + 100, landMs - 50).map((row) => row.gz)) < 0 ? -1 : 1;
  const backhandSign = handedness === "left" ? -1 : 1;
  if (span.gentle) return gentleFlight(rows, span, offset, spinSign === backhandSign ? "backhand" : "forehand");

  const spinAt = (fromMs, toMs) => {
    const window = between(rows, fromMs, toMs);
    return window.length < 5 ? null : pullToRadS(spinPull(window, offset), radiusMm) * RPM_PER_RAD_S;
  };

  // In a normal flight the air holds the disc up from below, which this board
  // reads as negative z. A disc flying upside down reads the other way.
  const liftG = mean(between(rows, releaseMs + 0.2 * flightMs, releaseMs + 0.8 * flightMs).map((row) => row.az)) - offset.az;
  const inverted = liftG > INVERTED_LIFT_G;
  const type = inverted ? "overhand" : spinSign === backhandSign ? "backhand" : "forehand";

  const drag = dragThroughFlight(rows, offset, radiusMm, spinSign, releaseMs + 100, landMs - 30);
  const integral = dragIntegral(drag, releaseMs, landMs);
  const speed = drag.map((point) => ({ ms: point.ms, mps: dragConstant * Math.sqrt(point.dragG) }));

  const spinReleaseRpm = spinAt(releaseMs + 150, releaseMs + 450);
  return {
    found: true,
    gentle: false,
    complete: span.complete,
    releaseS: releaseMs / 1000,
    landS: landMs / 1000,
    flightS: flightMs / 1000,
    spinSign,
    spinReleaseRpm,
    spinLandRpm: span.complete ? spinAt(landMs - 350, landMs - 50) : null,
    spinRpm: spinThroughFlight(rows, offset, radiusMm, releaseMs, landMs, span.complete),
    radius: radiusFromFlight(rows, offset, releaseMs + 450, landMs - 50),
    liftG,
    inverted,
    type,
    dragIntegral: integral,
    distanceM: integral === null ? null : dragConstant * integral,
    releaseSpeedMps: speed.length ? speed[0].mps : null,
    speedMps: rows.map((row) => speedAt(speed, row.t, releaseMs, landMs)),
    speedToS: speed.length ? speed[speed.length - 1].ms / 1000 : null,
    wobble: wobbleThroughFlight(rows, releaseMs, landMs, span.complete, spinReleaseRpm),
    landing: span.complete ? landingDetails(rows, span.land, offset) : null,
  };
}

/** The drag constant that fits throws whose real distance was measured. Each
 *  sample is { dragIntegral, distanceM }: a throw's own constant is its distance
 *  over its drag integral, and the middle one is used, so one mistyped distance
 *  cannot drag the answer away. Null until enough throws have been measured. */
export function tuneDragConstant(samples) {
  const own = samples
    .filter((sample) => sample.dragIntegral > 0 && sample.distanceM > 0)
    .map((sample) => sample.distanceM / sample.dragIntegral)
    .sort((a, b) => a - b);
  if (own.length < MIN_TUNING_THROWS) return null;
  const mid = own.length >> 1;
  return own.length % 2 ? own[mid] : (own[mid - 1] + own[mid]) / 2;
}
