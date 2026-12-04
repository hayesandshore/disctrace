import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { parseFast } from "../js/fast-wire.js";
import { releaseAngles } from "../js/attitude.js";
import { angleStats } from "../js/view.js";
import { WifiTransport } from "../js/transport-wifi.js";
import { FakeWifiPod } from "./fake-pod-http.js";

// The fast recording as firmware 2.5 sends it, and what the page makes of it.
// The files in fixtures/fw25-fast/ were made by the firmware itself, run in its
// simulator on made-up throws with known angles (firmware/tests/replay_fast.py).

const fixture = (name) => new URL(`./fixtures/fw25-fast/${name}`, import.meta.url);
const bytesOf = (name) => new Uint8Array(readFileSync(fixture(`${name}.bin`)));
const truthOf = (name) => JSON.parse(readFileSync(fixture(`${name}.json`), "utf8"));

/** A small fast recording, built by hand: the IMU at 400 readings a second and
 *  the high-g sensor at 200, both started at the moment the pod armed. */
function built({ imuCount = 40, highCount = 20, marks = 3, imuTotal = imuCount, highTotal = highCount, flags = 1, cut = 0, version = 1 } = {}) {
  const size = 56 + 16 * marks + 12 * imuCount + 6 * highCount;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set([..."DGF1"].map((c) => c.charCodeAt(0)));
  view.setUint8(4, version);
  view.setUint8(5, flags);
  view.setUint16(6, 7, true);                 // capture number
  view.setUint32(8, 60000, true);             // trigger, us since arming
  view.setUint32(12, 100000, true);           // end
  view.setUint16(16, 416, true);
  view.setUint16(18, 400, true);
  view.setUint32(20, imuCount, true);
  view.setUint32(24, highCount, true);
  view.setUint32(28, imuTotal, true);
  view.setUint32(32, highTotal, true);
  view.setUint16(36, 2, true);                // IMU overflows
  view.setUint16(38, 1, true);
  view.setUint16(40, marks, true);
  view.setFloat32(44, 0.001, true);
  view.setFloat32(48, 0.0005, true);
  view.setFloat32(52, 0.05, true);
  let at = 56;
  for (let i = 0; i < marks; i += 1, at += 16) {
    // Each mark is taken half a reading after the newest reading was made.
    const us = 50000 * i;
    view.setUint32(at, us + 1250, true);
    view.setUint32(at + 4, us / 2500, true);
    view.setUint32(at + 8, us + 2500, true);
    view.setUint32(at + 12, us / 5000, true);
  }
  for (let i = 0; i < imuCount; i += 1, at += 12) {
    [i, -i, 100 + i, 2000, -2000, i * 10].forEach((value, axis) => view.setInt16(at + 2 * axis, value, true));
  }
  for (let i = 0; i < highCount; i += 1, at += 6) {
    [i, -20, 20 + i].forEach((value, axis) => view.setInt16(at + 2 * axis, value, true));
  }
  return bytes.subarray(0, size - cut);
}

const near = (value, wanted, within, what) => assert.ok(Math.abs(value - wanted) <= within, `${what}: ${value} against ${wanted}`);

// Reading the bytes ----------------------------------------------------------------------------
test("readings come out in the angle maths' units, in order", () => {
  const { imu, high } = parseFast(built());
  assert.equal(imu.t.length, 40);
  assert.equal(high.t.length, 20);
  for (const list of Object.values(imu)) assert.equal(list.length, 40);
  for (const list of Object.values(high)) assert.equal(list.length, 20);
  near(imu.gx[3], 0.003, 1e-6, "gyro x");
  near(imu.gy[3], -0.003, 1e-6, "gyro y");
  near(imu.gz[39], 0.139, 1e-6, "gyro z");
  near(imu.ax[0], 1, 1e-6, "acceleration x");
  near(imu.ay[0], -1, 1e-6, "acceleration y");
  near(imu.az[5], 0.025, 1e-6, "acceleration z");
  near(high.x[19], 0.95, 1e-6, "high-g x");
  near(high.y[0], -1, 1e-6, "high-g y");
  near(high.z[2], 1.1, 1e-6, "high-g z");
});

