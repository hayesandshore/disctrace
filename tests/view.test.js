import { test } from "node:test";
import assert from "node:assert/strict";

import { podView, flightStats, measuredNote, tuningNote, historyLine, triggerNote } from "../js/view.js";

const base = {
  link: "connected", pod: "IDLE", summary: null, saved: false, firmware: "1.1", info: null,
  bench: null, download: null, notice: null, error: null,
};
const summary = {
  samples: 1031, peakG: 62.4, peakAbsRpm: null, nearLimit: true, maxGapMs: 10, rateHz: 100, partial: false, raw: "READY x",
};
const view = (state = {}, extra = {}) =>
  podView({ state: { ...base, ...state }, sim: false, bluetooth: true, confirmDiscard: false, failure: null, ...extra });
const ids = (v) => [v.primary?.id, ...v.secondary.map((action) => action.id)].filter(Boolean);

test("disconnected offers both ways to connect", () => {
  assert.deepEqual(ids(view({ link: "disconnected", pod: "UNKNOWN" })), ["connect-ble", "connect-sim"]);
});

test("without Web Bluetooth only the simulated pod is offered, with the reason", () => {
  const v = view({ link: "disconnected", pod: "UNKNOWN" }, { bluetooth: false });
  assert.deepEqual(ids(v), ["connect-sim"]);
  assert.match(v.detail, /Chrome or Edge/);
});

test("connecting points at the browser's list only until a pod is picked", () => {
  const choosing = view({ link: "connecting", pod: "UNKNOWN" }, { choosing: true });
  const picked = view({ link: "connecting", pod: "UNKNOWN" }, { choosing: false });
  assert.match(choosing.detail, /Bluetooth list/);
  assert.doesNotMatch(picked.detail, /list/);
  assert.match(picked.detail, /Opening the link/);
});

test("connecting offers Stop", () => {
  assert.deepEqual(ids(view({ link: "connecting", pod: "UNKNOWN" })), ["disconnect"]);
});

test("idle offers Arm and nothing else", () => {
  const v = view();
  assert.equal(v.primary.label, "Arm");
  assert.deepEqual(ids(v), ["arm"]);
});

test("armed says ready to throw and offers Cancel", () => {
  const v = view({ pod: "ARMED" });
  assert.match(v.title, /ready to throw/i);
  assert.deepEqual(ids(v), ["cancel"]);
});

test("armed on the simulated pod also offers a simulated throw and hand spin", () => {
  assert.deepEqual(ids(view({ pod: "ARMED" }, { sim: true })), ["sim-throw", "sim-handspin", "cancel"]);
});

test("recording offers no actions", () => {
  assert.deepEqual(ids(view({ pod: "RECORDING" })), []);
});

test("recording says how long this firmware records for", () => {
  const info = { fw: "1.1.2", targetHz: 100, windowS: 10, pre: 30, cols: 12 };
  assert.match(view({ pod: "RECORDING", firmware: "1.0" }).detail, /about five seconds/);
  assert.match(view({ pod: "RECORDING", firmware: "1.1.2", info }).detail, /about ten seconds/);
  assert.doesNotMatch(view({ pod: "RECORDING", firmware: null }).detail, /seconds/);   // not known yet
});

test("an unsaved capture leads with Download and save, never Arm", () => {
  const v = view({ pod: "READY", summary });
  assert.equal(v.primary.id, "download");
  assert.ok(!ids(v).includes("arm"));
  assert.ok(ids(v).includes("discard"));
});

test("a capture past the gyro limit says so instead of showing a number", () => {
  const v = view({ pod: "READY", summary });
  assert.ok(v.facts.some((fact) => /exceeded reliable range/i.test(fact.value)));
  assert.ok(v.facts.some((fact) => fact.label === "Peak acceleration during capture"));
});

test("a partial capture is flagged", () => {
  const v = view({ pod: "READY", summary: { ...summary, partial: true } });
  assert.match(v.detail, /cut short/i);
});

test("a saved capture leads with Arm next throw", () => {
  const v = view({ pod: "READY", summary, saved: true });
  assert.deepEqual(ids(v), ["arm"]);
  assert.equal(v.primary.label, "Arm next throw");
});

test("a saved capture drops the summary facts, which the throw page now shows", () => {
  assert.deepEqual(view({ pod: "READY", summary, saved: true }).facts, []);
  assert.ok(view({ pod: "READY", summary }).facts.length > 0);
});

