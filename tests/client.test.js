import { test } from "node:test";
import assert from "node:assert/strict";

import { PodClient } from "../js/client.js";
import { SimPod } from "../js/transport-sim.js";
import { HEADER_9, HEADER_12, LineSplitter, classify } from "../js/protocol.js";
import { BleTransport } from "../js/transport-ble.js";
import { FakePod } from "./fake-bluetooth.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition, what, ms = 2000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(2);
  }
}

// A fast simulated pod and a client with short timings, already connected.
async function setup({ firmware = "1.1", ...simOptions } = {}) {
  const sim = new SimPod({ firmware, speed: 2000, ...simOptions });
  const client = new PodClient({ busyAfterMs: 15, replyTimeoutMs: 400, pollMs: 10, dumpIdleMs: 300, retryMs: 5 });
  await client.connect(sim);
  return { sim, client };
}

async function armAndThrow(sim, client, kind = "throw") {
  assert.equal(await client.arm(), "armed");
  assert.equal(sim.throwDisc(kind), true);
  await until(() => client.state.pod === "READY", "READY after the throw");
}

// The simulated pod itself -------------------------------------------------------
test("simulated pod sends replies in pieces of at most 20 bytes ending in CRLF", async () => {
  const sim = new SimPod({ speed: 2000 });
  const pieces = [];
  sim.onData = (text) => pieces.push(text);
  await sim.connect();
  await sim.write("ARM\n");
  sim.throwDisc("handspin");
  await until(() => pieces.join("").includes("READY"), "pushed READY");
  await sim.write("DUMP\n");
  await until(() => pieces.join("").includes("END\r\n"), "END");
  assert.ok(pieces.every((piece) => piece.length <= 20));
  assert.ok(pieces.some((piece) => piece.length === 20));
  const lines = new LineSplitter().push(pieces.join(""));
  assert.equal(lines[0], "ARMED");
  assert.equal(lines[2], HEADER_12);
  assert.equal(lines[lines.length - 1], "END");
});

test("simulated 1.1 pod rows match the summary it reports", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  const { rows, summary } = await client.download();
  assert.equal(rows.length, summary.samples);
  assert.equal(summary.nearLimit, true);          // a real throw is far past the gyro limit
  assert.ok(rows[0].t < 0 && rows.some((row) => row.t === 0));
  assert.ok(rows[rows.length - 1].t >= 9990);     // ten-second window
});

test("simulated hand spin stays under the gyro limit", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client, "handspin");
  assert.equal(client.state.summary.nearLimit, false);
  assert.ok(client.state.summary.peakAbsRpm > 150 && client.state.summary.peakAbsRpm < 300);
});

// Connecting ---------------------------------------------------------------------
test("on connect the client asks STATUS first, then INFO", async () => {
  const { sim, client } = await setup();
  assert.deepEqual(sim.received, ["STATUS", "INFO"]);
  assert.equal(client.state.link, "connected");
  assert.equal(client.state.pod, "IDLE");
  assert.equal(client.state.firmware, "1.1");
  assert.equal(client.state.info.cols, 12);
});

test("a pod that does not know INFO is treated as firmware 1.0", async () => {
  const { client } = await setup({ firmware: "1.0" });
  assert.equal(client.state.firmware, "1.0");
  assert.equal(client.state.info, null);
  assert.equal(client.state.pod, "IDLE");
});

test("connecting to a pod that already holds a capture shows it as READY and unsaved", async () => {
  const sim = new SimPod({ speed: 2000 });
  const first = new PodClient({ pollMs: 10 });
  await first.connect(sim);
  await armAndThrow(sim, first);
  await first.disconnect();
  const { client } = { client: new PodClient({ pollMs: 10 }) };
  await client.connect(sim);
  assert.equal(client.state.pod, "READY");
  assert.equal(client.needsDiscardConfirm, true);
});

test("the Drive version of firmware 1.0 pushes READY, warns about unsaved captures, and sends nine columns", async () => {
  const { sim, client } = await setup({ firmware: "1.0-drive" });
  assert.equal(client.state.firmware, "1.0");
  await client.arm();
  sim.received.length = 0;
  sim.throwDisc("throw");
  await until(() => client.state.pod === "READY", "pushed READY");
  assert.equal(await client.arm(), "unsaved");
  const got = await client.download();
  assert.equal(got.columns, 9);
  assert.ok(got.rows.length > 500 && got.rows.length < 540);
});

