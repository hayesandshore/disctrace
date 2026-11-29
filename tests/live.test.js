import { test } from "node:test";
import assert from "node:assert/strict";

import { decodePeek, LiveCapture, LiveFeed, noteTiming } from "../js/live.js";

// One answer to GET /api/peek?from=28, taken from firmware 2.2.0 running in its
// simulator just after a trigger, and the same nine rows as its DUMP wrote them.
const REAL_PEEK = "010201001c0000002500000010220f0042d20e0000000000000000000000803f00000000000000000000000012f80e00"
  + "00000000000000000000803f00000000000000000000000010220f0000000000000000000000803f0ad7233c0ad7a3bc00000842"
  + "30480f000000c03f000010c00000803f0ad7233c0ad7a3bc00000842506e0f000000c03f000010c00000803f0000000000000000"
  + "00004841ac940f000000c03f000010c00000803f000000000000000000004841c8be0f000000c03f000010c00000803f00000000"
  + "000000000000484124e50f000000c03f000010c00000803f000000000000000000004841440b10000000c03f000010c00000803f"
  + "000000000000000000004841";
const REAL_DUMP = [
  "-20.430,0.000,0.000,1.000,0.0000,0.0000,0.0000,0.00,0",
  "-10.750,0.000,0.000,1.000,0.0000,0.0000,0.0000,0.00,0",
  "0.000,0.000,0.000,1.000,0.0100,-0.0200,34.0000,,1",
  "9.760,1.500,-2.250,1.000,0.0100,-0.0200,34.0000,,1",
  "19.520,1.500,-2.250,1.000,0.0000,0.0000,12.5000,119.37,0",
  "29.340,1.500,-2.250,1.000,0.0000,0.0000,12.5000,119.37,0",
  "40.120,1.500,-2.250,1.000,0.0000,0.0000,12.5000,119.37,0",
  "49.940,1.500,-2.250,1.000,0.0000,0.0000,12.5000,119.37,0",
  "59.700,1.500,-2.250,1.000,0.0000,0.0000,12.5000,119.37,0",
];

const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));

// A row written the way the pod's DUMP writes it.
const asDump = (row) => [
  row.t.toFixed(3), row.ax.toFixed(3), row.ay.toFixed(3), row.az.toFixed(3),
  row.gx.toFixed(4), row.gy.toFixed(4), row.gz.toFixed(4),
  row.rpm === null ? "" : row.rpm.toFixed(2), row.nearLimit ? "1" : "0",
].join(",");

// The bytes of an answer, built by hand.
function answer({ format = 1, state = 2, capture = 1, first = 0, total = 0, triggerUs = 0, rows = [], extra = 0 } = {}) {
  const bytes = new Uint8Array(16 + 28 * rows.length + extra);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, format);
  view.setUint8(1, state);
  view.setUint16(2, capture, true);
  view.setUint32(4, first, true);
  view.setUint32(8, total, true);
  view.setUint32(12, triggerUs, true);
  rows.forEach((row, index) => {
    view.setUint32(16 + 28 * index, row[0], true);
    for (let field = 1; field < 7; field++) view.setFloat32(12 + 28 * index + 4 * field, row[field], true);
  });
  return bytes;
}

// Reading one answer --------------------------------------------------------------------
test("an answer from the real firmware gives the capture's state and where its rows start", () => {
  const peek = decodePeek(fromHex(REAL_PEEK));
  assert.equal(peek.state, "RECORDING");
  assert.equal(peek.capture, 1);
  assert.equal(peek.first, 28);
  assert.equal(peek.total, 37);
  assert.equal(peek.rows.length, 9);
});

test("live rows are the rows the download gives, timed from the trigger", () => {
  assert.deepEqual(decodePeek(fromHex(REAL_PEEK)).rows.map(asDump), REAL_DUMP);
});

test("a row past the gyro's flag level has no RPM, like the download", () => {
  const [, , fast, , slow] = decodePeek(fromHex(REAL_PEEK)).rows;
  assert.equal(fast.rpm, null);
  assert.equal(fast.nearLimit, true);
  assert.equal(slow.nearLimit, false);
  assert.ok(Math.abs(slow.rpm - 119.37) < 0.01);
});

test("live rows have the shape of downloaded rows", () => {
  const [row] = decodePeek(fromHex(REAL_PEEK)).rows;
  assert.deepEqual(Object.keys(row), ["t", "ax", "ay", "az", "gx", "gy", "gz", "rpm", "nearLimit", "imu"]);
  assert.equal(row.imu, null);
});

test("a header alone is an answer with no rows", () => {
  const peek = decodePeek(answer({ state: 1, capture: 7 }));
  assert.deepEqual(peek, { state: "ARMED", capture: 7, first: 0, total: 0, rows: [] });
});

test("an answer is read the same from an ArrayBuffer and from part of a larger buffer", () => {
  const bytes = fromHex(REAL_PEEK);
  const padded = new Uint8Array(bytes.length + 5);
  padded.set(bytes, 5);
  const expected = decodePeek(bytes);
  assert.deepEqual(decodePeek(bytes.buffer), expected);
  assert.deepEqual(decodePeek(padded.subarray(5)), expected);
});

