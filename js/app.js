// Page wiring: the pod panel, tools, saved throws and the throw page.
// The rules live elsewhere (client.js, view.js, protocol.js, metrics.js);
// this file only turns their state into DOM and clicks into calls.

import { PodClient } from "./client.js";
import { SimPod } from "./transport-sim.js";
import { BleTransport } from "./transport-ble.js";
import { WifiTransport, servedByPod } from "./transport-wifi.js";
import { SerialTransport } from "./transport-serial.js";
import { ThrowStore, newId } from "./store.js";
import { exportedCsv, parseCapturedText } from "./protocol.js";
import { analyse, DEFAULT_RADIUS_MM } from "./metrics.js";
import { analyseFlight, tuneDragConstant, DEFAULT_DRAG_CONSTANT } from "./flight.js";
import { releaseAngles } from "./attitude.js";
import { lineChart, chartGroup } from "./chart.js";
import {
  podView, flightStats, measuredNote, tuningNote, historyLine, triggerNote, liveStats, liveSummary, liveCharts,
  batteryView, findView, findSummary, angleStats, truthLine,
} from "./view.js";
import { LiveFeed, noteTiming } from "./live.js";
import { SignalTrack, VitalsFeed, tickEveryMs, vitalsWanted } from "./find.js";
import { ConsoleLog, SITE_VERSION, describeTrace, environmentLines, hintFor, stateChanges } from "./diagnostics.js";

const params = new URLSearchParams(location.search);
const SIM_SPEED = Number(params.get("simspeed")) || 3;   // the simulated pod runs a little fast
// The simulated Wi-Fi pod runs in real time unless the address says otherwise,
// so its live numbers come at the pace a real throw's would.
const SIM_LIVE_SPEED = Number(params.get("simspeed")) || 1;
const GYRO_LIMIT_RPM = 316.7;
// True when the pod itself served this page over its Wi-Fi network. The pod is
// then reached at the page's own address, and Bluetooth is not used.
const WIFI = servedByPod(location);
// True when this browser can reach a pod on a USB cable: the backup for a pod
// on Wi-Fi firmware. Browsers only allow it on https or on this computer.
const USB = !WIFI && SerialTransport.supported && window.isSecureContext;

// Settings kept in this browser. They are named before `ui` below, which reads
// them as the page starts.
// The sensor distance used to be kept as "disctrace.radiusMm". Values saved there
// came from the CAD figure or from a slow spin read without the sensor's zero
// offset removed, so they are left behind and the field-calibrated default applies.
const RADIUS_KEY = "disctrace.radiusMm.v2";
const HANDEDNESS_KEY = "disctrace.handedness";
const LIVE_KEY = "disctrace.live";
const ANGLES_KEY = "disctrace.angles";
const BATTERY_EVERY_MS = 30000;  // how often the pod is asked for its battery level
const FIND_EVERY_MS = 300;       // and how often for its signal strength, while the finder is open
const LIVE_CHART_HEIGHT = 132;   // pixels: two of them fit under the live numbers on a phone

const client = new PodClient();
const store = new ThrowStore();
const ui = {
  transport: null,
  throws: [],
  open: null,             // { record, parsed } of the throw on screen
  confirmDiscard: false,
  confirmDelete: false,
  failure: null,          // why the last download failed
  message: null,          // why the last command failed
  busy: false,
  simFirmware: "2.5",
  radiusMm: loadRadius(),
  handedness: loadHandedness(),
  live: loadLive(),       // the switch: read the rows while the pod records (firmware 2.2)
  angles: loadAngles(),   // the switch: have the pod keep the fast recording, and show angles from it
  armedFast: false,       // the pod was last armed with FAST, so the capture it holds has a fast recording
  liveView: null,         // what the live card shows, with its charts, or null when there is none
  liveTiming: { typeAfterS: null, speedAfterS: null },
  liveWatched: false,     // the live rows showed this capture being recorded
  liveInView: false,      // the live card has been brought onto the screen for this throw
  vitalsOk: false,        // this pod reports battery and signal strength (firmware 2.3), until the user disconnects
  vitals: null,           // its last reading: { batV, batPct, rssi }
  finding: false,         // the finder is open
  findAnswered: false,    // the pod has answered since the finder was opened
  findSound: true,        // the finder ticks and buzzes
  findStats: null,        // what the open finder has seen: { answers, misses, weakest, strongest }
};
window.disctrace = { client, store, ui };   // handle for debugging from the console

const $ = (selector) => document.querySelector(selector);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

const fmt = (value, digits = 0) =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

function loadRadius() {
  try {
    const stored = Number(localStorage.getItem(RADIUS_KEY));
    return stored >= 5 && stored <= 150 ? stored : DEFAULT_RADIUS_MM;
  } catch {
    return DEFAULT_RADIUS_MM;
  }
}

function saveRadius(value) {
  try {
    localStorage.setItem(RADIUS_KEY, String(value));
  } catch { /* storage unavailable: the setting lasts for this visit only */ }
}

function loadHandedness() {
  try {
    return localStorage.getItem(HANDEDNESS_KEY) === "left" ? "left" : "right";
  } catch {
    return "right";
  }
}

function loadLive() {
  try {
    return localStorage.getItem(LIVE_KEY) === "on";
  } catch {
    return false;
  }
}

function saveLive(value) {
  try {
    localStorage.setItem(LIVE_KEY, value ? "on" : "off");
  } catch { /* private browsing: the switch still works for this visit */ }
}

function loadAngles() {
  try {
    return localStorage.getItem(ANGLES_KEY) === "on";
  } catch {
    return false;
  }
}

function saveAngles(value) {
  try {
    localStorage.setItem(ANGLES_KEY, value ? "on" : "off");
  } catch { /* private browsing: the switch still works for this visit */ }
}

function saveHandedness(value) {
  try {
    localStorage.setItem(HANDEDNESS_KEY, value);
  } catch { /* storage unavailable: the setting lasts for this visit only */ }
}

// Diagnostics console ---------------------------------------------------------------
// Everything that happens is written here with a time stamp: the browser
// checks, each step of the link, every packet in both directions, each change of
// state, and a next step when a failure is one the console knows.
const diag = new ConsoleLog();
const KEEP_KEY = "disctrace.console";
let earlierLines = [];      // the end of the previous visit's log, already formatted
let keepTimer = null;
let waitingRows = [];       // lines not on screen yet
let drawTimer = null;

// A download sends thousands of packets. Drawing them in batches keeps the
// page from re-measuring itself once per packet while the pod is talking.
function showLine(text, classes) {
  waitingRows.push(el("div", { class: classes, text }));
  if (drawTimer) return;
  drawTimer = setTimeout(() => {
    drawTimer = null;
    const box = $("#console-log");
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.append(...waitingRows);
    waitingRows = [];
    while (box.children.length > diag.limit) box.firstChild.remove();
    if (atEnd) box.scrollTop = box.scrollHeight;
  }, 50);
}