test("asking to discard shows the confirmation instead of the normal actions", () => {
  const v = view({ pod: "READY", summary }, { confirmDiscard: true });
  assert.deepEqual(ids(v), ["discard-confirm", "discard-keep"]);
  assert.match(v.detail, /erases/i);
});

test("a download in progress shows progress and no actions", () => {
  const v = view({ pod: "READY", summary, download: { received: 512, expected: 1031 } });
  assert.deepEqual(v.progress, { received: 512, expected: 1031 });
  assert.deepEqual(ids(v), []);
});

test("a failed download explains why and offers Retry download", () => {
  const v = view({ pod: "READY", summary }, { failure: "expected 1031 rows, got 1030" });
  assert.equal(v.primary.id, "download");
  assert.equal(v.primary.label, "Retry download");
  assert.match(v.detail, /expected 1031 rows/);
});

test("sensor error shows the pod's message and offers to arm again", () => {
  const v = view({ pod: "SENSOR_ERROR", notice: "Sensor error: [Errno 5] Input/output error" });
  assert.match(v.detail, /Errno 5/);
  assert.deepEqual(ids(v), ["arm"]);
});

test("reconnecting keeps the last pod state visible and offers Stop", () => {
  const v = view({ link: "reconnecting", pod: "ARMED" });
  assert.match(v.title, /out of range/i);
  assert.match(v.detail, /armed/i);
  assert.deepEqual(ids(v), ["disconnect"]);
});

test("reconnecting on the simulated pod offers to come back in range", () => {
  assert.deepEqual(ids(view({ link: "reconnecting", pod: "ARMED" }, { sim: true })), ["sim-in-range", "disconnect"]);
});

test("an unknown pod state while connected shows a checking message", () => {
  assert.match(view({ pod: "UNKNOWN" }).title, /checking/i);
});

test("a connected pod that does not answer says so and offers Try again and Disconnect", () => {
  const v = view({ pod: "UNKNOWN", error: "The pod did not answer STATUS." });
  assert.match(v.title, /not answering/i);
  assert.match(v.detail, /did not answer STATUS/);
  assert.deepEqual(ids(v), ["check", "disconnect"]);
});

// A page served by the pod itself, over its Wi-Fi network ------------------------------------
const onWifi = { bluetooth: false, wifi: true };

test("on the pod's own page, disconnected offers the Wi-Fi link and never blames the browser", () => {
  const v = view({ link: "disconnected", pod: "UNKNOWN" }, onWifi);
  assert.deepEqual(ids(v), ["connect-wifi", "connect-sim"]);
  assert.equal(v.primary.label, "Connect to DGT-1");
  assert.match(v.detail, /Wi-Fi/);
  assert.doesNotMatch(v.detail, /Bluetooth|Chrome/);
});

test("on the pod's own page, connecting never points at a Bluetooth list", () => {
  const v = view({ link: "connecting", pod: "UNKNOWN" }, onWifi);
  assert.doesNotMatch(v.detail, /Bluetooth/);
  assert.deepEqual(ids(v), ["disconnect"]);
});

