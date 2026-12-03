import { test } from "node:test";
import assert from "node:assert/strict";

import {
  podView, flightStats, measuredNote, tuningNote, historyLine, triggerNote, liveStats, liveSummary, liveCharts,
  batteryView, findView, findSummary,
} from "../js/view.js";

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

// Live numbers (firmware 2.2) ----------------------------------------------------------------
// flight.js's reading of the rows so far, part-way through a backhand.
const flying = {
  found: true, complete: false, type: "backhand", spinReleaseRpm: 681.2, releaseSpeedMps: 16.8, flightS: 1.43,
  distanceM: 22.3,
};
const values = (stats) => Object.fromEntries(stats.rows.map((row) => [row.name, row.value]));

test("an armed pod with live numbers on says where they will show", () => {
  const stats = liveStats({ pod: "ARMED", flight: null });
  assert.equal(stats.title, "Waiting for the throw");
  assert.deepEqual(stats.rows, []);
  assert.match(stats.note, /while the disc is in the air/);
});

test("a recording with no throw read from it yet claims nothing", () => {
  for (const flight of [null, { found: false }]) {
    const stats = liveStats({ pod: "RECORDING", flight });
    assert.equal(stats.title, "Recording");
    assert.deepEqual(stats.rows, []);
  }
});

test("half a second into the flight the card has the throw type and spin, and says the rest is coming", () => {
  const stats = liveStats({ pod: "RECORDING", flight: { ...flying, flightS: 0.52, releaseSpeedMps: null, distanceM: null } });
  assert.equal(stats.title, "In the air");
  assert.deepEqual(values(stats), {
    "Throw type": "Backhand", "Spin at release": "681 RPM", "Speed at release": "Working it out",
    "Time in air": "0.5 s so far", Distance: "Working it out",
  });
});

test("in the air the card gives speed, and time and distance so far", () => {
  assert.deepEqual(values(liveStats({ pod: "RECORDING", flight: flying })), {
    "Throw type": "Backhand", "Spin at release": "681 RPM", "Speed at release": "38 mph",
    "Time in air": "1.4 s so far", Distance: "73 ft so far",
  });
});

test("an upside-down throw is called overhead on the live card too", () => {
  assert.equal(values(liveStats({ pod: "RECORDING", flight: { ...flying, type: "overhand" } }))["Throw type"], "Overhead");
});

test("at the landing the card gives the final time and distance, while the pod is still recording", () => {
  const stats = liveStats({ pod: "RECORDING", flight: { ...flying, complete: true, flightS: 2.85, distanceM: 38.5 } });
  assert.equal(stats.title, "Landed");
  assert.equal(values(stats)["Time in air"], "2.85 s");
  assert.equal(values(stats).Distance, "126 ft");
});

test("a recording that ended before the landing gives lower bounds, not finals", () => {
  const stats = liveStats({ pod: "READY", flight: { ...flying, flightS: 4.81, distanceM: 45.7 } });
  assert.equal(stats.title, "Recording ended in flight");
  assert.equal(values(stats)["Time in air"], "Over 4.81 s");
  assert.equal(values(stats).Distance, "At least 150 ft");
});

test("a recording that ended with no throw in the live rows says so", () => {
  const stats = liveStats({ pod: "READY", flight: { found: false } });
  assert.equal(stats.title, "Recording ended");
  assert.match(stats.note, /No throw was found/);
});

test("the live card says its speed and distance are estimates", () => {
  assert.match(liveStats({ pod: "RECORDING", flight: flying }).note, /estimates/);
});

test("the console line for a live throw says how many answers came and how soon the numbers showed", () => {
  assert.equal(liveSummary({ answers: 26, misses: 1, typeAfterS: 0.61, speedAfterS: 0.93 }),
    "Live: 26 answers, 1 missed. Type and spin showed 0.6 s after release, speed 0.9 s after.");
});

test("the console line says when speed never showed, when no throw was found, and when the pod never answered", () => {
  assert.equal(liveSummary({ answers: 9, misses: 20, typeAfterS: 0.7, speedAfterS: null }),
    "Live: 9 answers, 20 missed. Type and spin showed 0.7 s after release; speed did not show.");
  assert.equal(liveSummary({ answers: 26, misses: 0, typeAfterS: null, speedAfterS: null }),
    "Live: 26 answers, 0 missed. No throw was found in the live rows.");
  assert.equal(liveSummary({ answers: 0, misses: 4, typeAfterS: null, speedAfterS: null }),
    "Live: the pod answered none of 4 requests.");
});