function say(kind, text) {
  if (diag.repeats(kind, text)) return;
  showLine(ConsoleLog.format(diag.add(kind, text)), `k-${kind}`);
  clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEEP_KEY, JSON.stringify(diag.lines.slice(-600).map(ConsoleLog.format)));
    } catch { /* storage unavailable: the log lasts for this visit only */ }
  }, 500);
  const hint = kind === "hint" || kind === "raw" ? null : hintFor(text);
  if (hint) say("hint", hint);
}

function consoleText() {
  const earlier = earlierLines.length
    ? ["---- kept from the previous visit ----", ...earlierLines, "---- this visit ----"] : [];
  const [header, ...lines] = diag.text().split("\n");
  return [header, ...earlier, ...lines].join("\n");
}

function traced(event) {
  if (event.step === "chooser-picked" || event.step === "usb-picked") renderPod();   // the panel stops pointing at the browser's list
  if ((event.step === "rx" || event.step === "tx") && !$("#console-raw").checked) return;
  const link = ui.transport?.kind === "wifi" || ui.transport?.kind === "usb" ? ui.transport.kind : "ble";
  for (const line of describeTrace(event, link)) say(line.kind, line.text);
}

function newBle() {
  const transport = new BleTransport();
  transport.onTrace = traced;
  return transport;
}

function newUsb() {
  const transport = new SerialTransport();
  transport.onTrace = traced;
  return transport;
}

function newWifi() {
  const transport = new WifiTransport();
  transport.onTrace = traced;
  return transport;
}

/** Copies text. The pod's own page is plain http, where browsers offer no
 *  clipboard API, so the older way is the fallback. */
async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = el("textarea", { class: "sr-only", readonly: true, "aria-hidden": "true" });
  area.value = text;
  document.body.append(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error("The browser refused to copy.");
}

async function runChecks() {
  if (WIFI) {
    const facts = {
      link: "wifi", version: SITE_VERSION, url: location.href, origin: location.origin, userAgent: navigator.userAgent,
    };
    for (const line of environmentLines(facts)) say(line.kind, line.text);
    return;
  }
  const hasBluetooth = BleTransport.supported;
  let adapter = null;
  if (hasBluetooth && navigator.bluetooth.getAvailability) {
    try {
      adapter = await navigator.bluetooth.getAvailability();
    } catch (error) {
      adapter = `${error.name}: ${error.message}`;
    }
  }
  const facts = {
    version: SITE_VERSION, url: location.href, userAgent: navigator.userAgent,
    secure: window.isSecureContext, hasBluetooth, adapter, hasSerial: SerialTransport.supported,
  };
  for (const line of environmentLines(facts)) say(line.kind, line.text);
}

function renderConsoleStatus() {
  const { state } = client;
  $("#console-status").textContent = `link: ${state.link} | pod: ${state.pod} | firmware: ${state.firmware ?? "unknown"}`
    + ` | transport: ${ui.transport?.kind ?? "none"} | site: ${SITE_VERSION}`;
}

function startConsole() {
  try {
    earlierLines = JSON.parse(localStorage.getItem(KEEP_KEY) ?? "[]");
  } catch {
    earlierLines = [];
  }
  if (earlierLines.length) {
    showLine("---- kept from the previous visit ----", "earlier");
    for (const line of earlierLines) showLine(line, "earlier");
    showLine("---- this visit ----", "earlier");
  }
  say("note", "Console started. Everything this page does with the pod is written here.");
  window.addEventListener("error", (event) => {
    say("error", `Page error: ${event.message} (${String(event.filename).split("/").pop()}:${event.lineno})`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    say("error", `Page error: ${event.reason?.message ?? event.reason}`);
  });
  document.addEventListener("visibilitychange", () => {
    say("note", document.hidden ? "This page went to the background." : "This page is in front again.");
  });
  if (BleTransport.supported && navigator.bluetooth.addEventListener) {
    navigator.bluetooth.addEventListener("availabilitychanged", (event) => {
      say(event.value ? "check" : "error", `Bluetooth adapter is now ${event.value ? "on" : "off"}.`);
    });
  }

  $("#console-scan").hidden = WIFI;     // there is no Bluetooth to scan on the pod's own page
  $("#console-checks").addEventListener("click", () => runChecks());
  $("#console-scan").addEventListener("click", () => scanAll());
  $("#console-copy").addEventListener("click", async (event) => {
    try {
      await copyText(consoleText());
      event.target.textContent = "Copied";
    } catch {
      event.target.textContent = "Copy not allowed here";
    }
    setTimeout(() => {
      event.target.textContent = "Copy all";
    }, 1500);
  });
  $("#console-save").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([`${consoleText()}\n`], { type: "text/plain" }));
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const link = el("a", { href: url, download: `disctrace-console-${stamp}.txt` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $("#console-clear").addEventListener("click", () => {
    diag.clear();
    earlierLines = [];
    waitingRows = [];
    $("#console-log").replaceChildren();
    try {
      localStorage.removeItem(KEEP_KEY);
    } catch { /* nothing was stored */ }
    say("note", "Console cleared.");
  });
  $("#console-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("#console-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    try {
      await client.send(text);
    } catch (error) {
      say("error", `Could not send "${text}": ${error.message}`);
    }
  });
  runChecks().catch((error) => say("error", `Checks failed: ${error.message}`));
}

/** Shows every Bluetooth device nearby, then connects to the one picked. Tells
 *  apart a pod that is not broadcasting from a browser that is not scanning. */
async function scanAll() {
  if (!BleTransport.supported) {
    say("error", "This browser has no Web Bluetooth, so it cannot scan.");
    return;
  }
  if (client.state.link !== "disconnected") {
    say("note", "Disconnect first, then scan.");
    return;
  }
  const transport = newBle();
  ui.transport = transport;
  ui.confirmDiscard = false;
  ui.failure = null;
  await run(async () => {
    try {
      await transport.choose({ all: true });
    } catch (error) {
      say("note", error.message);
      throw error;
    }
    await client.connect(transport);
  });
}

// Pod panel -----------------------------------------------------------------------
const DISC = '<svg class="pod-disc" viewBox="0 0 76 76" aria-hidden="true">'
  + '<circle class="plate" cx="38" cy="38" r="33"/><g class="spin"><circle class="rim" cx="38" cy="38" r="33"/></g>'
  + '<circle class="puck" cx="38" cy="38" r="15"/><circle class="sensor" cx="45" cy="46" r="3.2"/></svg>';