test("times are in ms from the trigger, on the pod's clock, from the marks", () => {
  const { imu, high } = parseFast(built());
  // The first IMU reading was made 2.5 ms after arming: 57.5 ms before the trigger.
  near(imu.t[0], -57.5, 0.01, "first IMU reading");
  near(imu.t[1] - imu.t[0], 2.5, 1e-6, "IMU step");
  near(imu.t[39], 40, 0.01, "last IMU reading");
  near(high.t[0], -55, 0.01, "first high-g reading");
  near(high.t[1] - high.t[0], 5, 1e-6, "high-g step");
});

test("the rates are the ones the chips really ran at, not the ones they claim", () => {
  const { meta } = parseFast(built());
  assert.equal(meta.imuHz, 400);
  assert.equal(meta.highHz, 200);
});

test("only the last readings are held once the pod's memory has gone round", () => {
  // 1,000 IMU readings made, the last 40 kept: the first kept one is reading 961.
  const { imu } = parseFast(built({ imuTotal: 1000 }));
  near(imu.t[0], 960 * 2.5 + 2.5 - 60, 0.01, "first kept reading");
});

test("what the pod says about the recording comes along", () => {
  assert.deepEqual(parseFast(built()).meta, {
    capture: 7, quickBus: true, restarted: false, imuHz: 400, highHz: 200, imuLost: 2, highLost: 1, lengthS: 0.1,
  });
  const slow = parseFast(built({ flags: 2 })).meta;
  assert.equal(slow.quickBus, false);
  assert.equal(slow.restarted, true);
});

test("with too few marks the chips' own rates are used, counted back from the end", () => {
  const { imu, meta } = parseFast(built({ marks: 1 }));
  assert.equal(meta.imuHz, 416);
  near(imu.t[39], 40 - 0.5 * 1000 / 416, 0.01, "last IMU reading");
  near(imu.t[1] - imu.t[0], 1000 / 416, 1e-6, "IMU step");
});

test("bytes that are not a whole fast recording are refused in plain words", () => {
  assert.throws(() => parseFast(new TextEncoder().encode("The pod holds no fast recording.\r\n")), /not a fast recording/);
  assert.throws(() => parseFast(new Uint8Array(10)), /not a fast recording/);
  assert.throws(() => parseFast(built({ cut: 30 })), /arrived incomplete: 674 of 704 bytes/);
  assert.throws(() => parseFast(built({ version: 2 })), /newer form \(2\)/);
});

test("an ArrayBuffer is read as well as a list of bytes", () => {
  const bytes = built();
  assert.equal(parseFast(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)).imu.t.length, 40);
});

// The firmware's own recordings of made-up throws -----------------------------------------------
for (const [name, bus] of [["backhand-hyzer", "400 kHz"], ["forehand-anhyzer", "400 kHz"], ["backhand-flat-slow-bus", "100 kHz"]]) {
  test(`the firmware's recording of a made-up throw gives back its angles: ${name}, ${bus} bus`, () => {
    const fast = parseFast(bytesOf(name));
    const truth = truthOf(name);
    assert.equal(fast.meta.quickBus, bus === "400 kHz");
    assert.equal(fast.meta.imuLost + fast.meta.highLost, 0);
    // The simulated chips run 1.5% fast and 0.8% slow, and the marks have to find that.
    near(fast.meta.imuHz, (bus === "400 kHz" ? 416 : 104) * 1.015, 0.3, "IMU rate");
    near(fast.meta.highHz, (bus === "400 kHz" ? 400 : 100) * 0.992, 0.3, "high-g rate");
    const result = releaseAngles(fast);
    assert.equal(result.ok, true, result.reason);
    near(result.hyzerDeg, truth.hyzerDeg, 1, "hyzer");
    near(result.noseDeg, truth.noseDeg, 1, "nose");
    near(result.launchDeg, truth.launchDeg, 1, "launch");
    near(result.speedMps, truth.speedMps, 0.5, "speed");
    near(result.spinRadS, truth.spinRadS, 1, "spin");
    near(result.releaseMs, truth.releaseMsAfterTrigger, bus === "400 kHz" ? 3 : 8, "release, ms from the trigger");
    assert.equal(result.stillGrade, "still");
  });
}