// Arming and capturing -------------------------------------------------------------
test("arm resolves once the pod replies ARMED", async () => {
  const { sim, client } = await setup();
  assert.equal(await client.arm(), "armed");
  assert.equal(client.state.pod, "ARMED");
  assert.equal(sim.received.filter((command) => command === "ARM").length, 1);
});

test("cancel returns an armed pod to IDLE", async () => {
  const { client } = await setup();
  await client.arm();
  await client.cancel();
  assert.equal(client.state.pod, "IDLE");
});

test("a 1.1 pod's pushed READY is picked up without polling", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  assert.ok(client.state.summary.samples > 1000);
  assert.equal(client.state.saved, false);
});

test("a 1.0 pod's READY is found by polling, showing RECORDING while it is silent", async () => {
  const { sim, client } = await setup({ firmware: "1.0", speed: 100 }); // 5 s window -> 50 ms
  const seen = new Set();
  client.on("change", () => seen.add(client.state.pod));
  await armAndThrow(sim, client);
  assert.ok(seen.has("RECORDING"));
  assert.ok(client.state.summary.samples > 500 && client.state.summary.samples < 540);
});

test("the client never sends ARM on its own", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  sim.setOutOfRange(true);
  await until(() => client.state.link !== "connected", "link down");
  sim.setOutOfRange(false);
  await until(() => client.state.link === "connected", "reconnect");
  await client.refresh();
  assert.equal(sim.received.filter((command) => command === "ARM").length, 1);
});

// Protecting an unsaved throw -------------------------------------------------------
test("arming over an unsaved capture reports unsaved and leaves it in place", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  assert.equal(client.needsDiscardConfirm, true);
  assert.equal(await client.arm(), "unsaved");
  assert.equal(client.state.pod, "READY");
});

test("arming again after the warning discards and arms", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  await client.arm();
  assert.equal(await client.arm(), "armed");
  assert.equal(client.state.pod, "ARMED");
  assert.equal(client.state.summary, null);
});

test("a capture marked saved no longer needs a discard confirmation", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  await client.download();
  client.markSaved();
  assert.equal(client.needsDiscardConfirm, false);
  assert.equal(await client.arm(), "armed");
});

test("a new capture after a saved one needs confirmation again", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  await client.download();
  client.markSaved();
  await armAndThrow(sim, client, "handspin");
  assert.equal(client.needsDiscardConfirm, true);
});

// Downloading ------------------------------------------------------------------------
test("download returns validated rows, the CSV text and the fresh summary", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  const got = await client.download();
  assert.equal(got.columns, 12);
  assert.ok(got.csv.startsWith(`${HEADER_12}\n`));
  assert.equal(got.csv.trim().split("\n").length, got.rows.length + 1);
  assert.equal(got.summary.samples, got.rows.length);
  assert.equal(client.state.download, null);
});

test("download asks for a fresh STATUS before DUMP", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  sim.received.length = 0;
  await client.download();
  assert.deepEqual(sim.received, ["STATUS", "DUMP"]);
});

test("download reports progress as rows arrive", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  const progress = [];
  client.on("change", () => client.state.download && progress.push(client.state.download.received));
  await client.download();
  assert.ok(progress.length > 3);
  assert.ok(progress[progress.length - 1] > 1000);
});

test("download from a 1.0 pod gives nine-column rows", async () => {
  const { sim, client } = await setup({ firmware: "1.0" });
  await armAndThrow(sim, client);
  const got = await client.download();
  assert.equal(got.columns, 9);
  assert.ok(got.csv.startsWith(`${HEADER_9}\n`));
  assert.equal(got.rows[0].imu, null);
});

test("download is refused when the pod has no capture", async () => {
  const { client } = await setup();
  await assert.rejects(client.download(), /no capture/i);
});

test("a download missing a row is rejected and nothing is returned", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  sim.faultNextDump = "drop-row";
  await assert.rejects(client.download(), /expected \d+ rows, got \d+/);
  assert.equal(client.state.download, null);
  assert.equal(client.state.pod, "READY");
});