test("on the pod's own page, a lost link says to check the Wi-Fi network", () => {
  const wifi = view({ link: "reconnecting", pod: "ARMED" }, onWifi);
  assert.match(wifi.detail, /armed and waiting for a throw/);
  assert.match(wifi.detail, /pod's Wi-Fi network/);
  assert.doesNotMatch(view({ link: "reconnecting", pod: "ARMED" }).detail, /Wi-Fi/);   // Bluetooth has no network to check
});

// A pod on a USB cable, as a backup for Wi-Fi ------------------------------------------------
test("where the browser can use USB serial, it is offered beside Bluetooth", () => {
  const v = view({ link: "disconnected", pod: "UNKNOWN" }, { usb: true });
  assert.deepEqual(ids(v), ["connect-ble", "connect-usb", "connect-sim"]);
  assert.equal(v.secondary[0].label, "Connect over USB");
  assert.match(v.detail, /USB/);
});

test("with USB serial but no Bluetooth, USB is the way to connect", () => {
  const v = view({ link: "disconnected", pod: "UNKNOWN" }, { bluetooth: false, usb: true });
  assert.deepEqual(ids(v), ["connect-usb", "connect-sim"]);
  assert.match(v.detail, /USB cable/);
});

test("the pod's own page never offers USB, which a browser only allows on https", () => {
  assert.deepEqual(ids(view({ link: "disconnected", pod: "UNKNOWN" }, { ...onWifi, usb: false })), ["connect-wifi", "connect-sim"]);
});

test("connecting over USB points at the browser's list of ports until one is picked", () => {
  const choosing = view({ link: "connecting", pod: "UNKNOWN" }, { choosing: "usb" });
  assert.match(choosing.detail, /list of USB ports/);
  assert.doesNotMatch(choosing.detail, /Bluetooth/);
});

test("a lost USB link says to check the cable, not that the pod is out of range", () => {
  const v = view({ link: "reconnecting", pod: "READY" }, { via: "usb" });
  assert.match(v.title, /USB/);
  assert.match(v.detail, /holding a capture/);
  assert.match(v.detail, /cable/);
  assert.doesNotMatch(`${v.title} ${v.detail}`, /range/);
  assert.deepEqual(ids(v), ["disconnect"]);
});

// The throw page's flight numbers ------------------------------------------------------------

const flight = {
  found: true, complete: true, releaseS: 0.12, landS: 2.97, flightS: 2.85, spinSign: 1,
  spinReleaseRpm: 681.2, spinLandRpm: 624.4, radius: null, liftG: -0.41, inverted: false, type: "backhand",
  dragIntegral: 1.34, distanceM: 38.46, releaseSpeedMps: 16.8, speedMps: [],
  wobble: { releaseDps: 419, releaseDeg: 2.9, landDps: 17, settleS: 0.6 },
  landing: { peakG: 22.46, restS: 1.1, face: "up" },
};
const row = (stats, name) => stats.find((stat) => stat.name === name);

test("a complete throw shows its type, distance in feet, speed, spin and time in air", () => {
  const stats = flightStats(flight);
  assert.deepEqual(stats.map((stat) => stat.name),
    ["Throw type", "Estimated distance", "Speed at release", "Spin at release", "Time in air", "Wobble at release", "Landing"]);
  assert.equal(row(stats, "Throw type").value, "Backhand");
  assert.equal(row(stats, "Estimated distance").value, "126 ft");
  assert.match(row(stats, "Estimated distance").small, /38 m/);
  assert.equal(row(stats, "Time in air").value, "2.85 s");
  assert.equal(row(stats, "Speed at release").value, "38 mph");
  assert.match(row(stats, "Speed at release").small, /60 km\/h/);
  assert.equal(row(stats, "Spin at release").value, "681 RPM");
  assert.match(row(stats, "Spin at release").small, /624 RPM at landing/);
});

test("each throw type says what it was told apart by", () => {
  assert.match(row(flightStats(flight), "Throw type").small, /spin/);
  const forehand = row(flightStats({ ...flight, type: "forehand", spinSign: -1 }), "Throw type");
  assert.equal(forehand.value, "Forehand");
  const overhand = row(flightStats({ ...flight, type: "overhand", inverted: true }), "Throw type");
  assert.equal(overhand.value, "Overhead");
  assert.match(overhand.small, /upside down/);
});

test("a recording that ended before the landing gives lower bounds, and says why", () => {
  const stats = flightStats({ ...flight, complete: false, spinLandRpm: null });
  assert.equal(row(stats, "Estimated distance").value, "At least 126 ft");
  assert.match(row(stats, "Estimated distance").small, /recording ended/);
  assert.equal(row(stats, "Time in air").value, "Over 2.85 s");
  assert.doesNotMatch(row(stats, "Spin at release").small, /landing/);
});

test("a flight too short for a distance or a speed says so instead of showing a number", () => {
  const stats = flightStats({ ...flight, dragIntegral: null, distanceM: null, releaseSpeedMps: null });
  assert.equal(row(stats, "Estimated distance").value, "Too short to estimate");
  assert.equal(row(stats, "Speed at release").value, "Too short to estimate");
});

test("spin says it was read past the gyro's limit when it was", () => {
  assert.match(row(flightStats(flight), "Spin at release").small, /no gyro limit/);
  const slow = flightStats({ ...flight, spinReleaseRpm: 250, spinLandRpm: 240 });
  assert.doesNotMatch(row(slow, "Spin at release").small, /gyro/);
});

test("a recording with no throw in it shows one line saying so", () => {
  const stats = flightStats({ found: false });
  assert.equal(stats.length, 1);
  assert.equal(stats[0].name, "Throw");
  assert.equal(stats[0].value, "None found");
  assert.match(stats[0].small, /recording/);
});

// Measured distance -----------------------------------------------------------------------

test("a measured throw says how far off the estimate was, in feet", () => {
  assert.equal(measuredNote({ estimateM: 14.6, measuredFt: 60 }), "The estimate is 12 ft short.");
  assert.equal(measuredNote({ estimateM: 31.4, measuredFt: 97 }), "The estimate is 6 ft over.");
  assert.equal(measuredNote({ estimateM: 38.7, measuredFt: 127 }), "The estimate matches.");
});

test("a throw with no measured distance asks for one", () => {
  assert.match(measuredNote({ estimateM: 38.7, measuredFt: null }), /tape or GPS/);
});

test("a measured throw with no estimate to compare says nothing about the gap", () => {
  assert.equal(measuredNote({ estimateM: null, measuredFt: 80 }), "");
});

test("the tuning note says whether the page is tuned, and how many throws that takes", () => {
  assert.equal(tuningNote({ measured: 5, tuned: true }), "Distance and speed are tuned to 5 measured throws.");
  assert.match(tuningNote({ measured: 1, tuned: false }), /built-in constant/);
  assert.match(tuningNote({ measured: 1, tuned: false }), /3 throws/);
  assert.match(tuningNote({ measured: 1, tuned: false }), /1 so far/);
  assert.match(tuningNote({ measured: 0, tuned: false }), /none so far/);
});

// Wobble and landing ---------------------------------------------------------------------

test("wobble shows as a tilt in whole degrees, with when it settled", () => {
  const stat = row(flightStats(flight), "Wobble at release");
  assert.equal(stat.value, "3°");
  assert.equal(stat.small, "settled after 0.6 s");
});

test("wobble wording covers a clean release, a whole-flight wobble and a recording cut short", () => {
  const wobble = (change, extra = {}) => row(flightStats({ ...flight, ...extra, wobble: { ...flight.wobble, ...change } }), "Wobble at release");
  assert.equal(wobble({ releaseDeg: 0.4, settleS: 0.1 }).value, "Under 1°");
  assert.equal(wobble({ releaseDeg: 0.4, settleS: 0.1 }).small, "clean off the hand");
  assert.equal(wobble({ releaseDeg: 5.3, settleS: null }).small, "wobbled for the whole flight");
  assert.match(wobble({ settleS: null }, { complete: false, landing: null }).small, /recording ended/);
  assert.equal(wobble({ releaseDeg: null }).value, "Not read");
});

test("landing shows the hardest knock, and how and when the disc came to rest", () => {
  const stat = row(flightStats(flight), "Landing");
  assert.equal(stat.value, "22.5 g");
  assert.equal(stat.small, "came to rest right side up after 1.1 s");
  const land = (landing) => row(flightStats({ ...flight, landing: { ...flight.landing, ...landing } }), "Landing").small;
  assert.equal(land({ face: "down", restS: 1.79 }), "came to rest upside down after 1.8 s");
  assert.equal(land({ face: "edge", restS: 0.5 }), "came to rest on its edge after 0.5 s");
  assert.equal(land({ face: null, restS: null }), "still moving when the recording ended");
});

test("a recording that ended before the landing has no landing line", () => {
  const stats = flightStats({ ...flight, complete: false, spinLandRpm: null, landing: null });
  assert.equal(row(stats, "Landing"), undefined);
});

// Saved-throws list and the late-trigger warning ----------------------------------------

test("the saved-throws list sums a throw up in one line", () => {
  assert.equal(historyLine(flight), "Backhand, 126 ft, 38 mph");
  assert.equal(historyLine({ ...flight, type: "overhand" }), "Overhead, 126 ft, 38 mph");
  assert.equal(historyLine({ ...flight, complete: false }), "Backhand, at least 126 ft, 38 mph");
  assert.equal(historyLine({ ...flight, distanceM: null, releaseSpeedMps: null }), "Backhand");
  assert.equal(historyLine({ found: false }), "No throw found");
});

test("a throw that came long after the trigger gets a warning, a prompt one does not", () => {
  assert.equal(triggerNote({ ...flight, releaseS: 2.5 }),
    "The recording started 2.5 s before the throw, so something set the pod off early.");
  assert.equal(triggerNote(flight), null);
  assert.equal(triggerNote({ found: false }), null);
});