test("the recording reaches back from before the still moment to after the release", () => {
  const fast = parseFast(bytesOf("backhand-hyzer"));
  const truth = truthOf("backhand-hyzer");
  assert.ok(fast.imu.t[0] < truth.releaseMsAfterTrigger - 2000, `starts at ${fast.imu.t[0]} ms`);
  near(fast.imu.t[fast.imu.t.length - 1], 500, 15, "ends half a second after the trigger");
  near(fast.high.t[fast.high.t.length - 1], 500, 15, "the high-g sensor too");
});

// Fetching it over Wi-Fi --------------------------------------------------------------------------
async function connected(pod) {
  const transport = new WifiTransport({ base: "http://192.168.4.1/", fetch: pod.fetch });
  await transport.connect();
  return transport;
}

test("the Wi-Fi link fetches the fast recording and hands it over ready for the maths", async () => {
  const pod = new FakeWifiPod();
  pod.fastStatus = 200;
  pod.fastBytes = bytesOf("backhand-hyzer");
  pod.pieceBytes = 1024;                     // as the pod sends it: about 1 kB at a time
  const transport = await connected(pod);
  const fast = await transport.fast();
  const asked = pod.requests[pod.requests.length - 1];
  assert.deepEqual([asked.method, asked.path], ["GET", "/api/fast"]);
  assert.equal(releaseAngles(fast).ok, true);
  assert.equal(transport.connected, true);
  await transport.disconnect();
});

test("a pod that holds no fast recording gives a plain reason, and the link stays up", async () => {
  const pod = new FakeWifiPod();
  const transport = await connected(pod);
  await assert.rejects(transport.fast(), { message: "The pod holds no fast recording." });
  assert.equal(transport.connected, true);
  await transport.disconnect();
});

test("a fast recording cut short on the way is refused", async () => {
  const pod = new FakeWifiPod();
  pod.fastStatus = 200;
  pod.fastBytes = bytesOf("backhand-hyzer").subarray(0, 5000);
  const transport = await connected(pod);
  await assert.rejects(transport.fast(), /arrived incomplete: 5000 of 28062 bytes/);
  await transport.disconnect();
});

test("a fast recording that does not arrive in time fails without hanging", async () => {
  const pod = new FakeWifiPod();
  const transport = await connected(pod);
  pod.answers = false;
  await assert.rejects(transport.fast(40), /did not arrive in 0\.04 seconds/);
  await transport.disconnect();
});

// What the throw page adds for a real pod's recording ---------------------------------------------
const good = { ok: true, hyzerDeg: 12, noseDeg: -2, launchDeg: 8, speedMps: 21.7, stillGrade: "still", sinceStillMs: 700 };
const meta = { capture: 1, quickBus: true, restarted: false, imuHz: 422.2, highHz: 396.8, imuLost: 0, highLost: 0, lengthS: 3.68 };

test("a real pod's fast recording says how long it is and how fast it ran", () => {
  const { notes } = angleStats({ result: good, meta });
  assert.equal(notes[notes.length - 1], "Fast recording: 3.7 s, the IMU at 422 readings a second and the high-g sensor at 397.");
  assert.match(angleStats({ result: good, meta: { ...meta, quickBus: false, imuHz: 105.6, highHz: 99.1 } }).notes.pop(),
    /the IMU at 106 readings a second and the high-g sensor at 99, on the slower sensor bus\.$/);
});

test("lost readings are said, with how often", () => {
  assert.match(angleStats({ result: good, meta: { ...meta, highLost: 1 } }).notes[0],
    /lost readings during this fast recording \(a sensor's memory overflowed once\), so these angles may be off/);
  assert.match(angleStats({ result: good, meta: { ...meta, imuLost: 2, highLost: 1 } }).notes[0], /overflowed 3 times/);
  assert.match(angleStats({ result: good, meta: { ...meta, restarted: true } }).notes[0], /^The pod lost readings during this fast recording, so/);
  assert.equal(angleStats({ result: good, meta }).notes.length, 2);
});