async function run(task) {
  ui.busy = true;
  ui.message = null;
  renderPod();
  try {
    await task();
  } catch (error) {
    // A pod that is not answering is already explained by the panel itself.
    ui.message = error.message === client.state.error ? null : error.message;
  }
  ui.busy = false;
  renderPod();
  saveLiveThrow();    // a live throw that ended while this was running still gets saved
}

async function connect(transport) {
  ui.transport = transport;
  ui.confirmDiscard = false;
  ui.failure = null;
  ui.armedFast = false;
  await run(() => client.connect(transport));
}

async function arm(confirmed) {
  if (!confirmed && client.needsDiscardConfirm) {
    ui.confirmDiscard = true;
    renderPod();
    return;
  }
  ui.failure = null;
  const live = ui.live && liveCapable();
  const fast = ui.angles && fastCapable();
  await run(async () => {
    let result = await client.arm({ live, fast });
    if (result === "unsaved" && confirmed) result = await client.arm({ live, fast });   // the user already agreed
    ui.confirmDiscard = result === "unsaved";
    if (result === "armed") ui.armedFast = fast;
  });
}

// Angles (test) ---------------------------------------------------------------------
// With the switch on, the pod is armed to keep a fast recording of the throw
// as well. It is fetched with the throw and saved with it, and the throw page
// works the angles out from it each time it opens.

/** True when the connected pod can keep a fast recording and this link can fetch it. */
function fastCapable() {
  return client.state.link === "connected" && Boolean(client.state.info?.fast) && typeof ui.transport?.fast === "function";
}

function setAngles(value) {
  ui.angles = value;
  saveAngles(value);
  renderPod();
}

// Live numbers (firmware 2.2) ------------------------------------------------------
// While the pod is armed or recording, the page asks it for the rows so far a
// few times a second and runs the usual flight calculation on them.

/** True when the connected pod can send rows while it records and this link can ask for them. */
function liveCapable() {
  return client.state.link === "connected" && Boolean(client.state.info?.live) && typeof ui.transport?.peek === "function";
}

const feed = new LiveFeed({
  peek: (from) => ui.transport.peek(from),
  onChange: (capture) => {
    client.observe(capture.state);            // a recording that has started or ended is news for the panel
    if (capture.state === "RECORDING" || capture.rows.length) ui.liveWatched = true;
    let flight = null;
    if (capture.rows.length) {
      try {
        flight = analyseFlight(capture.rows, {
          radiusMm: ui.radiusMm, handedness: ui.handedness,
          dragConstant: tuneDragConstant(tuningSamples()) ?? DEFAULT_DRAG_CONSTANT,
        });
        ui.liveTiming = noteTiming(ui.liveTiming, flight, capture.rows[capture.rows.length - 1].t);
      } catch { /* rows that cannot be read yet: the card says what it can */ }
    }
    ui.liveView = { ...liveStats({ pod: capture.state, flight }), charts: liveCharts({ rows: capture.rows, flight }) };
    renderLive();
  },
});

/** Starts or stops asking for live rows, to match the pod's state and the switch. */
function syncLive() {
  const { pod } = client.state;
  const want = ui.live && liveCapable() && (pod === "ARMED" || pod === "RECORDING");
  if (want && !feed.running) {
    ui.liveTiming = { typeAfterS: null, speedAfterS: null };
    ui.liveWatched = false;
    ui.liveInView = false;
    ui.liveView = { ...liveStats({ pod, flight: null }), charts: null };
    feed.start();
    renderLive();
  } else if (!want) {
    if (feed.running) {
      feed.stop();
      if (ui.liveWatched) say("note", liveSummary({ answers: feed.answers, misses: feed.misses, ...ui.liveTiming }));
    }
    // The card outlives the feed only while the throw it describes waits to be
    // saved. Cancelled, timed out, disconnected or saved: there is nothing left to show.
    const waitingToSave = client.state.link === "connected" && pod === "READY" && !client.state.saved;
    if (ui.liveView && !waitingToSave) {
      ui.liveView = null;
      renderLive();
    }
  }
}

/** A recording the live rows followed is downloaded and saved without being
 *  asked, once. If that fails, the panel offers the usual retry. */
function saveLiveThrow() {
  const { state } = client;
  if (!ui.liveWatched || feed.running || state.link !== "connected" || state.pod !== "READY") return;
  if (state.saved || state.download || ui.busy) return;
  ui.liveWatched = false;
  downloadAndSave();
}

// Battery level and the finder (firmware 2.3) -----------------------------------------
// One request gives both: the pod's battery, and how strongly it hears this
// phone. It is asked now and then for the battery, and about three times a
// second while the finder is open.
const track = new SignalTrack();
const findParts = {};          // the finder's elements, built when it opens
let tickTimer = null;
let audio = null;

const vitalsFeed = new VitalsFeed({
  read: () => ui.transport.vitals(),
  interval: () => (ui.finding ? FIND_EVERY_MS : BATTERY_EVERY_MS),
  onReading: (reading) => {
    ui.vitals = reading;
    renderBattery();
    if (!ui.finding) return;
    ui.findAnswered = true;
    ui.findStats.answers += 1;
    if (reading.rssi !== null) {
      track.add(reading.rssi, Date.now());
      ui.findStats.weakest = Math.min(ui.findStats.weakest ?? reading.rssi, reading.rssi);
      ui.findStats.strongest = Math.max(ui.findStats.strongest ?? reading.rssi, reading.rssi);
    }
    renderFind();
  },
  onMiss: () => {
    if (!ui.finding) return;
    ui.findStats.misses += 1;
    renderFind();
  },
});

/** Starts or stops asking for vitals. It carries on while the link is down
 *  and coming back, which is when a disc is lost, and ends when the user
 *  disconnects. With the finder closed it also rests while the pod is armed
 *  or recording; the battery line keeps its last reading. */
function syncVitals() {
  const { state } = client;
  if (state.link === "connected") {
    ui.vitalsOk = Boolean(state.info?.vitals) && typeof ui.transport?.vitals === "function";
  } else if (state.link === "disconnected") {
    ui.vitalsOk = false;
  }
  if (!ui.vitalsOk) {
    ui.vitals = null;
    if (ui.finding) closeFind();
  }
  runVitalsFeed();
  $("#find-open").hidden = !ui.vitalsOk || ui.finding;
  renderBattery();
}

function runVitalsFeed() {
  const wanted = vitalsWanted({ ok: ui.vitalsOk, finding: ui.finding, pod: client.state.pod });
  if (wanted && !vitalsFeed.running) {
    vitalsFeed.start();
  } else if (!wanted && vitalsFeed.running) {
    vitalsFeed.stop();
  }
}

function renderBattery() {
  const view = ui.vitalsOk ? batteryView(ui.vitals) : null;
  const line = $("#battery");
  line.hidden = !view;
  line.classList.toggle("low", Boolean(view?.low));
  if (!view) return;
  $("#battery-fill").style.width = `${view.percent}%`;
  $("#battery-text").textContent = view.text;
  line.setAttribute("aria-label", view.label);
  line.title = view.detail;
}