test("an armed pod with live numbers on says to stay in Wi-Fi reach", () => {
  assert.match(view({ pod: "ARMED" }, { live: true }).detail, /Live numbers are on/);
  assert.doesNotMatch(view({ pod: "ARMED" }).detail, /Live numbers/);
});

test("a live recording no longer says the pod answers nothing", () => {
  const live = view({ pod: "RECORDING", firmware: "2.2.0" }, { live: true });
  assert.doesNotMatch(live.detail, /answers nothing/);
  assert.match(live.detail, /saved by itself/);
  assert.match(view({ pod: "RECORDING", firmware: "2.2.0" }).detail, /answers nothing/);
});

// Live charts: speed and spin through the flight, drawn as the rows arrive -------------------------
// Rows every 0.1 s from 0.1 s before the release, with the flight's per-row speed and spin.
// The speed has a reading every 0.2 s, the last one 0.3 to 0.5 s short of the newest row; flight.js
// repeats it on the rows after, and speedToS says when it was taken.
function arriving({ flightS, landed = false, afterS = 0, speedFrom = 0.8, releaseSpeedMps = 16.8, spinReleaseRpm = 681 }) {
  const rows = [];
  const speedMps = [];
  const spinRpm = [];
  const releaseS = 0.12;
  const readTo = Math.floor((flightS - 0.3) * 5 + 1e-9) / 5;     // seconds since release of the last reading
  for (let step = -1; step <= Math.round((flightS + afterS) * 10); step++) {
    const sinceRelease = step / 10;
    rows.push({ t: Math.round((releaseS + sinceRelease) * 1000) });
    const flying = sinceRelease >= 0 && sinceRelease <= flightS + 1e-9;
    speedMps.push(flying && flightS >= speedFrom ? releaseSpeedMps - Math.min(sinceRelease, readTo) : null);
    spinRpm.push(flying ? spinReleaseRpm - 10 * sinceRelease : null);
  }
  return {
    rows,
    flight: {
      found: true, complete: landed, releaseS, landS: releaseS + flightS, flightS, speedMps, spinRpm,
      releaseSpeedMps: flightS >= speedFrom ? releaseSpeedMps : null, spinReleaseRpm,
      speedToS: flightS >= speedFrom ? releaseS + readTo : null,
    },
  };
}
const close = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: ${actual} is not ${expected}`);

test("there are no live charts until a throw has been read from the rows", () => {
  assert.equal(liveCharts({ rows: [], flight: null }), null);
  assert.equal(liveCharts({ rows: [{ t: 0 }], flight: { found: false } }), null);
});

test("the live charts run in seconds since the release, one point for each row of the flight so far", () => {
  const charts = liveCharts(arriving({ flightS: 0.6 }));
  assert.equal(charts.x.length, 7);                 // the row before the release is left out
  charts.x.forEach((value, i) => close(value, i / 10, `x[${i}]`));
  assert.equal(charts.spin.values.length, 7);
  assert.equal(charts.speed.values.length, 7);
});

test("the live spin chart is in RPM and the live speed chart in mph", () => {
  const charts = liveCharts(arriving({ flightS: 1.5 }));
  close(charts.spin.values[0], 681, "spin at release");
  close(charts.spin.values[10], 671, "spin a second in");
  close(charts.speed.values[0], 16.8 * 2.23694, "speed at release, mph");
  close(charts.speed.values[10], 15.8 * 2.23694, "speed a second in, mph");
});

test("in the air, the live speed line stops at its last reading instead of being carried on flat", () => {
  // 1.5 s into the flight the last reading is from 1.2 s. The spin line runs to the newest row.
  const charts = liveCharts(arriving({ flightS: 1.5 }));
  assert.equal(charts.x.length, 16);
  close(charts.speed.values[12], 15.6 * 2.23694, "speed at the last reading, mph");
  assert.deepEqual(charts.speed.values.slice(13), [null, null, null]);
  assert.ok(charts.spin.values.slice(13).every((value) => value !== null));
});

test("at the landing the live speed line runs to the landing, as on the saved throw", () => {
  const charts = liveCharts(arriving({ flightS: 2.0, landed: true, afterS: 1.0 }));
  assert.ok(charts.speed.values.every((value) => value !== null));
  close(charts.speed.values[20], charts.speed.values[17], "the last reading, carried to the landing");
});

test("the live card says where its charts start", () => {
  assert.match(liveStats({ pod: "RECORDING", flight: flying }).note, /charts start at the release/);
});

test("the live speed chart is empty, not zero, until the speed can be read", () => {
  const charts = liveCharts(arriving({ flightS: 0.6 }));
  assert.ok(charts.speed.values.every((value) => value === null));
  assert.ok(charts.spin.values.every((value) => value !== null));
});

test("after the landing the live charts stop at the landing", () => {
  const charts = liveCharts(arriving({ flightS: 2.0, landed: true, afterS: 1.5 }));
  assert.equal(charts.x.length, 21);
  close(charts.x[20], 2.0, "the last point");
});

test("the live charts' time axis is three seconds wide and widens a whole second at a time", () => {
  const seconds = (flightS) => liveCharts(arriving({ flightS })).seconds;
  assert.equal(seconds(0.6), 3);
  assert.equal(seconds(2.7), 3);
  assert.equal(seconds(2.8), 4);                    // before the line reaches the edge
  assert.equal(seconds(3.7), 4);
  assert.equal(seconds(3.8), 5);
});

test("the live charts' scales are set from the release figures, so the lines grow in a steady frame", () => {
  const early = liveCharts(arriving({ flightS: 1.0 }));
  const late = liveCharts(arriving({ flightS: 2.6 }));
  // Spin gets a tenth of headroom, for the moment of release. Speed is highest at its first reading.
  close(early.spin.top, 1.1 * 681, "spin scale");
  close(early.speed.top, 16.8 * 2.23694, "speed scale");
  assert.equal(late.spin.top, early.spin.top);
  assert.equal(late.speed.top, early.speed.top);
});

test("the live speed chart has a placeholder scale until the speed can be read", () => {
  assert.equal(liveCharts(arriving({ flightS: 0.6 })).speed.top, 40);
});

// Battery and finder (firmware 2.3) ---------------------------------------------------------------
test("the battery shows as a percent alone", () => {
  assert.deepEqual(batteryView({ batV: 3.92, batPct: 71.4, rssi: -58 }),
    { percent: 71, text: "71%", low: false, label: "Battery 71%", detail: "3.92 V" });
});

test("there is no battery without a battery reading", () => {
  assert.equal(batteryView(null), null);
  assert.equal(batteryView({ batV: null, batPct: null, rssi: -58 }), null);
});

test("a battery under 15% is low, and says so to a screen reader", () => {
  const view = batteryView({ batV: 3.52, batPct: 12.2, rssi: null });
  assert.equal(view.text, "12%");
  assert.equal(view.low, true);
  assert.equal(view.label, "Battery low, 12%");
  assert.equal(batteryView({ batV: 3.6, batPct: 15, rssi: null }).low, false);
});

test("a gauge reading over 100% or under 0% is shown as 100% or 0%", () => {
  assert.equal(batteryView({ batV: 4.2, batPct: 101.6, rssi: null }).text, "100%");
  assert.equal(batteryView({ batV: 3.1, batPct: -0.4, rssi: null }).percent, 0);
});

test("volts are kept as a detail, and left out when the pod gave none", () => {
  assert.equal(batteryView({ batV: 3.1, batPct: 40, rssi: null }).detail, "3.10 V");
  assert.equal(batteryView({ batV: null, batPct: 55, rssi: null }).detail, "");
});

test("the finder says it is listening until the pod has answered or gone quiet", () => {
  const view = findView({ reading: null, misses: 0, answered: false });
  assert.equal(view.title, "Listening for the pod");
  assert.equal(view.closeness, null);
});

test("a pod that does not answer is out of reach, and the finder says what to do", () => {
  for (const reading of [null, { rssi: -70, closeness: 33, trend: "closer" }]) {
    const view = findView({ reading, misses: 3, answered: Boolean(reading) });
    assert.equal(view.title, "Out of reach");
    assert.equal(view.closeness, null);
    assert.match(view.detail, /Walk towards where the disc went/);
  }
});

test("one or two missed answers do not blank the meter", () => {
  const view = findView({ reading: { rssi: -70, closeness: 33, trend: "steady" }, misses: 2, answered: true });
  assert.equal(view.closeness, 33);
});

test("a pod that answers without a signal reading says why there is no meter", () => {
  const view = findView({ reading: null, misses: 0, answered: true });
  assert.equal(view.title, "No signal reading");
  assert.match(view.detail, /could not say how strongly it hears this phone/);
});

test("the finder leads with which way the signal is going", () => {
  const title = (trend) => findView({ reading: { rssi: -58, closeness: 53, trend }, misses: 0, answered: true }).title;
  assert.equal(title("closer"), "Getting closer");
  assert.equal(title("further"), "Getting further");
  assert.equal(title("steady"), "About the same");
  assert.equal(title(null), "Signal found");
});

test("the finder gives closeness as a number and the raw signal beside it", () => {
  const view = findView({ reading: { rssi: -57.6, closeness: 54, trend: "closer" }, misses: 0, answered: true });
  assert.equal(view.closeness, 54);
  assert.equal(view.signal, "-58 dBm");
  assert.match(view.detail, /not a distance/);
});

test("closing the finder leaves one console line: answers, misses and the range of signal seen", () => {
  assert.equal(findSummary({ answers: 83, misses: 2, weakest: -83, strongest: -40 }),
    "Finder: 83 answers, 2 missed. Signal from -83 dBm to -40 dBm.");
});

test("the finder's console line says when the pod never answered, and when it gave no signal strength", () => {
  assert.equal(findSummary({ answers: 0, misses: 6, weakest: null, strongest: null }),
    "Finder: the pod answered none of 6 requests.");
  assert.equal(findSummary({ answers: 12, misses: 0, weakest: null, strongest: null }),
    "Finder: 12 answers, 0 missed. The pod gave no signal strength.");
});

// Putts ------------------------------------------------------------------------------------
// flight.js marks a putt or other gentle throw with `gentle`. Its spin is the
// gyro's own reading and it has no distance or speed.

const putt = {
  found: true, gentle: true, complete: true, releaseS: 0.17, landS: 0.9, flightS: 0.73, spinSign: 1,
  spinReleaseRpm: 149.6, spinLandRpm: 148.3, radius: null, liftG: -0.13, inverted: false, type: "backhand",
  dragIntegral: null, distanceM: null, releaseSpeedMps: null, speedMps: [null, null, null], speedToS: null,
  spinRpm: [null, 149.2, 148.9],
  wobble: { releaseDps: 105, releaseDeg: 3.3, landDps: 60, settleS: 0.1 },
  landing: { peakG: 9.8, restS: 1.9, face: "up" },
};

test("a putt is called a putt, with the way it spun", () => {
  const type = row(flightStats(putt), "Throw type");
  assert.equal(type.value, "Putt");
  assert.equal(type.small, "a gentle throw with backhand spin");
  assert.equal(row(flightStats({ ...putt, type: "forehand" }), "Throw type").small, "a gentle throw with forehand spin");
});

test("a putt says its distance and speed are not estimated, and why", () => {
  const stats = flightStats(putt);
  for (const name of ["Estimated distance", "Speed at release"]) {
    assert.equal(row(stats, name).value, "Not estimated");
    assert.match(row(stats, name).small, /too gentle for the air-drag method/);
  }
});

test("a putt's spin is credited to the gyro, and its time runs to the first knock", () => {
  const stats = flightStats(putt);
  assert.equal(row(stats, "Spin at release").value, "150 RPM");
  assert.equal(row(stats, "Spin at release").small, "148 RPM at the first knock, read by the gyro");
  assert.equal(row(stats, "Time in air").value, "0.73 s");
  assert.equal(row(stats, "Time in air").small, "release to the first knock");
});

test("a putt keeps the same rows on the throw page as any throw", () => {
  assert.deepEqual(flightStats(putt).map((stat) => stat.name),
    ["Throw type", "Estimated distance", "Speed at release", "Spin at release", "Time in air", "Wobble at release", "Landing"]);
});

test("a putt in the saved-throws list is one word", () => {
  assert.equal(historyLine(putt), "Putt");
});

test("the live card calls a putt a putt and does not promise a speed or distance", () => {
  const stats = liveStats({ pod: "RECORDING", flight: putt });
  assert.equal(stats.title, "Landed");
  assert.deepEqual(values(stats), {
    "Throw type": "Putt", "Spin at release": "150 RPM", "Speed at release": "Not estimated",
    "Time in air": "0.73 s", Distance: "Not estimated",
  });
  assert.match(stats.note, /putt is too gentle/);
  assert.doesNotMatch(stats.note, /estimates from air drag/);
});

test("the live charts draw a putt's spin and leave its speed line empty", () => {
  const charts = liveCharts({ rows: [{ t: 100 }, { t: 200 }, { t: 300 }], flight: putt });
  assert.deepEqual(charts.spin.values, [149.2, 148.9]);
  assert.deepEqual(charts.speed.values, [null, null]);
});

test("the measured-distance box on a putt says there is no estimate to check", () => {
  assert.match(measuredNote({ estimateM: null, measuredFt: null, gentle: true }), /putt has no distance estimate/);
  assert.match(measuredNote({ estimateM: null, measuredFt: 18, gentle: true }), /putt has no distance estimate/);
  // A full throw keeps its wording.
  assert.match(measuredNote({ estimateM: 38.4, measuredFt: null, gentle: false }), /check the estimate/);
});