test("a download cut off by range loss is rejected, and a retry after reconnect succeeds", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  sim.faultNextDump = "drop-link";
  await assert.rejects(client.download(), /disconnect/i);
  await until(() => client.state.link === "connected", "reconnect");
  await until(() => client.state.pod === "READY", "READY after reconnect");
  const got = await client.download();
  assert.equal(got.rows.length, got.summary.samples);
});

test("a download that stalls is rejected", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  sim.faultNextDump = "stall";
  await assert.rejects(client.download(), /stalled/i);
});

// Range loss ---------------------------------------------------------------------------
test("losing the link while armed keeps the last known pod state and reconnects", async () => {
  const { sim, client } = await setup();
  await client.arm();
  sim.setOutOfRange(true);
  await until(() => client.state.link === "reconnecting", "reconnecting");
  assert.equal(client.state.pod, "ARMED");
  sim.throwDisc("throw");
  await sleep(20);
  sim.setOutOfRange(false);
  await until(() => client.state.link === "connected" && client.state.pod === "READY", "READY after reconnect");
});

test("disconnect on request does not try to reconnect", async () => {
  const { client } = await setup();
  await client.disconnect();
  await sleep(20);
  assert.equal(client.state.link, "disconnected");
});

test("stopping a reconnect leaves the link down even if an attempt then succeeds", async () => {
  const { sim, client } = await setup();
  sim.connectDelayMs = 40000;               // 20 ms of real time at this speed
  sim.setOutOfRange(true);
  await until(() => client.state.link === "reconnecting", "reconnecting");
  sim.setOutOfRange(false);                 // an attempt already in flight will now succeed
  await sleep(10);
  await client.disconnect();                // the user presses Stop
  await sleep(60);
  assert.equal(client.state.link, "disconnected");
  assert.equal(sim.connected, false);
});

test("stopping while a connection is being made leaves the page disconnected", async () => {
  const sim = new SimPod({ speed: 2000 });
  sim.connectDelayMs = 40000;               // 20 ms of real time at this speed
  const client = new PodClient({ pollMs: 10 });
  const attempt = client.connect(sim);
  await sleep(5);
  await client.disconnect();                // the user presses Stop
  await attempt;
  await sleep(60);                          // the attempt that was in flight has succeeded by now
  assert.equal(client.state.link, "disconnected");
  assert.equal(sim.connected, false);
});

test("a Bluetooth attempt ended by Stop is not reported as a failure", async () => {
  const pod = new FakePod().install();
  pod.opens = false;
  const client = new PodClient();
  const notes = [];
  client.on("log", (entry) => notes.push(entry.text));
  const attempt = client.connect(new BleTransport());
  await sleep(5);
  await client.disconnect();
  let late;
  const deadline = new Promise((resolve, reject) => {
    late = setTimeout(() => reject(new Error("still connecting a second after Stop")), 1000);
  });
  await Promise.race([attempt, deadline]).finally(() => clearTimeout(late));   // resolves: the user asked for this
  assert.equal(client.state.link, "disconnected");
  assert.deepEqual(notes, []);
});

// A pod that does not answer -----------------------------------------------------------------
// The link comes up, the pod receives commands, and nothing comes back.
// Cleanup is registered up front so a failed assertion cannot leave timers running.
async function connectSilent(t, { pollMs = 10, ...simOptions } = {}) {
  const sim = new SimPod({ speed: 2000, ...simOptions });
  sim.mute = true;
  const client = new PodClient({ busyAfterMs: 10, replyTimeoutMs: 60, pollMs, retryMs: 5 });
  t.after(() => client.disconnect());
  const seen = new Set();
  const notes = [];
  client.on("change", () => seen.add(client.state.pod));
  client.on("log", (entry) => notes.push(entry.text));
  await assert.rejects(client.connect(sim), /did not answer STATUS/);
  return { sim, client, seen, notes };
}

test("a pod that connects but never answers is not shown as recording", async (t) => {
  const { client, seen } = await connectSilent(t);
  assert.equal(client.state.link, "connected");
  assert.equal(client.state.pod, "UNKNOWN");
  assert.ok(!seen.has("RECORDING"));    // nothing says it is recording: its state was never known
});

test("a pod that never answers leaves the reason in the state", async (t) => {
  const { client } = await connectSilent(t);
  assert.equal(client.state.error, "The pod did not answer STATUS.");
});