function findNow() {
  return findView({ reading: track.reading, misses: vitalsFeed.misses, answered: ui.findAnswered });
}

function renderFind() {
  const view = findNow();
  findParts.title.textContent = view.title;
  findParts.number.textContent = view.closeness === null ? "–" : String(view.closeness);
  findParts.fill.style.width = `${view.closeness ?? 0}%`;
  findParts.bar.setAttribute("aria-valuenow", String(view.closeness ?? 0));
  findParts.signal.textContent = view.signal;
  findParts.detail.textContent = view.detail;
}

/** One tick of the finder: a short beep and a buzz, sooner again the closer the disc. */
function tickFind() {
  const { closeness } = findNow();
  if (closeness !== null && ui.findSound) {
    try {
      audio ??= new (window.AudioContext ?? window.webkitAudioContext)();
      const tone = audio.createOscillator();
      const level = audio.createGain();
      tone.frequency.value = 880;
      level.gain.value = 0.15;
      tone.connect(level).connect(audio.destination);
      tone.start();
      tone.stop(audio.currentTime + 0.04);
    } catch { /* no sound on this browser: the meter still works */ }
    navigator.vibrate?.(15);
  }
  tickTimer = setTimeout(tickFind, tickEveryMs(closeness ?? 0));
}

function openFind() {
  ui.finding = true;
  ui.findAnswered = false;
  ui.findStats = { answers: 0, misses: 0, weakest: null, strongest: null };
  track.reset();
  findParts.title = el("h2", { class: "find-title" });
  findParts.number = el("span");
  findParts.fill = el("div", { class: "find-fill" });
  findParts.bar = el("div", {
    class: "find-bar", role: "meter", "aria-label": "Closeness", "aria-valuemin": "0", "aria-valuemax": "100",
  }, findParts.fill);
  findParts.signal = el("p", { class: "find-signal" });
  findParts.detail = el("p", { class: "note find-detail" });
  const sound = el("button", {
    type: "button", class: "quiet", id: "find-sound", "aria-pressed": String(ui.findSound),
    text: ui.findSound ? "Ticks: on" : "Ticks: off",
    onclick: () => {
      ui.findSound = !ui.findSound;
      sound.textContent = ui.findSound ? "Ticks: on" : "Ticks: off";
      sound.setAttribute("aria-pressed", String(ui.findSound));
    },
  });
  const box = $("#find");
  box.replaceChildren(
    findParts.title,
    el("p", { class: "find-number" }, findParts.number, el("small", { text: "closeness, 0 to 100" })),
    findParts.bar, findParts.signal, findParts.detail,
    el("div", { class: "pod-actions" }, sound,
      el("button", { type: "button", class: "quiet", id: "find-close", text: "Close", onclick: closeFind })));
  box.hidden = false;
  $("#find-open").hidden = true;
  renderFind();
  box.scrollIntoView({ block: "nearest" });
  runVitalsFeed();               // it rests while the pod is armed; an open finder wakes it
  vitalsFeed.poke();             // ask now, not when the battery's half minute is up
  tickTimer = setTimeout(tickFind, 300);
}

function closeFind() {
  ui.finding = false;
  say("note", findSummary(ui.findStats));
  clearTimeout(tickTimer);
  tickTimer = null;
  const box = $("#find");
  box.hidden = true;
  box.replaceChildren();
  $("#find-open").hidden = !ui.vitalsOk;
  runVitalsFeed();
}

function setLive(value) {
  ui.live = value;
  saveLive(value);
  syncLive();
  renderPod();
}

function renderLive() {
  const box = $("#live");
  const view = ui.liveView;
  box.hidden = !view;
  if (!view) {
    box.replaceChildren();
    return;
  }
  const parts = [el("h2", { class: "live-title", text: view.title })];
  if (view.rows.length) {
    parts.push(el("dl", { class: "pod-facts live-facts" },
      ...view.rows.map((row) => el("div", {}, el("dt", { text: row.name }), el("dd", { text: row.value })))));
  }
  // Speed and spin through the flight. The boxes go on the page first: a
  // chart measures the space it has been given.
  const speedBox = view.charts ? el("div") : null;
  const spinBox = view.charts ? el("div") : null;
  if (view.charts) parts.push(el("div", { class: "live-charts" }, speedBox, spinBox));
  parts.push(el("p", { class: "note live-note", text: view.note }));
  box.replaceChildren(...parts);
  if (view.charts) {
    const { x, seconds, speed, spin } = view.charts;
    const group = chartGroup();
    lineChart(speedBox, {
      title: "Speed, estimated", unit: "mph", x, xMax: seconds, yFloor: speed.top, height: LIVE_CHART_HEIGHT, group,
      series: [{ name: "From air drag", color: "var(--series-1)", values: speed.values }],
    });
    lineChart(spinBox, {
      title: "Spin, estimated", unit: "RPM", x, xMax: seconds, yFloor: spin.top, height: LIVE_CHART_HEIGHT, group,
      series: [{ name: "From the high-g sensor", color: "var(--series-2)", values: spin.values }],
    });
    if (!ui.liveInView) {
      // Once a throw, as the charts first appear: on a phone the card is
      // partly below the screen's edge. Does nothing if it is all in view.
      ui.liveInView = true;
      box.scrollIntoView({ block: "nearest" });
    }
  }
}

async function downloadAndSave() {
  ui.failure = null;
  ui.message = null;
  ui.busy = true;
  renderPod();
  try {
    const capture = await client.download();
    // The fast recording comes second: the throw is saved without it if it fails.
    let fast = null;
    let fastError = null;
    if (ui.armedFast && fastCapable()) {
      try {
        fast = await ui.transport.fast();
      } catch (error) {
        fastError = /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
      }
    }
    const record = {
      id: newId(),
      savedAt: new Date().toISOString(),
      label: nextLabel(),
      source: ui.transport.kind === "sim" ? "Simulated pod" : "DGT-1",
      firmware: client.state.firmware,
      columns: capture.columns,
      samples: capture.rows.length,
      summaryRaw: capture.summary.raw,
      csv: capture.csv,
      incomplete: false,
      ...(fast ? { fast } : {}),
      ...(fastError ? { fastError } : {}),
    };
    await store.put(record);      // only a saved throw unlocks the next ARM
    client.markSaved();
    await loadHistory();
    openThrow(record.id, true);
    if (fast && ui.transport.fastTruth) say("note", truthLine(ui.transport.fastTruth));
    ui.liveView = null;           // the throw page now has the whole throw
    renderLive();
  } catch (error) {
    ui.failure = /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
  }
  ui.busy = false;
  renderPod();
}