test("an answer that is not a whole header and whole rows is refused, with the reason", () => {
  assert.throws(() => decodePeek(new Uint8Array(9)), /too short/);
  assert.throws(() => decodePeek(answer({ rows: [[0, 0, 0, 0, 0, 0, 0]], extra: 3 })), /part of a row/);
  assert.throws(() => decodePeek(answer({ format: 2 })), /format 2/);
  assert.throws(() => decodePeek(answer({ state: 9 })), /state 9/);
  assert.throws(() => decodePeek(answer({ first: 3, total: 3, rows: [[0, 0, 0, 0, 0, 0, 0]] })), /more rows than/);
});

// Putting answers together ------------------------------------------------------------------
const rowsFrom = (first, count) => Array.from({ length: count }, (_, index) => ({ t: 10 * (first + index) }));
const part = (first, count, total, more = {}) => ({ state: "RECORDING", capture: 1, first, total, rows: rowsFrom(first, count), ...more });

test("rows from one answer after another are joined in order", () => {
  const live = new LiveCapture();
  assert.equal(live.next, 0);
  assert.equal(live.add(part(0, 64, 90)), true);
  assert.equal(live.next, 64);
  assert.equal(live.add(part(64, 26, 90)), true);
  assert.deepEqual(live.rows.map((row) => row.t), rowsFrom(0, 90).map((row) => row.t));
});

test("the capture knows when the pod holds rows it has not been sent", () => {
  const live = new LiveCapture();
  live.add(part(0, 64, 90));
  assert.equal(live.behind, true);
  live.add(part(64, 26, 90));
  assert.equal(live.behind, false);
});

test("an answer that does not start at the next row is left out", () => {
  const live = new LiveCapture();
  live.add(part(0, 64, 90));
  assert.equal(live.add(part(0, 64, 90)), false);        // the same rows again
  assert.equal(live.add(part(70, 20, 90)), false);       // rows further on, with a hole before them
  assert.equal(live.rows.length, 64);
});

test("rows of a new capture replace the last one's", () => {
  const live = new LiveCapture();
  live.add(part(0, 40, 40));
  assert.equal(live.add({ state: "ARMED", capture: 2, first: 0, total: 0, rows: [] }), true);
  assert.equal(live.rows.length, 0);
  assert.equal(live.state, "ARMED");
  live.add(part(0, 10, 10, { capture: 2 }));
  assert.equal(live.rows.length, 10);
});

test("a pod that holds fewer rows than were read has started again", () => {
  // The capture number wraps round after 65,536 arms, and a restarted pod counts from one again.
  const live = new LiveCapture();
  live.add(part(0, 40, 40));
  live.add(part(0, 5, 5));
  assert.equal(live.rows.length, 5);
});

test("an answer with nothing new says so", () => {
  const live = new LiveCapture();
  assert.equal(live.add({ state: "ARMED", capture: 1, first: 0, total: 0, rows: [] }), true);    // the state is news
  assert.equal(live.add({ state: "ARMED", capture: 1, first: 0, total: 0, rows: [] }), false);
  assert.equal(live.add({ state: "RECORDING", capture: 1, first: 0, total: 0, rows: [] }), true);
});

// Asking the pod again and again -----------------------------------------------------------------
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function until(condition, what, ms = 1000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await tick();
  }
}

// A pod that holds `held` rows of capture 1 and sends at most 64 at a time.
function fakePod({ held = 0, state = "RECORDING" } = {}) {
  const pod = { held, state, capture: 1, asked: [], fail: false, slow: null };
  pod.peek = async (from) => {
    pod.asked.push(from);
    if (pod.slow) await pod.slow;
    if (pod.fail) throw new Error("no answer for 1.5 seconds.");
    const first = Math.min(from, pod.held);
    return { state: pod.state, capture: pod.capture, first, total: pod.held, rows: rowsFrom(first, Math.min(64, pod.held - first)) };
  };
  return pod;
}

function feedOn(pod, options = {}) {
  const seen = { changes: 0, sleeps: [], rowsAtSleep: [] };
  const feed = new LiveFeed({
    peek: pod.peek,
    onChange: () => {
      seen.changes += 1;
    },
    sleep: async (ms) => {
      seen.sleeps.push(ms);
      seen.rowsAtSleep.push(feed.capture.rows.length);
      await tick();
    },
    ...options,
  });
  return { feed, seen };
}

test("the feed asks from the first row, then from where it has got to", async () => {
  const pod = fakePod({ held: 20 });
  const { feed } = feedOn(pod);
  feed.start();
  await until(() => pod.asked.length >= 2, "a second request");
  feed.stop();
  assert.deepEqual(pod.asked.slice(0, 2), [0, 20]);
  assert.equal(feed.capture.rows.length, 20);
});

test("the feed asks again at once while the pod holds more rows than it sent", async () => {
  const pod = fakePod({ held: 150 });
  const { feed, seen } = feedOn(pod);
  feed.start();
  await until(() => seen.sleeps.length >= 1, "the first pause");
  feed.stop();
  assert.deepEqual(pod.asked.slice(0, 3), [0, 64, 128]);
  assert.deepEqual(seen.rowsAtSleep.slice(0, 1), [150]);    // it first pauses once it has caught up
});