test("an unanswered command is noted in the log", async (t) => {
  const { client, notes } = await connectSilent(t);
  assert.ok(notes.includes("The pod did not answer STATUS."));
});

test("checking again on request recovers a pod that was silent", async (t) => {
  const { sim, client } = await connectSilent(t, { pollMs: 60000 });   // no polling: only the request can do it
  sim.mute = false;
  await client.check();
  assert.equal(client.state.pod, "IDLE");
  assert.equal(client.state.firmware, "1.1");
  assert.equal(client.state.error, null);
});

test("a silent pod that starts answering is picked up without pressing anything", async (t) => {
  const { sim, client } = await connectSilent(t);
  sim.mute = false;
  await until(() => client.state.pod === "IDLE" && client.state.firmware === "1.1", "the pod's state and firmware");
  assert.equal(client.state.error, null);
});

test("a 1.0 pod that was silent on connect is still polled for its capture", async (t) => {
  const { sim, client } = await connectSilent(t, { firmware: "1.0", speed: 100 });   // 5 s window -> 50 ms
  client.options.replyTimeoutMs = 400;
  sim.mute = false;
  await until(() => client.state.pod === "IDLE", "IDLE once the pod answers");
  await armAndThrow(sim, client);       // 1.0 never pushes READY, so only polling can find it
  assert.ok(client.state.summary.samples > 500);
});

test("an armed pod that stays silent past the reply timeout is shown as not answering", async (t) => {
  const sim = new SimPod({ speed: 2000 });
  const client = new PodClient({ busyAfterMs: 10, replyTimeoutMs: 60, pollMs: 10 });
  t.after(() => client.disconnect());
  await client.connect(sim);
  await client.arm();
  sim.mute = true;
  await until(() => client.state.pod === "UNKNOWN", "the pod to be marked as not answering");
  assert.equal(client.state.error, "The pod did not answer STATUS.");
});

// What the Bluetooth log records about a failed link ---------------------------------------
test("a failed connection attempt is written to the log", async (t) => {
  const sim = new SimPod({ speed: 2000 });
  sim.outOfRange = true;
  const client = new PodClient();
  const notes = [];
  client.on("log", (entry) => notes.push(entry.text));
  await assert.rejects(client.connect(sim), /out of range/);
  assert.ok(notes.includes("The simulated pod is out of range."));
});

test("a reconnect that keeps failing is written to the log once, not on every attempt", async (t) => {
  const { sim, client } = await setup();
  t.after(() => client.disconnect());
  const notes = [];
  client.on("log", (entry) => notes.push(entry.text));
  sim.setOutOfRange(true);
  await until(() => client.state.link === "reconnecting", "reconnecting");
  await sleep(60);                       // a dozen attempts at this retry pace
  assert.equal(notes.filter((text) => text === "The simulated pod is out of range.").length, 1);
});

// Commands typed by hand ---------------------------------------------------------------------
test("a typed command is written to the pod and both directions are logged", async () => {
  const { sim, client } = await setup();
  const log = [];
  client.on("log", (entry) => log.push(`${entry.dir} ${entry.text}`));
  await client.send("hello");
  await until(() => log.some((line) => line.startsWith("rx State IDLE")), "the pod's reply");
  assert.equal(sim.received.at(-1), "HELLO");
  assert.equal(log[0], "tx hello");
});

test("a typed command that changes the pod is reflected in the state", async () => {
  const { client } = await setup();
  await client.send("ARM");
  await until(() => client.state.pod === "ARMED", "ARMED");
});

test("a typed DUMP is refused, because the pod would count the throw as downloaded", async () => {
  const { sim, client } = await setup();
  await armAndThrow(sim, client);
  await assert.rejects(client.send("dump"), /Download and save/);
  assert.ok(!sim.received.includes("DUMP"));
});

test("a typed command is refused when nothing is connected", async () => {
  const client = new PodClient();
  await assert.rejects(client.send("STATUS"), /not connected/i);
});

// Pushed notices and tools ---------------------------------------------------------------
test("an armed-timeout notice returns the pod to IDLE and is kept for display", async () => {
  const { sim, client } = await setup();
  await client.arm();
  sim.expireArm();
  await until(() => client.state.pod === "IDLE", "IDLE after timeout");
  assert.match(client.state.notice, /timed out/i);
});

