import { test } from "node:test";
import assert from "node:assert/strict";

import { PodClient } from "../js/client.js";
import { SimPod, SIM_ANGLES } from "../js/transport-sim.js";
import { classify } from "../js/protocol.js";
import { releaseAngles } from "../js/attitude.js";
import { angleStats, truthLine, podView } from "../js/view.js";

// Angles on the bench page: the pod says it can make the fast recording, the
// page arms it for one, fetches it with the throw, and shows what the angle
// maths makes of it. Only the simulated pod can do this so far.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition, what, ms = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(2);
  }
}

async function setup(firmware = "2.5") {
  const sim = new SimPod({ firmware, speed: 2000 });
  const client = new PodClient({ busyAfterMs: 15, replyTimeoutMs: 400, pollMs: 10, dumpIdleMs: 300, retryMs: 5 });
  await client.connect(sim);
  return { sim, client };
}

async function throwAndWait(sim, client, kind = "throw") {
  assert.equal(sim.throwDisc(kind), true);
  await until(() => client.state.pod === "READY", "the recording to end");
}

// What the pod says about itself ------------------------------------------------------------
test("INFO says whether the pod can make a fast recording", () => {
  const line = "DGT-1 fw=2.5.0 target_hz=100 window_s=5 pre=30 cols=9 live=1 vitals=1";
  assert.equal(classify(`${line} fast=1`).info.fast, true);
  assert.equal(classify(line).info.fast, false);
});

test("the simulated 2.5 pod says it can, and the 2.3 pod does not", async (t) => {
  const { client } = await setup("2.5");
  t.after(() => client.disconnect());
  assert.equal(client.state.info.fast, true);
  assert.equal(client.state.info.live, true);
  assert.equal(client.state.info.vitals, true);
  const older = await setup("2.3");
  t.after(() => older.client.disconnect());
  assert.equal(older.client.state.info.fast, false);
});

// Arming -------------------------------------------------------------------------------------
test("arming for angles sends ARM FAST, and with live numbers ARM LIVE FAST", async (t) => {
  const { sim, client } = await setup();
  t.after(() => client.disconnect());
  assert.equal(await client.arm({ fast: true }), "armed");
  assert.equal(sim.received[sim.received.length - 1], "ARM FAST");
  await client.cancel();
  assert.equal(await client.arm({ live: true, fast: true }), "armed");
  assert.equal(sim.received[sim.received.length - 1], "ARM LIVE FAST");
  await client.cancel();
  assert.equal(await client.arm(), "armed");
  assert.equal(sim.received[sim.received.length - 1], "ARM");
});

test("a pod without fast recording refuses ARM FAST", async (t) => {
  const { client } = await setup("2.3");
  t.after(() => client.disconnect());
  await assert.rejects(client.arm({ fast: true }), /refused to arm/);
});

// The fast recording ---------------------------------------------------------------------------
test("the simulated pod's fast recording gives back the angles it was thrown with", async (t) => {
  const { sim, client } = await setup();
  t.after(() => client.disconnect());
  for (let n = 0; n < SIM_ANGLES.length; n += 1) {
    await client.arm({ fast: true });
    await throwAndWait(sim, client);
    const fast = await sim.fast();
    const truth = sim.fastTruth;
    assert.deepEqual(
      { hyzerDeg: truth.hyzerDeg, noseDeg: truth.noseDeg, launchDeg: truth.launchDeg },
      SIM_ANGLES[n], `throw ${n + 1} uses the next set of angles`);
    const result = releaseAngles(fast);
    assert.equal(result.ok, true, `throw ${n + 1}: ${result.reason ?? ""}`);
    assert.ok(Math.abs(result.hyzerDeg - truth.hyzerDeg) <= 1, `throw ${n + 1} hyzer ${result.hyzerDeg} against ${truth.hyzerDeg}`);
    assert.ok(Math.abs(result.noseDeg - truth.noseDeg) <= 1, `throw ${n + 1} nose ${result.noseDeg} against ${truth.noseDeg}`);
    assert.ok(Math.abs(result.launchDeg - truth.launchDeg) <= 1, `throw ${n + 1} launch ${result.launchDeg} against ${truth.launchDeg}`);
    assert.ok(Math.abs(result.speedMps - truth.speedMps) <= 1, `throw ${n + 1} speed ${result.speedMps} against ${truth.speedMps}`);
    await client.download();
    client.markSaved();
  }
});