test("once it has caught up, the feed waits before it asks again", async () => {
  const pod = fakePod({ held: 10 });
  const { feed, seen } = feedOn(pod, { intervalMs: 180 });
  feed.start();
  await until(() => seen.sleeps.length >= 2, "two pauses");
  feed.stop();
  assert.deepEqual(seen.sleeps.slice(0, 2), [180, 180]);
});

test("the page is told only when something changed", async () => {
  const pod = fakePod({ held: 10 });
  const { feed, seen } = feedOn(pod);
  feed.start();
  await until(() => pod.asked.length >= 4, "four requests");
  assert.equal(seen.changes, 1);
  pod.held = 12;
  await until(() => feed.capture.rows.length === 12, "the two new rows");
  feed.stop();
  assert.equal(seen.changes, 2);
});

test("a request the pod does not answer is counted and the feed keeps asking", async () => {
  const pod = fakePod({ held: 10 });
  pod.fail = true;
  const { feed, seen } = feedOn(pod);
  feed.start();
  await until(() => feed.misses >= 3, "three misses");
  assert.equal(feed.answers, 0);
  assert.equal(seen.changes, 0);
  pod.fail = false;
  await until(() => feed.capture.rows.length === 10, "the rows once the pod answers");
  feed.stop();
  assert.ok(feed.answers >= 1);
  assert.ok(seen.sleeps.length >= 3);           // a miss is followed by a pause, not by a burst of requests
});

test("an answer that arrives after the feed was stopped is dropped", async () => {
  const pod = fakePod({ held: 10 });
  let release;
  pod.slow = new Promise((resolve) => {
    release = resolve;
  });
  const { feed, seen } = feedOn(pod);
  feed.start();
  await until(() => pod.asked.length === 1, "the first request");
  feed.stop();
  release();
  await tick();
  await tick();
  assert.equal(seen.changes, 0);
  assert.equal(feed.capture.rows.length, 0);
  assert.equal(pod.asked.length, 1);            // and nothing more is asked
});

test("starting again begins a fresh capture and fresh counts", async () => {
  const pod = fakePod({ held: 10 });
  const { feed } = feedOn(pod);
  feed.start();
  await until(() => feed.capture.rows.length === 10, "ten rows");
  feed.stop();
  pod.held = 3;
  pod.capture = 2;
  pod.asked.length = 0;
  feed.start();
  assert.equal(feed.capture.rows.length, 0);
  assert.equal(feed.answers, 0);
  await until(() => feed.capture.rows.length === 3, "three rows of the next capture");
  feed.stop();
  assert.equal(pod.asked[0], 0);
});

test("starting a feed that is already running changes nothing", async () => {
  const pod = fakePod({ held: 10 });
  const { feed } = feedOn(pod);
  feed.start();
  await until(() => feed.capture.rows.length === 10, "ten rows");
  feed.start();
  assert.equal(feed.capture.rows.length, 10);
  feed.stop();
  assert.equal(feed.running, false);
});

test("a pod armed again while the feed runs is followed onto the new capture", async () => {
  const pod = fakePod({ held: 40 });
  const { feed } = feedOn(pod);
  feed.start();
  await until(() => feed.capture.rows.length === 40, "forty rows");
  pod.capture = 2;
  pod.held = 0;
  pod.state = "ARMED";
  await until(() => feed.capture.state === "ARMED", "the new capture");
  assert.equal(feed.capture.rows.length, 0);
  pod.state = "RECORDING";
  pod.held = 7;
  await until(() => feed.capture.rows.length === 7, "its rows");
  feed.stop();
});

// How soon each number showed ------------------------------------------------------------------
test("nothing is timed until a throw is read from the rows", () => {
  const start = { typeAfterS: null, speedAfterS: null };
  assert.deepEqual(noteTiming(start, null, 300), start);
  assert.deepEqual(noteTiming(start, { found: false }, 300), start);
});

test("the first reading of a throw is timed from its release, by the newest row", () => {
  const timing = noteTiming({ typeAfterS: null, speedAfterS: null }, { found: true, releaseS: 0.12, releaseSpeedMps: null }, 650);
  assert.ok(Math.abs(timing.typeAfterS - 0.53) < 1e-9);
  assert.equal(timing.speedAfterS, null);
});

test("speed is timed when it first has a value, and first times are kept", () => {
  let timing = noteTiming({ typeAfterS: null, speedAfterS: null }, { found: true, releaseS: 0.12, releaseSpeedMps: null }, 650);
  timing = noteTiming(timing, { found: true, releaseS: 0.12, releaseSpeedMps: 16.8 }, 960);
  timing = noteTiming(timing, { found: true, releaseS: 0.12, releaseSpeedMps: 16.8 }, 2400);
  assert.ok(Math.abs(timing.typeAfterS - 0.53) < 1e-9);
  assert.ok(Math.abs(timing.speedAfterS - 0.84) < 1e-9);
});