function simulate(kind) {
  if (ui.transport.throwDisc(kind)) client.refresh().catch(() => {});
}

const ACTIONS = {
  "connect-ble": () => connect(newBle()),
  "connect-wifi": () => connect(newWifi()),
  "connect-usb": () => connect(newUsb()),
  "connect-sim": () => connect(new SimPod({
    firmware: ui.simFirmware, speed: ui.simFirmware.startsWith("2.") ? SIM_LIVE_SPEED : SIM_SPEED,
  })),
  arm: () => arm(false),
  cancel: () => run(() => client.cancel()),
  check: () => run(() => client.check()),
  download: () => downloadAndSave(),
  discard: () => {
    ui.confirmDiscard = true;
    renderPod();
  },
  "discard-confirm": () => arm(true),
  "discard-keep": () => {
    ui.confirmDiscard = false;
    renderPod();
  },
  disconnect: () => client.disconnect(),
  "sim-throw": () => simulate("throw"),
  "sim-handspin": () => simulate("handspin"),
  "sim-in-range": () => ui.transport.setOutOfRange(false),
};

function renderPod() {
  const { state } = client;
  const view = podView({
    state,
    sim: ui.transport?.kind === "sim",
    bluetooth: !WIFI && BleTransport.supported && window.isSecureContext,
    wifi: WIFI,
    usb: USB,
    via: ui.transport?.kind ?? null,
    choosing: ui.transport?.kind === "usb" ? (!ui.transport.port && "usb") : ui.transport?.kind === "ble" && !ui.transport.device,
    confirmDiscard: ui.confirmDiscard,
    failure: ui.failure,
    live: feed.running,
    angles: ui.armedFast,
  });
  const pod = $("#pod");
  pod.className = `pod tone-${view.tone}`;

  const head = el("div", { class: "pod-head" });
  head.innerHTML = DISC;
  head.append(el("h2", { class: "pod-title", text: view.title }));
  const parts = [head, el("p", { class: "pod-detail", text: view.detail })];

  if (view.facts.length) {
    parts.push(el("dl", { class: "pod-facts" },
      ...view.facts.map((fact) => el("div", {}, el("dt", { text: fact.label }), el("dd", { text: fact.value })))));
  }
  if (view.progress) {
    const { received, expected } = view.progress;
    const fill = el("div", { class: "progress-fill" });
    fill.style.width = `${Math.min(100, (received / expected) * 100)}%`;
    parts.push(el("div", { class: "progress" },
      el("div", { class: "progress-track" }, fill),
      el("p", { class: "progress-text", text: `${fmt(received)} of ${fmt(expected)} rows` })));
  }
  if (ui.message) parts.push(el("p", { class: "problem pod-problem", text: ui.message }));

  const buttons = [];
  if (view.primary) {
    buttons.push(el("button", {
      type: "button", class: "primary", "data-action": view.primary.id, text: view.primary.label,
      disabled: ui.busy, onclick: ACTIONS[view.primary.id],
    }));
  }
  for (const action of view.secondary) {
    buttons.push(el("button", {
      type: "button", class: "secondary", "data-action": action.id, text: action.label,
      disabled: ui.busy && !action.id.startsWith("sim-") && action.id !== "disconnect",
      onclick: ACTIONS[action.id],
    }));
  }
  if (buttons.length) parts.push(el("div", { class: "pod-actions" }, ...buttons));
  // The pod is armed one way or the other, so the switches wait for the next arm.
  const waiting = state.pod === "ARMED" || state.pod === "RECORDING";
  if (liveCapable()) {
    parts.push(el("label", { class: "live-switch" },
      el("input", {
        type: "checkbox", id: "live-switch", checked: ui.live, disabled: waiting || ui.busy,
        onchange: (event) => setLive(event.target.checked),
      }),
      el("span", { text: "Live numbers during the throw (test)" })));
  }
  if (fastCapable()) {
    parts.push(el("label", { class: "live-switch" },
      el("input", {
        type: "checkbox", id: "angles-switch", checked: ui.angles, disabled: waiting || ui.busy,
        onchange: (event) => setAngles(event.target.checked),
      }),
      el("span", { text: "Angles: hyzer, nose and launch (test)" })));
  }
  pod.replaceChildren(...parts);

  const status = $("#pod-status");
  if (status.textContent !== view.title) status.textContent = view.title;

  const name = ui.transport?.name ?? "the pod";
  $("#link-text").textContent = {
    disconnected: "Not connected",
    connecting: "Connecting",
    connected: `Connected to ${name}${state.firmware ? `, firmware ${state.firmware}` : ""}`,
    reconnecting: `Reconnecting to ${name}`,
  }[state.link];
  $("#link-disconnect").hidden = state.link !== "connected";
}

// Tools and log ---------------------------------------------------------------------
let toolsKey = "";

function renderTools() {
  const { state } = client;
  const sim = ui.transport?.kind === "sim";
  const key = [state.link, state.firmware, state.bench, state.pod, sim, ui.simFirmware, Boolean(state.info?.live), Boolean(state.info?.vitals), Boolean(state.info?.fast)].join("|");
  if (key === toolsKey) return;
  toolsKey = key;
  const body = $("#tools-body");
  const parts = [];

  if (state.link === "connected") {
    const info = state.info
      ? `Firmware ${state.info.fw}: ${state.info.cols} columns, ${state.info.windowS} second recording, `
        + `${state.info.targetHz} samples per second.${state.info.live ? " It can send live numbers during a throw." : ""}`
        + (state.info.vitals ? " It reports its battery and signal strength." : "")
        + (state.info.fast ? " It can keep the fast recording that angles are worked out from." : "")
      : state.firmware === "1.0"
        ? "Firmware 1.0 (it does not answer INFO): nine columns, five second recording."
        : "Checking the firmware.";
    parts.push(el("p", { class: "note", text: info }));
    const benchable = state.firmware !== "1.0" && state.pod !== "ARMED" && state.pod !== "RECORDING";
    parts.push(el("div", { class: "tool-row" },
      el("button", { type: "button", class: "quiet", text: "Refresh status", onclick: () => run(() => client.refresh()) }),
      el("button", {
        type: "button", class: "quiet", "data-action": "bench", text: "Run sensor speed test", disabled: !benchable,
        onclick: () => run(() => client.bench()),
      })));
    if (state.bench) {
      parts.push(el("p", { class: "note", id: "bench-result", text: `${fmt(state.bench)} full sensor reads per second.` }));
    }
    if (sim) {
      parts.push(el("div", { class: "tool-row" }, el("button", {
        type: "button", class: "quiet", "data-action": "sim-out", text: "Take simulated pod out of range",
        onclick: () => ui.transport.setOutOfRange(true),
      })));
    }
    if (sim && ui.transport.hasVitals) {
      // For trying the finder: how far this device is from the simulated disc.
      const shown = el("span", { text: `${ui.transport.distanceM} m` });
      parts.push(el("div", { class: "tool-row" },
        el("label", { for: "sim-distance", class: "note", text: "Simulated distance to the disc" }),
        el("input", {
          type: "range", id: "sim-distance", min: "1", max: "60", step: "1", value: String(ui.transport.distanceM),
          oninput: (event) => {
            ui.transport.distanceM = Number(event.target.value);
            shown.textContent = `${ui.transport.distanceM} m`;
          },
        }), shown));
    }
  } else {
    parts.push(el("p", { class: "note", text: "Connect to a pod to see its firmware and run tests." }));
  }

  const select = el("select", { id: "sim-firmware", onchange: (event) => {
    ui.simFirmware = event.target.value;
  } },
  el("option", { value: "2.5", text: "2.5, Wi-Fi: adds angles" }),
  el("option", { value: "2.3", text: "2.3, Wi-Fi: live, battery, finder" }),
  el("option", { value: "1.1", text: "1.1" }),
  el("option", { value: "1.0-drive", text: "1.0, Drive copy" }),
  el("option", { value: "1.0", text: "1.0, handoff ZIP copy" }));
  select.value = ui.simFirmware;
  parts.push(el("div", { class: "tool-row" },
    el("label", { for: "sim-firmware", class: "note", text: "Simulated pod firmware, next connection" }), select));
  body.replaceChildren(...parts);
}