test("the fast recording is plain numbers that can be stored with the throw", async (t) => {
  const { sim, client } = await setup();
  t.after(() => client.disconnect());
  await client.arm({ fast: true });
  await throwAndWait(sim, client);
  const fast = await sim.fast();
  assert.deepEqual(Object.keys(fast).sort(), ["high", "imu"]);
  assert.deepEqual(Object.keys(fast.imu).sort(), ["ax", "ay", "az", "gx", "gy", "gz", "t"]);
  assert.deepEqual(Object.keys(fast.high).sort(), ["t", "x", "y", "z"]);
  assert.ok(fast.imu.t.length > 400 && fast.high.t.length > 400);
  for (const list of [...Object.values(fast.imu), ...Object.values(fast.high)]) {
    assert.ok(Array.isArray(list) && list.every(Number.isFinite), "every reading is a finite number");
  }
  assert.equal(new Set(Object.values(fast.imu).map((list) => list.length)).size, 1, "the IMU's lists are one length");
  assert.equal(new Set(Object.values(fast.high).map((list) => list.length)).size, 1, "the high-g lists are one length");
});

test("a hand spin's fast recording holds no throw", async (t) => {
  const { sim, client } = await setup();
  t.after(() => client.disconnect());
  await client.arm({ fast: true });
  await throwAndWait(sim, client, "handspin");
  const result = releaseAngles(await sim.fast());
  assert.deepEqual(result, { ok: false, reason: "no-throw" });
});

test("there is no fast recording unless the pod was armed for one", async (t) => {
  const { sim, client } = await setup();
  t.after(() => client.disconnect());
  await assert.rejects(sim.fast(), /no fast recording/);
  await client.arm();
  await throwAndWait(sim, client);
  await assert.rejects(sim.fast(), /no fast recording/);
});

test("arming again throws the last fast recording away", async (t) => {
  const { sim, client } = await setup();
  t.after(() => client.disconnect());
  await client.arm({ fast: true });
  await throwAndWait(sim, client);
  await sim.fast();
  await client.download();
  client.markSaved();
  await client.arm();
  await assert.rejects(sim.fast(), /no fast recording/);
});

test("a pod on older firmware has no fast recording to give", async (t) => {
  const { sim, client } = await setup("2.3");
  t.after(() => client.disconnect());
  await assert.rejects(sim.fast(), /cannot make a fast recording/);
});

test("an unconnected pod gives no fast recording", async () => {
  const sim = new SimPod({ firmware: "2.5", speed: 2000 });
  await assert.rejects(sim.fast(), /Not connected/);
});

// What the throw page shows --------------------------------------------------------------------
const good = {
  ok: true, hyzerDeg: 12.34, noseDeg: -2.04, launchDeg: 8.26, speedMps: 24.9,
  stillGrade: "still", sinceStillMs: 700, clippedMs: 12,
};
const values = (view) => Object.fromEntries(view.items.map((item) => [item.name, item.value]));
const smalls = (view) => Object.fromEntries(view.items.map((item) => [item.name, item.small]));

test("the four numbers, each said in words", () => {
  const view = angleStats({ result: good });
  assert.equal(view.title, "Angles at release (test)");
  assert.deepEqual(values(view), {
    "Hyzer angle": "12.3° hyzer", "Nose angle": "2.0° nose down", "Launch angle": "8.3° upward", "Speed, measured": "56 mph",
  });
  assert.equal(smalls(view)["Speed, measured"], "90 km/h, from the push of the throw");
  assert.equal(view.reason, null);
});