test("a sensor error notice is shown with its detail", async () => {
  const { sim, client } = await setup();
  await client.arm();
  sim.raiseSensorError();
  await until(() => client.state.pod === "SENSOR_ERROR", "SENSOR_ERROR");
  assert.match(client.state.notice, /Errno 5/);
});

test("bench returns the pod's reads per second", async () => {
  const { client } = await setup();
  const reads = await client.bench();
  assert.ok(reads > 100);
  assert.equal(client.state.bench, reads);
});

test("bench on a 1.0 pod says the firmware does not support it", async () => {
  const { client } = await setup({ firmware: "1.0" });
  await assert.rejects(client.bench(), /not supported/i);
});

test("every command and reply line is logged", async () => {
  const sim = new SimPod({ speed: 2000 });
  const client = new PodClient();
  const log = [];
  client.on("log", (entry) => log.push(`${entry.dir} ${entry.text}`));
  await client.connect(sim);
  assert.deepEqual(log.filter((line) => /^(tx|rx) /.test(line)), [
    "tx STATUS", "rx IDLE", "tx INFO", "rx DGT-1 fw=1.1 target_hz=100 window_s=10 pre=30 cols=12",
  ]);
});

test("a pod that never answers makes the request time out", async () => {
  const sim = new SimPod({ speed: 2000 });
  sim.mute = true;
  const client = new PodClient({ replyTimeoutMs: 30, busyAfterMs: 10 });
  await assert.rejects(client.connect(sim), /did not answer/i);
});

test("classify agrees with what the simulated pod sends for every reply type", async () => {
  const sim = new SimPod({ speed: 2000 });
  const lines = [];
  const splitter = new LineSplitter();
  sim.onData = (text) => lines.push(...splitter.push(text));
  await sim.connect();
  for (const command of ["STATUS", "HELLO", "INFO", "BENCH", "ARM", "CANCEL", "DUMP"]) {
    await sim.write(`${command}\n`);
    await sleep(5);
  }
  assert.deepEqual(lines.map((line) => classify(line).type),
    ["state", "refused", "info", "bench", "state", "state", "refused"]);
});

// Firmware 2.2: live rows -----------------------------------------------------------------------
// A simulated Wi-Fi pod. It runs at 20x so a five-second recording lasts a quarter of a second.
async function setupLive(clientOptions = {}) {
  const sim = new SimPod({ firmware: "2.2", speed: 20 });
  const client = new PodClient({ busyAfterMs: 15, replyTimeoutMs: 400, pollMs: 10, dumpIdleMs: 300, retryMs: 5, ...clientOptions });
  await client.connect(sim);
  return { sim, client };
}

test("a simulated 2.2 pod says it can send live rows, and holds a nine-column, five-second capture", async () => {
  const { sim, client } = await setupLive();
  assert.equal(client.state.firmware, "2.2.0");
  assert.equal(client.state.info.live, true);
  await armAndThrow(sim, client);
  const { rows, columns } = await client.download();
  assert.equal(columns, 9);
  assert.ok(rows[rows.length - 1].t >= 4990 && rows[rows.length - 1].t <= 5000);
});

test("pods before 2.2 do not say they can send live rows", async () => {
  const { client } = await setup();
  assert.equal(client.state.info.live, false);
});

test("arming for live rows sends ARM LIVE", async () => {
  const { sim, client } = await setupLive();
  assert.equal(await client.arm({ live: true }), "armed");
  assert.equal(sim.received[sim.received.length - 1], "ARM LIVE");
  assert.equal(client.state.pod, "ARMED");
});

test("arming without live rows sends plain ARM", async () => {
  const { sim, client } = await setupLive();
  await client.arm();
  assert.equal(sim.received[sim.received.length - 1], "ARM");
});

test("arming for live rows over an unsaved throw still asks first", async () => {
  const { sim, client } = await setupLive();
  await armAndThrow(sim, client);
  assert.equal(await client.arm({ live: true }), "unsaved");
  assert.equal(await client.arm({ live: true }), "armed");
  assert.deepEqual(sim.received.slice(-2), ["ARM LIVE", "ARM LIVE"]);
});