function appendLog({ dir, text }) {
  const list = $("#log");
  const word = { tx: "sent", rx: "got", info: "note" }[dir];
  list.append(el("li", {}, el("span", { class: "dir", text: word }), text));
  while (list.children.length > 400) list.firstChild.remove();
  list.scrollTop = list.scrollHeight;
}

// Saved throws ------------------------------------------------------------------------
function nextLabel() {
  const taken = new Set(ui.throws.map((record) => record.label));
  let n = ui.throws.length + 1;
  while (taken.has(`Throw ${n}`)) n += 1;
  return `Throw ${n}`;
}

const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

async function loadHistory() {
  ui.throws = await store.list();
  renderHistory();
}

// One-line summaries for the saved-throws list, by throw id. A summary is kept
// until a setting it depends on changes, so the list does not re-read every
// capture each time it is drawn.
const summaries = new Map();

function summaryFor(record, dragConstant) {
  const key = `${ui.handedness}|${dragConstant}|${ui.radiusMm}`;
  const kept = summaries.get(record.id);
  if (kept?.key === key) return kept.text;
  let text = "";
  try {
    text = historyLine(analyseFlight(parseCapturedText(record.csv).rows, {
      radiusMm: ui.radiusMm, handedness: ui.handedness, dragConstant,
    }));
  } catch { /* a capture that cannot be read gets no summary */ }
  summaries.set(record.id, { key, text });
  return text;
}

function renderHistory() {
  const note = $("#history-note");
  note.hidden = store.persistent;
  note.textContent = "This browser is not keeping throws between visits. Export the ones you want to keep.";
  const list = $("#history-list");
  if (!ui.throws.length) {
    list.replaceChildren(el("li", { class: "history-empty", text: "No saved throws yet. Download one from the pod, or import a capture." }));
    return;
  }
  const dragConstant = tuneDragConstant(tuningSamples()) ?? DEFAULT_DRAG_CONSTANT;
  list.replaceChildren(...ui.throws.map((record) => el("li", {}, el("button", {
    type: "button", class: "history-item", "aria-current": ui.open?.record.id === record.id ? "true" : false,
    onclick: () => openThrow(record.id, true),
  },
  el("span", { class: "history-label", text: record.label }),
  el("span", { class: "history-flight", text: summaryFor(record, dragConstant) }),
  el("span", { class: "history-meta", text: `${when(record.savedAt)}, ${fmt(record.samples)} samples, ${record.source}` })))));
}

