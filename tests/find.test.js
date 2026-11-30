import { test } from "node:test";
import assert from "node:assert/strict";

import { parseVitals, closeness, tickEveryMs, SignalTrack, VitalsFeed, vitalsWanted } from "../js/find.js";

// Reading the pod's answer -------------------------------------------------------------------
test("a vitals line gives battery volts, battery percent and signal strength", () => {
  assert.deepEqual(parseVitals("VITALS bat_v=3.92 bat_pct=71.4 rssi=-58\r\n"), { batV: 3.92, batPct: 71.4, rssi: -58 });
});

test("a number the pod left out is null, not zero", () => {
  assert.deepEqual(parseVitals("VITALS rssi=-64\r\n"), { batV: null, batPct: null, rssi: -64 });
  assert.deepEqual(parseVitals("VITALS bat_v=4.01 bat_pct=88.0"), { batV: 4.01, batPct: 88, rssi: null });
  assert.deepEqual(parseVitals("VITALS\r\n"), { batV: null, batPct: null, rssi: null });
});

test("a number that is not a number is left out", () => {
  assert.deepEqual(parseVitals("VITALS bat_v=abc bat_pct= rssi=-58"), { batV: null, batPct: null, rssi: -58 });
});

test("fields this page does not know are ignored", () => {
  assert.equal(parseVitals("VITALS bat_pct=50.0 temp_c=21.5 rssi=-40").rssi, -40);
});

test("an answer that is not a vitals line is refused", () => {
  assert.throws(() => parseVitals("<!doctype html><title>DiscTrace bench</title>"), /not a vitals line/);
  assert.throws(() => parseVitals(""), /not a vitals line/);
});

// Signal strength as closeness -----------------------------------------------------------------
test("closeness runs from 0 at the edge of reach to 100 with the phone on the disc", () => {
  assert.equal(closeness(-90), 0);
  assert.equal(closeness(-60), 50);
  assert.equal(closeness(-30), 100);
  assert.equal(closeness(-100), 0);     // weaker than the scale: still 0
  assert.equal(closeness(-12), 100);    // stronger than the scale: still 100
});

test("the tick is slow at the edge of reach and fast up close", () => {
  assert.equal(tickEveryMs(0), 1200);
  assert.equal(tickEveryMs(100), 150);
  assert.ok(tickEveryMs(50) < tickEveryMs(25) && tickEveryMs(75) < tickEveryMs(50));
});

// Following the signal while walking -------------------------------------------------------------
// Readings a third of a second apart, as the finder asks for them.
function walk(track, values, startMs = 0) {
  values.forEach((rssi, index) => track.add(rssi, startMs + 333 * index));
  return track.reading;
}

test("with no readings there is nothing to show", () => {
  assert.equal(new SignalTrack().reading, null);
});

test("one odd reading does not move the meter", () => {
  const steady = walk(new SignalTrack(), [-60, -60, -60, -60, -60]);
  const spiked = walk(new SignalTrack(), [-60, -60, -60, -41, -60]);
  assert.equal(spiked.rssi, steady.rssi);
  assert.equal(spiked.closeness, 50);
});

test("the trend is not called until there are enough readings to tell", () => {
  assert.equal(walk(new SignalTrack(), [-70, -69, -68]).trend, null);
});

test("a signal that keeps rising is getting closer", () => {
  assert.equal(walk(new SignalTrack(), [-72, -71, -72, -70, -66, -65, -64, -63]).trend, "closer");
});

test("a signal that keeps falling is getting further", () => {
  assert.equal(walk(new SignalTrack(), [-60, -61, -60, -62, -66, -67, -68, -69]).trend, "further");
});

test("a signal that only wobbles is about the same", () => {
  assert.equal(walk(new SignalTrack(), [-60, -62, -59, -61, -60, -62, -61, -59]).trend, "steady");
});

test("after a gap in the readings the trend starts again", () => {
  // Out of reach for a while: what the signal did before says nothing about now.
  const track = new SignalTrack();
  walk(track, [-80, -80, -80, -80, -80, -80, -80, -80]);
  const back = walk(track, [-50, -50, -50], 20000);
  assert.equal(back.trend, null);
  assert.equal(back.rssi, -50);
});

test("clearing the track forgets everything", () => {
  const track = new SignalTrack();
  walk(track, [-60, -60, -60]);
  track.reset();
  assert.equal(track.reading, null);
});

// Asking the pod again and again ---------------------------------------------------------------
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function until(condition, what, ms = 1000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await tick();
  }
}