test("a simulated 2.2 pod gives the rows so far while a live throw is recorded", async () => {
  const { sim, client } = await setupLive({ pollMs: 100000 });
  await client.arm({ live: true });
  assert.deepEqual(await sim.peek(0), { state: "ARMED", capture: 1, first: 0, total: 0, rows: [] });
  sim.throwDisc("throw");
  await sleep(60);                                   // 1.2 s into the recording, at 20x
  const early = await sim.peek(0);
  assert.equal(early.state, "RECORDING");
  assert.ok(early.total > 100 && early.total < 300, `${early.total} rows so far`);
  assert.equal(early.rows.length, 64);               // at most 64 at a time, like the pod
  assert.equal(early.rows[30].t, 0);                 // 0.3 s is kept from before the trigger
  const next = await sim.peek(64);
  assert.equal(next.first, 64);
  assert.equal(next.rows[0].t, early.rows[63].t + 10);
  await until(() => sim.state === "READY", "the end of the recording");
  const done = await sim.peek(500);
  assert.deepEqual([done.state, done.total, done.rows.length], ["READY", 531, 31]);
});

test("the simulated pod's live rows are the rows it then lets the page download", async () => {
  const { sim, client } = await setupLive();
  await client.arm({ live: true });
  sim.throwDisc("throw");
  await until(() => client.state.pod === "READY", "READY after the throw");
  const live = [];
  for (let from = 0; from < 531; from += 64) live.push(...(await sim.peek(from)).rows);
  const { rows } = await client.download();
  assert.deepEqual(live, rows);
});

test("each arm of the simulated pod is a new capture number", async () => {
  const { sim, client } = await setupLive();
  await client.arm({ live: true });
  const first = (await sim.peek(0)).capture;
  await client.cancel();
  await client.arm({ live: true });
  assert.equal((await sim.peek(0)).capture, first + 1);
});

test("a pod recording a live throw answers STATUS, and is shown as recording", async () => {
  const { sim, client } = await setupLive({ busyAfterMs: 100000 });   // so only the pod's own answer can say it
  await client.arm({ live: true });
  sim.throwDisc("throw");
  await until(() => client.state.pod === "RECORDING", "RECORDING from the pod's answer");
  await until(() => client.state.pod === "READY", "READY after the throw");
  assert.equal(client.state.error, null);
});

test("a pod armed without live rows still answers nothing while it records", async () => {
  const { sim, client } = await setupLive({ pollMs: 100000 });
  await client.arm();
  sim.throwDisc("throw");
  let answered = false;
  const waiting = sim.peek(0).then((peek) => {
    answered = true;
    return peek;
  });
  await sleep(60);
  assert.equal(answered, false);
  assert.equal((await waiting).state, "READY");      // it is answered when the recording ends
});

test("what the live rows show about the pod is taken up without waiting for the next STATUS", async () => {
  const { sim, client } = await setupLive({ pollMs: 100000, busyAfterMs: 100000 });
  await client.arm({ live: true });
  sim.throwDisc("throw");
  const sent = sim.received.length;
  client.observe("RECORDING");
  assert.equal(client.state.pod, "RECORDING");
  assert.equal(sim.received.length, sent);           // nothing had to be asked
  await until(() => sim.state === "READY", "the end of the recording");
  client.observe("READY");
  await until(() => client.state.pod === "READY", "READY with its summary");
  assert.equal(client.state.summary.samples, 531);
  assert.equal(sim.received[sim.received.length - 1], "STATUS");
});

test("seeing in the live rows what is already known asks the pod nothing", async () => {
  const { sim, client } = await setupLive({ pollMs: 100000 });
  await client.arm({ live: true });
  const sent = sim.received.length;
  client.observe("ARMED");
  client.observe("UNKNOWN");
  await sleep(10);
  assert.equal(sim.received.length, sent);
  assert.equal(client.state.pod, "ARMED");
});

test("a simulated 2.2 pod keeps an armed timeout for the next STATUS instead of pushing it", async () => {
  const { sim, client } = await setupLive({ pollMs: 100000 });
  await client.arm();
  sim.expireArm();
  await sleep(10);
  assert.equal(client.state.pod, "ARMED");           // nothing was pushed
  await client.refresh();
  assert.equal(client.state.pod, "IDLE");
  assert.match(client.state.notice, /timed out/);
});