test("the other side of each angle", () => {
  const view = angleStats({ result: { ...good, hyzerDeg: -8.11, noseDeg: 3.14, launchDeg: -1.26 } });
  assert.deepEqual(values(view), {
    "Hyzer angle": "8.1° anhyzer", "Nose angle": "3.1° nose up", "Launch angle": "1.3° downward", "Speed, measured": "56 mph",
  });
});

test("an angle that rounds to nothing is flat or level, with no side", () => {
  const view = angleStats({ result: { ...good, hyzerDeg: -0.04, noseDeg: 0.03, launchDeg: 0.049 } });
  assert.equal(values(view)["Hyzer angle"], "0.0°, flat");
  assert.equal(values(view)["Nose angle"], "0.0°, level");
  assert.equal(values(view)["Launch angle"], "0.0°, level");
});

test("every result carries the warning that this is a test", () => {
  const view = angleStats({ result: good });
  assert.equal(view.notes.length, 1);
  assert.match(view.notes[0], /^Test build\. /);
  assert.match(view.notes[0], /not against video/);
});

test("a disc held only loosely still gets a note", () => {
  const view = angleStats({ result: { ...good, stillGrade: "loose" } });
  assert.equal(view.notes.length, 2);
  assert.match(view.notes[0], /only held loosely still/);
});

test("a long gap between holding still and throwing gets a note with the gap", () => {
  const view = angleStats({ result: { ...good, sinceStillMs: 6400 } });
  assert.equal(view.notes.length, 2);
  assert.match(view.notes[0], /6\.4 s after/);
  assert.equal(angleStats({ result: { ...good, sinceStillMs: 5000 } }).notes.length, 1);
});

test("a plain reason when there are no angles", () => {
  const reason = (code) => {
    const view = angleStats({ result: { ok: false, reason: code } });
    assert.deepEqual(view.items, []);
    assert.deepEqual(view.notes, []);
    return view.reason;
  };
  assert.match(reason("no-still"), /never held still/);
  assert.match(reason("no-still"), /within about five seconds/);
  assert.match(reason("no-throw"), /No throw was found in the fast recording/);
  assert.match(reason("no-release"), /ended before the disc had left the hand/);
  assert.match(reason("no-data"), /fast recording is empty/);
});

test("a fast recording that could not be fetched says why", () => {
  const view = angleStats({ result: null, error: "The pod holds no fast recording." });
  assert.deepEqual(view.items, []);
  assert.equal(view.reason, "No angles: the fast recording did not arrive with this throw. The pod holds no fast recording.");
});

test("a throw with no fast recording has no angles block at all", () => {
  assert.equal(angleStats({ result: null }), null);
});

// Around the throw -----------------------------------------------------------------------------
const armed = {
  link: "connected", pod: "ARMED", summary: null, saved: false, firmware: "2.5.0", info: null,
  bench: null, download: null, notice: null, error: null,
};

test("armed with angles on, the panel says to hold still and then throw", () => {
  const on = podView({ state: armed, sim: false, bluetooth: false, confirmDiscard: false, failure: null, angles: true });
  assert.match(on.detail, /Angles are on: hold the disc still for a moment, then throw within about five seconds\./);
  const off = podView({ state: armed, sim: false, bluetooth: false, confirmDiscard: false, failure: null });
  assert.doesNotMatch(off.detail, /Angles are on/);
});

test("the simulated throw's true angles, as one line for the console", () => {
  assert.equal(truthLine({ hyzerDeg: 12, noseDeg: -2, launchDeg: 8, speedMps: 21.7 }),
    "The simulated throw was made with 12.0° hyzer, 2.0° nose down, 8.0° upward launch, at 49 mph. "
    + "The angles above should read within about a degree of that.");
  assert.equal(truthLine({ hyzerDeg: 0, noseDeg: 1, launchDeg: 5, speedMps: 21.7 }),
    "The simulated throw was made with 0.0°, flat, 1.0° nose up, 5.0° upward launch, at 49 mph. "
    + "The angles above should read within about a degree of that.");
});