// A pod, and a feed on it whose pauses only end when the test says so (or the feed is poked).
function feedOn({ intervalMs = 30000 } = {}) {
  const pod = { asked: 0, fail: false, vitals: { batV: 3.92, batPct: 71.4, rssi: -58 } };
  const seen = { readings: [], misses: 0, pauses: [], release: [] };
  const state = { intervalMs };
  const feed = new VitalsFeed({
    read: async () => {
      pod.asked += 1;
      if (pod.fail) throw new Error("no answer for 1.5 seconds.");
      return pod.vitals;
    },
    onReading: (reading) => seen.readings.push(reading),
    onMiss: () => {
      seen.misses += 1;
    },
    interval: () => state.intervalMs,
    sleep: (ms) => new Promise((resolve) => {
      seen.pauses.push(ms);
      seen.release.push(resolve);
    }),
  });
  const endPause = () => seen.release.shift()();
  return { pod, seen, state, feed, endPause };
}

test("the feed asks at once, hands over the reading, then pauses for the interval", async () => {
  const { pod, seen, feed } = feedOn();
  feed.start();
  await until(() => seen.pauses.length === 1, "the first pause");
  feed.stop();
  assert.equal(pod.asked, 1);
  assert.deepEqual(seen.readings, [pod.vitals]);
  assert.deepEqual(seen.pauses, [30000]);
});

test("the feed asks again when its pause ends", async () => {
  const { pod, seen, feed, endPause } = feedOn();
  feed.start();
  await until(() => seen.pauses.length === 1, "the first pause");
  endPause();
  await until(() => seen.pauses.length === 2, "the second pause");
  feed.stop();
  assert.equal(pod.asked, 2);
});

test("a poke cuts the pause short, and the next pause uses the interval of that moment", async () => {
  // Opening the finder: the battery's 30 seconds must not stand between the tap and the first reading.
  const { pod, seen, state, feed } = feedOn();
  feed.start();
  await until(() => seen.pauses.length === 1, "the first pause");
  state.intervalMs = 300;
  feed.poke();
  await until(() => seen.pauses.length === 2, "the second pause");
  feed.stop();
  assert.equal(pod.asked, 2);
  assert.deepEqual(seen.pauses, [30000, 300]);
});

test("a request the pod does not answer is a miss, and the feed keeps asking", async () => {
  const { pod, seen, feed, endPause } = feedOn({ intervalMs: 300 });
  pod.fail = true;
  feed.start();
  await until(() => seen.pauses.length === 1, "the first pause");
  assert.equal(seen.misses, 1);
  assert.equal(feed.misses, 1);
  endPause();
  await until(() => seen.pauses.length === 2, "the second pause");
  assert.equal(feed.misses, 2);
  pod.fail = false;
  endPause();
  await until(() => seen.readings.length === 1, "a reading once the pod answers");
  feed.stop();
  assert.equal(feed.misses, 0);        // misses in a row: an answer clears them
});

test("a stopped feed asks nothing more, and drops an answer that was on its way", async () => {
  const pod = { asked: 0 };
  let answer;
  const readings = [];
  const feed = new VitalsFeed({
    read: () => {
      pod.asked += 1;
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
    onReading: (reading) => readings.push(reading),
    interval: () => 300,
    sleep: () => tick(),
  });
  feed.start();
  await until(() => pod.asked === 1, "the first request");
  feed.stop();
  answer({ batV: 4, batPct: 90, rssi: -50 });
  await tick();
  await tick();
  assert.deepEqual(readings, []);
  assert.equal(pod.asked, 1);
  assert.equal(feed.running, false);
});

test("starting a feed that is running does not start a second one", async () => {
  const { pod, seen, feed } = feedOn();
  feed.start();
  feed.start();
  await until(() => seen.pauses.length === 1, "the first pause");
  await tick();
  feed.stop();
  assert.equal(pod.asked, 1);
});

// When to ask ------------------------------------------------------------------------------------
test("the battery is not asked for while the pod is measuring a throw", () => {
  assert.equal(vitalsWanted({ ok: true, finding: false, pod: "IDLE" }), true);
  assert.equal(vitalsWanted({ ok: true, finding: false, pod: "READY" }), true);
  assert.equal(vitalsWanted({ ok: true, finding: false, pod: "ARMED" }), false);
  assert.equal(vitalsWanted({ ok: true, finding: false, pod: "RECORDING" }), false);
});

test("an open finder keeps asking whatever the pod is doing", () => {
  assert.equal(vitalsWanted({ ok: true, finding: true, pod: "ARMED" }), true);
  assert.equal(vitalsWanted({ ok: true, finding: true, pod: "RECORDING" }), true);
});

test("a pod that cannot report vitals is never asked", () => {
  assert.equal(vitalsWanted({ ok: false, finding: false, pod: "IDLE" }), false);
  assert.equal(vitalsWanted({ ok: false, finding: true, pod: "IDLE" }), false);
});