test("what the live rows show is not lost when a STATUS is already on its way", async () => {
  // The page asks STATUS every two seconds. One sent just before the recording
  // ends is answered RECORDING; the live rows then show READY while that
  // answer is still on its way. The pod must be asked again, not left for the
  // next poll two seconds later.
  const sent = [];
  const transport = {
    kind: "fake", name: "Scripted pod",
    connect: async () => {}, disconnect: async () => {},
    write: async (text) => {
      sent.push(text.trim());
    },
  };
  const client = new PodClient({ busyAfterMs: 100000, replyTimeoutMs: 2000, pollMs: 100000 });
  const connecting = client.connect(transport);
  await until(() => sent.length === 1, "the first STATUS");
  transport.onData("RECORDING\r\n");
  await until(() => sent.length === 2, "INFO");
  transport.onData("DGT-1 fw=2.2.0 target_hz=100 window_s=5 pre=30 cols=9 live=1\r\n");
  await connecting;
  assert.equal(client.state.pod, "RECORDING");

  const poll = client.refresh();
  await until(() => sent.length === 3, "the poll's STATUS");
  client.observe("READY");                      // the live rows: the recording has ended
  transport.onData("RECORDING\r\n");            // the poll's answer, from just before it ended
  await poll;
  await until(() => sent.length === 4, "a STATUS asked because of the live rows", 500);
  assert.equal(sent[3], "STATUS");
  transport.onData("READY samples=531 peak_g=24.04 peak_abs_rpm=NEAR_LIMIT max_gap_ms=11.1\r\n");
  await until(() => client.state.pod === "READY", "READY");
  assert.equal(client.state.summary.samples, 531);
  await client.disconnect();
});

test("the live rows showing the same news twice ask the pod once", async () => {
  const { sim, client } = await setupLive({ pollMs: 100000, busyAfterMs: 100000 });
  await client.arm({ live: true });
  sim.throwDisc("throw");
  await until(() => sim.state === "READY", "the end of the recording");
  const before = sim.received.length;
  client.observe("READY");
  client.observe("READY");
  await until(() => client.state.pod === "READY", "READY");
  assert.equal(sim.received.length, before + 1);
});

// Firmware 2.3: battery and signal strength ---------------------------------------------------------
async function setupVitals() {
  const sim = new SimPod({ firmware: "2.3", speed: 20 });
  sim.jitter = () => 0;
  const client = new PodClient({ busyAfterMs: 15, replyTimeoutMs: 400, pollMs: 10, dumpIdleMs: 300, retryMs: 5 });
  await client.connect(sim);
  return { sim, client };
}

test("a simulated 2.3 pod says it can report vitals, and still does live rows", async () => {
  const { client } = await setupVitals();
  assert.equal(client.state.firmware, "2.3.0");
  assert.equal(client.state.info.vitals, true);
  assert.equal(client.state.info.live, true);
  assert.equal((await setupLive()).client.state.info.vitals, false);
});

test("the simulated pod's vitals give its battery", async () => {
  const { sim } = await setupVitals();
  sim.batteryPct = 64;
  const vitals = await sim.vitals();
  assert.equal(vitals.batPct, 64);
  assert.ok(vitals.batV > 3.5 && vitals.batV < 4.2);
});

test("the simulated pod hears the phone less well the further away the disc is", async () => {
  const { sim } = await setupVitals();
  sim.distanceM = 1;
  const near = (await sim.vitals()).rssi;
  sim.distanceM = 10;
  const far = (await sim.vitals()).rssi;
  assert.equal(near - far, 20);          // ten times the distance: 20 dB less
  assert.ok(near < -30 && far > -90);
});

test("a simulated disc too far away does not answer at all", async () => {
  const { sim } = await setupVitals();
  sim.distanceM = 60;
  await assert.rejects(sim.vitals(), /no answer/);
  sim.distanceM = 20;
  assert.equal(typeof (await sim.vitals()).rssi, "number");
});

test("a simulated pod taken out of range does not answer vitals either", async () => {
  const { sim, client } = await setupVitals();
  sim.setOutOfRange(true);
  await assert.rejects(sim.vitals(), /no answer/);
  sim.setOutOfRange(false);
  assert.equal(typeof (await sim.vitals()).rssi, "number");
  await client.disconnect();           // the client is reconnecting by now: end that, or this file never finishes
});

test("a simulated pod on older firmware has no vitals", async () => {
  const { sim } = await setupLive();
  await assert.rejects(sim.vitals(), /cannot report/);
});