function openThrow(id, scroll = false) {
  const record = ui.throws.find((item) => item.id === id);
  if (!record) return;
  ui.open = { record, parsed: parseCapturedText(record.csv) };
  ui.confirmDelete = false;
  renderThrow();
  renderHistory();
  if (scroll && window.matchMedia("(max-width: 820px)").matches) {
    $("#throw").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

async function importText(text, name) {
  const problem = $("#import-error");
  problem.hidden = true;
  try {
    const parsed = parseCapturedText(text);
    const record = {
      id: newId(),
      savedAt: new Date().toISOString(),
      label: name ? name.replace(/\.[^.]+$/, "") : nextLabel(),
      source: "Imported",
      firmware: parsed.columns === 12 ? "1.1" : "1.0",
      columns: parsed.columns,
      samples: parsed.rows.length,
      summaryRaw: parsed.summary?.raw ?? null,
      csv: parsed.csv,
      incomplete: !parsed.complete,
    };
    await store.put(record);
    await loadHistory();
    openThrow(record.id, true);
    $("#import-text").value = "";
  } catch (error) {
    problem.textContent = `Could not import: ${error.message}`;
    problem.hidden = false;
  }
}

function exportCsv(record) {
  const url = URL.createObjectURL(new Blob([exportedCsv(record)], { type: "text/csv" }));
  const slug = record.label.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "") || "throw";
  const saved = new Date(record.savedAt);   // local date, so the file name matches what the page shows
  const day = [saved.getFullYear(), saved.getMonth() + 1, saved.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
  const link = el("a", { href: url, download: `${slug}-${day}.csv` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Throw page ---------------------------------------------------------------------------
// Drag integrals of the throws that have a measured distance, by throw id, so
// tuning does not re-read every saved capture each time the page is drawn.
const integrals = new Map();

/** The saved throws whose measured distance can tune the distance constant.
 *  The whole flight has to be in the recording for a throw to count. */
function tuningSamples() {
  const samples = [];
  for (const record of ui.throws) {
    if (!(record.measuredFt > 0)) continue;
    if (!integrals.has(record.id)) {
      let integral = null;
      try {
        const flight = analyseFlight(parseCapturedText(record.csv).rows, { radiusMm: ui.radiusMm });
        if (flight.found && flight.complete) integral = flight.dragIntegral;
      } catch { /* a capture that cannot be read simply does not count */ }
      integrals.set(record.id, integral);
    }
    samples.push({ dragIntegral: integrals.get(record.id), distanceM: record.measuredFt * 0.3048 });
  }
  return samples;
}

async function setMeasured(record, text) {
  const value = Number(text);
  if (text.trim() === "") delete record.measuredFt;
  else if (value >= 1 && value <= 1000) record.measuredFt = Math.round(value * 10) / 10;
  // Anything else is not a distance: drawing the page again puts the old value back.
  await store.put(record);
  renderThrow();
  renderHistory();
}

function renderThrow() {
  const main = $("#throw");
  if (!ui.open) {
    main.replaceChildren(el("div", { class: "empty" },
      el("h2", { text: "No throw open" }),
      el("p", { text: "Connect to the pod, arm it, throw, then download. The throw opens here with its spin and "
        + "acceleration charts. Saved throws stay on this device and open without the pod." })));
    return;
  }
  const { record, parsed } = ui.open;
  const result = analyse(parsed.rows, { radiusMm: ui.radiusMm });
  // The flight numbers are extra: if they cannot be worked out, the charts and
  // the capture numbers below must still show.
  let flight = null;
  const samples = tuningSamples();
  const tuned = tuneDragConstant(samples);
  try {
    flight = analyseFlight(parsed.rows, {
      radiusMm: ui.radiusMm, handedness: ui.handedness, dragConstant: tuned ?? DEFAULT_DRAG_CONSTANT,
    });
  } catch (error) {
    say("error", `Could not read the flight in this capture: ${error.message}`);
  }

  const label = el("input", {
    class: "throw-label", type: "text", value: record.label, "aria-label": "Throw name",
    onchange: async (event) => {
      record.label = event.target.value.trim() || "Untitled throw";
      event.target.value = record.label;
      await store.put(record);
      renderHistory();
    },
  });
  const actions = ui.confirmDelete
    ? el("div", { class: "throw-actions" },
      el("span", { class: "note", text: "Delete this throw from this device?" }),
      el("button", { type: "button", class: "quiet", "data-action": "delete-confirm", text: "Delete", onclick: async () => {
        await store.remove(record.id);
        ui.open = null;
        await loadHistory();
        renderThrow();
      } }),
      el("button", { type: "button", class: "quiet", text: "Keep", onclick: () => {
        ui.confirmDelete = false;
        renderThrow();
      } }))
    : el("div", { class: "throw-actions" },
      el("button", { type: "button", class: "quiet", "data-action": "export", text: "Export CSV", onclick: () => exportCsv(record) }),
      el("button", { type: "button", class: "quiet", "data-action": "delete", text: "Delete", onclick: () => {
        ui.confirmDelete = true;
        renderThrow();
      } }));

  let meta = `${when(record.savedAt)}. ${record.source}, firmware ${record.firmware}, ${record.columns} columns.`;
  if (record.incomplete) meta += " No END marker was found, so this capture may be incomplete.";

  const stat = (name, value, small) => el("div", {}, el("dt", { text: name }),
    el("dd", { text: value }, small ? el("small", { text: small }) : null));
  const flightBlock = flight
    ? el("dl", { class: "stats flight-stats" }, ...flightStats(flight).map((item) => stat(item.name, item.value, item.small)))
    : null;
  const early = flight ? triggerNote(flight) : null;
  const triggerWarning = early ? el("p", { class: "problem", id: "trigger-note", text: early }) : null;
  let flightNote = null;
  if (flight?.found) {
    const hand = el("select", { id: "handedness", onchange: (event) => setHandedness(event.target.value) },
      el("option", { value: "right", text: "Right-handed" }), el("option", { value: "left", text: "Left-handed" }));
    hand.value = ui.handedness;
    const measured = el("input", {
      id: "measured-ft", type: "number", min: "1", max: "1000", step: "1", inputmode: "decimal",
      value: record.measuredFt ? String(record.measuredFt) : "",
      onchange: (event) => setMeasured(record, event.target.value),
    });
    const compared = record.measuredFt && !flight.complete
      ? "Not used for tuning: the recording ended before the landing."
      : measuredNote({ estimateM: flight.distanceM, measuredFt: record.measuredFt ?? null, gentle: flight.gentle });
    flightNote = el("div", {},
      el("div", { class: "flight-note" }, el("label", { for: "handedness", text: "Thrower" }), hand),
      el("div", { class: "flight-note" }, el("label", { for: "measured-ft", text: "Measured distance" }), measured,
        el("span", { text: "ft" }), el("span", { class: "note", id: "measured-note", text: compared })),
      el("p", { class: "radius-note", id: "tuning-note", text: tuningNote({
        measured: samples.filter((sample) => sample.dragIntegral > 0).length, tuned: tuned !== null,
      }) }),
      el("p", { class: "radius-note", text: "Type, distance and speed are estimates, checked so far on one disc: type on 11 throws, "
        + "distance to within 12 ft of phone GPS on 8, speed against nothing yet. "
        + "Speed and distance are through the air: wind and a curved flight change them, roll after landing is not counted, "
        + "and speed reads low late in a high, floating throw." }));
  }

  // Angles, for a throw that was recorded with the switch on. They are worked
  // out afresh from the saved fast recording, so a change to the maths or to
  // the sensor distance shows on old throws too.
  let anglesBlock = null;
  if (record.fast || record.fastError) {
    let reading = null;
    if (record.fast) {
      try {
        reading = releaseAngles(record.fast, { radiusMm: ui.radiusMm });
      } catch (error) {
        say("error", `Could not read the angles in this throw's fast recording: ${error.message}`);
        reading = { ok: false, reason: "unreadable" };
      }
    }
    const view = angleStats({ result: reading, error: record.fastError ?? null, meta: record.fast?.meta ?? null });
    anglesBlock = el("section", { class: "angles", id: "angles" },
      el("h3", { class: "angles-title", text: view.title }),
      view.items.length
        ? el("dl", { class: "stats flight-stats" }, ...view.items.map((item) => stat(item.name, item.value, item.small)))
        : null,
      view.reason ? el("p", { class: "note angles-reason", text: view.reason }) : null,
      ...view.notes.map((text) => el("p", { class: "radius-note", text })));
  }

  // On a real throw the peak of the estimate is the throw itself, not the spin,
  // so the flight's own spin figure above replaces it.
  const stats = el("dl", { class: "stats" },
    flight?.found ? null : stat("Peak spin, estimated",
      result.peakEstRpm === null ? "Too slow to estimate" : `${fmt(result.peakEstRpm)} RPM`,
      "from the high-g sensor"),
    stat("Gyro spin",
      result.gyroLimited ? "Exceeded reliable range" : `${fmt(result.peakGyroRpm ?? 0)} RPM peak`,
      result.gyroLimited
        ? (flight?.found ? "the gyro stops at 317 RPM; the spin above comes from the high-g sensor" : "the gyro stops at 317 RPM")
        : "within the gyro's range"),
    stat("Peak acceleration during capture", `${fmt(result.peakG, 1)} g`, "can come from the landing"),
    stat("Capture length", `${fmt(result.durationS, 2)} s`,
      `${fmt(result.sampleCount)} samples at ${fmt(result.rateHz, 1)} per second, longest gap ${fmt(result.maxGapMs, 1)} ms`));

  const radiusInput = el("input", {
    id: "radius", type: "number", min: "5", max: "150", step: "0.1", value: String(ui.radiusMm),
    onchange: (event) => setRadius(Number(event.target.value)),
  });
  const radius = el("div", { class: "radius" },
    el("label", { for: "radius", text: "Distance from the disc's centre to the high-g sensor" }), radiusInput, el("span", { text: "mm" }));
  // A throw is checked against its own flight, where nothing but the spin pulls
  // on the sensor. Anything else is checked against the slow spin the gyro read.
  const calibration = flight?.found ? flight.radius : result.calibration;
  const checkedOn = flight?.found ? "flight" : "slow spin";
  if (calibration && calibration.radiusMm >= 5 && calibration.radiusMm <= 150) {
    const suggested = Math.round(calibration.radiusMm * 10) / 10;
    // Flights of the same pod agree to about 0.2 mm, so a smaller gap is not worth a button.
    if (Math.abs(suggested - ui.radiusMm) < (flight?.found ? 0.25 : 0.05)) {
      radius.append(el("span", { class: "note", text: `Matches this capture's ${checkedOn}.` }));
    } else {
      radius.append(el("button", {
        type: "button", class: "quiet", "data-action": "use-radius", text: `Use ${fmt(suggested, 1)} mm`,
        onclick: () => setRadius(suggested),
      }), el("span", { class: "note", text: `This capture's ${checkedOn} suggests ${fmt(suggested, 1)} mm `
        + `(${fmt(calibration.samples)} samples the gyro could read).` }));
    }
  }
  radius.append(el("p", { class: "radius-note", text: "The spin estimate assumes the disc's centre is not being pushed. "
    + "It holds in flight and in a steady spin, and reads high during the throw itself and at landing." }));

  const hasSpeed = flight?.found && flight.releaseSpeedMps !== null;
  const charts = el("div", { class: "charts" }, hasSpeed ? el("div") : null, el("div"), el("div"), el("div"));
  const table = el("details", { class: "data-details", ontoggle: (event) => {
    if (event.target.open && !event.target.querySelector("table")) event.target.append(dataTable(record));
  } }, el("summary", { text: "Data table" }),
  record.summaryRaw ? el("p", { class: "note", text: `Pod summary: ${record.summaryRaw}` }) : null);

  // replaceChildren would print a missing block as the word "null".
  main.replaceChildren(...[el("div", { class: "throw-head" }, label, actions),
    el("p", { class: "throw-meta", text: meta }), flightBlock, triggerWarning, flightNote, anglesBlock, stats, radius, charts, table]
    .filter((part) => part != null));

  const { series } = result;
  const group = chartGroup();
  const [spinBox, accelBox, gyroBox] = [...charts.children].slice(-3);
  if (hasSpeed) {
    lineChart(charts.firstElementChild, {
      title: "Speed through the flight, estimated", unit: "mph", x: series.t, group,
      series: [{
        name: "From air drag", color: "var(--series-1)",
        values: flight.speedMps.map((value) => (value === null ? null : value * 2.23694)),
      }],
    });
  }
  lineChart(spinBox, {
    title: "Spin", unit: "RPM", x: series.t, group,
    series: [
      { name: "Gyro", color: "var(--series-1)", values: series.gyroRpm },
      { name: "Estimated from acceleration", color: "var(--series-2)", values: series.estRpm },
    ],
    marks: [{ y: GYRO_LIMIT_RPM, label: "Gyro limit, 317 RPM" }],
  });
  lineChart(accelBox, {
    title: "Acceleration at the sensor", unit: "g", x: series.t, group,
    series: [
      { name: "High-g sensor", color: "var(--series-1)", values: series.accelG },
      ...(series.imuG ? [{ name: "IMU, clips at 16 g per axis", color: "var(--series-2)", values: series.imuG }] : []),
    ],
  });
  lineChart(gyroBox, {
    title: "Gyro X and Y", unit: "rad/s", x: series.t, group,
    series: [
      { name: "X", color: "var(--series-1)", values: series.gx },
      { name: "Y", color: "var(--series-2)", values: series.gy },
    ],
  });
}

function setHandedness(value) {
  ui.handedness = value === "left" ? "left" : "right";
  saveHandedness(ui.handedness);
  renderThrow();
  renderHistory();
}

function setRadius(value) {
  if (!(value >= 5 && value <= 150)) return;
  ui.radiusMm = Math.round(value * 10) / 10;
  saveRadius(ui.radiusMm);
  renderThrow();
  renderHistory();
}

function dataTable(record) {
  const [header, ...rows] = record.csv.trim().split("\n");
  const head = el("tr", {}, ...header.split(",").map((name) => el("th", { scope: "col", text: name })));
  const body = rows.map((row) => el("tr", {}, ...row.split(",").map((cell) => el("td", { text: cell === "" ? "none" : cell }))));
  return el("div", { class: "table-wrap", tabindex: "0" }, el("table", {}, el("thead", {}, head), el("tbody", {}, ...body)));
}

// Start ------------------------------------------------------------------------------------
let lastState = { ...client.state };
client.on("change", () => {
  if (client.state.pod !== "READY") {
    ui.confirmDiscard = false;
    ui.failure = null;
  }
  // A new attempt may fail the same way as the last one, and must say so again.
  if (client.state.link === "connecting" && lastState.link !== "connecting") diag.startAttempt();
  for (const change of stateChanges(lastState, client.state)) say("state", change);
  lastState = { ...client.state };
  syncLive();
  syncVitals();
  renderConsoleStatus();
  renderPod();
  renderTools();
  saveLiveThrow();
});
client.on("log", appendLog);
client.on("log", ({ dir, text }) => say({ tx: "send", rx: "recv", info: "note" }[dir], text));

$("#link-disconnect").addEventListener("click", () => client.disconnect());
$("#find-open").addEventListener("click", openFind);
$("#log-copy").addEventListener("click", async (event) => {
  const text = [...$("#log").children].map((item) => item.textContent).join("\n");
  try {
    await copyText(text);
    event.target.textContent = "Copied";
  } catch {
    event.target.textContent = "Copy not allowed here";
  }
  setTimeout(() => {
    event.target.textContent = "Copy log";
  }, 1500);
});
$("#import-file").addEventListener("change", async (event) => {
  const [file] = event.target.files;
  if (file) await importText(await file.text(), file.name);
  event.target.value = "";
});
$("#import-go").addEventListener("click", () => importText($("#import-text").value));

startConsole();       // first, so it can report anything that goes wrong below
renderConsoleStatus();
await store.open();
say("check", store.persistent
  ? "Saved throws: kept in this browser between visits."
  : "Saved throws: this browser is not keeping them between visits.");
await loadHistory();
renderPod();
renderTools();
renderThrow();
// The pod served this page, so there is no list to choose from: connect straight away.
if (WIFI) connect(newWifi());
