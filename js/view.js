// Decides what the pod panel says and which buttons it shows, from the
// client's state. Pure: no DOM, so the rules can be tested directly.

import { MIN_TUNING_THROWS } from "./flight.js";

const number = (value, digits = 0) =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const POD_WORDS = {
  IDLE: "idle", ARMED: "armed and waiting for a throw", RECORDING: "recording",
  READY: "holding a capture", SENSOR_ERROR: "reporting a sensor error", UNKNOWN: "in an unknown state",
};

const SECONDS = { 5: "five", 10: "ten" };

function summaryFacts(summary) {
  return [
    { label: "Samples", value: number(summary.samples) },
    { label: "Peak acceleration during capture", value: `${number(summary.peakG, 1)} g` },
    {
      label: "Gyro spin",
      value: summary.nearLimit ? "Spin exceeded reliable range" : `${number(summary.peakAbsRpm, 0)} RPM peak`,
    },
    ...(summary.rateHz ? [{ label: "Sample rate", value: `${number(summary.rateHz, 1)} per second` }] : []),
    { label: "Longest gap", value: `${number(summary.maxGapMs, 1)} ms` },
  ];
}

/** Returns { tone, title, detail, facts, progress, primary, secondary }. */
export function podView({
  state, sim, bluetooth, wifi = false, usb = false, via = null, confirmDiscard, failure, choosing = false, live = false, angles = false,
}) {
  const view = { tone: "offline", title: "", detail: "", facts: [], progress: null, primary: null, secondary: [] };

  if (state.link === "disconnected" || state.link === "connecting") {
    view.title = state.link === "connecting" ? "Connecting" : "Not connected";
    if (state.link === "connecting") {
      // choosing: the browser's list is open and nothing is picked yet. "usb" for its list of ports.
      view.detail = choosing === "usb"
        ? "Choose the pod in the browser's list of USB ports. It is listed as a Feather ESP32-S3 or a CircuitPython port."
        : choosing
          ? "Choose DGT-1 in the browser's Bluetooth list."
          : "Opening the link to the pod. This can take a few seconds.";
      view.secondary.push({ id: "disconnect", label: "Stop" });
      return view;
    }
    if (wifi) {
      // The pod served this page itself, so it is reached at the page's own address.
      view.detail = "This page comes from the pod, over its Wi-Fi network. Keep this device on that network. "
        + "Saved throws stay on this device either way.";
      view.primary = { id: "connect-wifi", label: "Connect to DGT-1" };
      view.secondary.push({ id: "connect-sim", label: "Use simulated pod" });
    } else if (bluetooth) {
      view.detail = "Power the pod, keep it close, then connect. Saved throws stay on this device either way.";
      view.primary = { id: "connect-ble", label: "Connect to DGT-1" };
      if (usb) {
        // usb: this browser can reach a pod's serial port, the backup for a pod on Wi-Fi firmware.
        view.detail += " A pod with Wi-Fi firmware can be plugged in and reached over USB instead.";
        view.secondary.push({ id: "connect-usb", label: "Connect over USB" });
      }
      view.secondary.push({ id: "connect-sim", label: "Use simulated pod" });
    } else if (usb) {
      view.detail = "This browser can't use Bluetooth, but it can reach a pod on a USB cable (Wi-Fi firmware 2.1 or later). "
        + "Plug the pod in, then connect. Saved throws stay on this device either way.";
      view.primary = { id: "connect-usb", label: "Connect over USB" };
      view.secondary.push({ id: "connect-sim", label: "Use simulated pod" });
    } else {
      view.detail = "This browser can't use Bluetooth. Open this page in Chrome or Edge on a computer, "
        + "or Chrome on Android, over HTTPS or localhost. The simulated pod and saved throws work here.";
      view.primary = { id: "connect-sim", label: "Use simulated pod" };
    }
    return view;
  }

  if (state.link === "reconnecting") {
    view.tone = "warning";
    view.title = "Out of range. Reconnecting";
    view.detail = `The pod was last ${POD_WORDS[state.pod]}. It keeps going on its own, `
      + "and this page will pick it up again when it is back in range.";
    if (via === "usb") {
      // via: the kind of link in use. A cable has no range to be out of.
      view.title = "USB link lost. Reconnecting";
      view.detail = `The pod was last ${POD_WORDS[state.pod]}. Check the USB cable at both ends. `
        + "This page will pick the pod up again when its port is back.";
    }
    if (wifi && !sim) {
      // A phone drops a network with no internet by itself, which looks the same from here.
      view.detail += " If it does not, check that this device is still on the pod's Wi-Fi network.";
    }
    if (sim) view.secondary.push({ id: "sim-in-range", label: "Bring simulated pod back in range" });
    view.secondary.push({ id: "disconnect", label: "Stop" });
    return view;
  }

  switch (state.pod) {
    case "IDLE":
      view.tone = "idle";
      view.title = "Idle";
      view.detail = state.notice || "Keep the disc still, then arm it.";
      view.primary = { id: "arm", label: "Arm" };
      break;
    case "ARMED":
      view.tone = "armed";
      view.title = "Armed. Ready to throw";
      view.detail = "Recording starts when the pod feels the throw, and carries on if this device goes out of range.";
      // live: this page is reading the rows as they are recorded (firmware 2.2).
      if (live) view.detail += " Live numbers are on: they only show while this device is in Wi-Fi reach of the disc.";
      // angles: the pod is keeping the fast recording, which has to reach back to a still disc.
      if (angles) view.detail += " Angles are on: hold the disc still for a moment, then throw within about five seconds.";
      if (sim) {
        view.secondary.push({ id: "sim-throw", label: "Simulate a throw" }, { id: "sim-handspin", label: "Simulate a hand spin" });
      }
      view.secondary.push({ id: "cancel", label: "Cancel" });
      break;
    case "RECORDING": {
      view.tone = "recording";
      view.title = "Recording";
      // Firmware 1.1 reports its window in INFO; firmware 1.0 records for five seconds.
      const seconds = state.info?.windowS ?? (state.firmware === "1.0" ? 5 : null);
      view.detail = "The pod is busy capturing and answers nothing until it finishes"
        + (seconds ? `, about ${SECONDS[seconds] ?? seconds} seconds.` : ".");
      if (live) {
        view.detail = "The pod is recording. Live numbers show below, and the throw is saved by itself when the recording ends.";
      }
      break;
    }
    case "READY":
      view.facts = state.summary ? summaryFacts(state.summary) : [];
      if (state.download) {
        view.tone = "ready";
        view.title = "Downloading";
        view.detail = "Keep the pod in range until the download finishes.";
        view.progress = state.download;
      } else if (confirmDiscard) {
        view.tone = "warning";
        view.title = "Discard this throw?";
        view.detail = "It has not been saved. Arming erases it from the pod, and it cannot be recovered.";
        view.primary = { id: "discard-confirm", label: "Discard and arm" };
        view.secondary.push({ id: "discard-keep", label: "Keep it" });
      } else if (state.saved) {
        view.facts = [];
        view.tone = "saved";
        view.title = "Saved";
        view.detail = "This throw is in your history. The pod can take the next one.";
        view.primary = { id: "arm", label: "Arm next throw" };
      } else {
        view.tone = failure ? "warning" : "ready";
        view.title = failure ? "Download failed" : "Throw captured";
        view.detail = failure
          ? `${failure} Nothing was saved. The throw is still on the pod.`
          : "The pod holds one throw. Download it before arming again.";
        if (state.summary?.partial) view.detail += " This recording was cut short by a sensor error.";
        view.primary = { id: "download", label: failure ? "Retry download" : "Download and save" };
        view.secondary.push({ id: "discard", label: "Discard and arm" });
      }
      break;
    case "SENSOR_ERROR":
      view.tone = "error";
      view.title = "Sensor error";
      view.detail = `${state.notice || "A sensor read failed."} Check both sensor cables with the power off, then arm again.`;
      view.primary = { id: "arm", label: "Arm again" };
      break;
    default:
      if (state.error) {
        view.tone = "warning";
        view.title = "The pod is not answering";
        view.detail = `${state.error} The link is up and this page keeps asking. `
          + "Try again now, or disconnect and restart the pod.";
        view.primary = { id: "check", label: "Try again" };
        view.secondary.push({ id: "disconnect", label: "Disconnect" });
      } else {
        view.tone = "idle";
        view.title = "Checking the pod";
        view.detail = "Waiting for the pod to answer.";
      }
      break;
  }
  return view;
}

// Throw page -------------------------------------------------------------------------------

const whole = (value) => Math.round(value).toLocaleString("en-US");
const FEET_PER_M = 1 / 0.3048;
const MPH_PER_MPS = 2.23694;
const KMH_PER_MPS = 3.6;
const GYRO_LIMIT_RPM = 317;
const TYPE = {
  backhand: { value: "Backhand", small: "from the way it spins" },
  forehand: { value: "Forehand", small: "from the way it spins" },
  overhand: { value: "Overhead", small: "the disc flew upside down" },
};

// A putt or other gentle throw, as flight.js marks it: too soft a push for the
// full-throw rule, and too slow for the air-drag method to give a speed.
const PUTT = "Putt";
const NOT_ESTIMATED = { value: "Not estimated", small: "a putt is too gentle for the air-drag method" };
const typeOf = (flight) => (flight.gentle
  ? { value: PUTT, small: `a gentle throw with ${flight.type} spin` }
  : TYPE[flight.type]);

const FACE = { up: "right side up", down: "upside down", edge: "on its edge" };

// Wobble as the tilt it amounts to, and how long it lasted.
function wobbleStat(flight) {
  const { releaseDeg, settleS } = flight.wobble;
  let value = "Not read";
  if (releaseDeg !== null) value = releaseDeg < 1 ? "Under 1°" : `${whole(releaseDeg)}°`;
  let small;
  if (settleS === null) small = flight.complete ? "wobbled for the whole flight" : "had not settled when the recording ended";
  else small = settleS <= 0.2 ? "clean off the hand" : `settled after ${settleS.toFixed(1)} s`;
  return { name: "Wobble at release", value, small };
}

function landingStat(landing) {
  return {
    name: "Landing",
    value: `${landing.peakG.toFixed(1)} g`,
    small: landing.restS === null ? "still moving when the recording ended"
      : `came to rest ${FACE[landing.face]} after ${landing.restS.toFixed(1)} s`,
  };
}

/** The flight numbers on the throw page, from flight.js's result: a list of
 *  { name, value, small }. Everything here is an estimate from the sensor, and
 *  a recording that ended early only gives lower bounds. */
export function flightStats(flight) {
  if (!flight.found) {
    return [{ name: "Throw", value: "None found", small: "this recording holds no release followed by a flight" }];
  }
  const cutShort = "the recording ended before the landing";
  let distance;
  if (flight.gentle) {
    distance = NOT_ESTIMATED;
  } else if (flight.distanceM === null) {
    distance = { value: "Too short to estimate", small: "the flight was under a second" };
  } else {
    const feet = `${whole(flight.distanceM * FEET_PER_M)} ft`;
    distance = flight.complete
      ? { value: feet, small: `${whole(flight.distanceM)} m through the air, from air drag` }
      : { value: `At least ${feet}`, small: cutShort };
  }
  let speed = NOT_ESTIMATED;
  if (!flight.gentle) {
    speed = flight.releaseSpeedMps === null
      ? { value: "Too short to estimate", small: "the flight was under a second" }
      : {
        value: `${whole(flight.releaseSpeedMps * MPH_PER_MPS)} mph`,
        small: `${whole(flight.releaseSpeedMps * KMH_PER_MPS)} km/h, estimated from air drag`,
      };
  }
  // The gyro stops at 317 RPM. A full throw's figure comes from the high-g
  // sensor, which does not. A putt never gets that fast, so the gyro reads it.
  let spinNote = flight.spinLandRpm === null ? "from the high-g sensor" : `${whole(flight.spinLandRpm)} RPM at landing`;
  if (flight.gentle) spinNote = `${whole(flight.spinLandRpm)} RPM at the first knock, read by the gyro`;
  else if (flight.spinReleaseRpm > GYRO_LIMIT_RPM) spinNote += ", no gyro limit";
  const seconds = `${flight.flightS.toFixed(2)} s`;
  return [
    { name: "Throw type", ...typeOf(flight) },
    { name: "Estimated distance", ...distance },
    { name: "Speed at release", ...speed },
    {
      name: "Spin at release",
      value: flight.spinReleaseRpm === null ? "Not read" : `${whole(flight.spinReleaseRpm)} RPM`,
      small: spinNote,
    },
    flight.complete
      ? { name: "Time in air", value: seconds, small: flight.gentle ? "release to the first knock" : "release to landing" }
      : { name: "Time in air", value: `Over ${seconds}`, small: cutShort },
    wobbleStat(flight),
    ...(flight.landing ? [landingStat(flight.landing)] : []),
  ];
}

// Angles at release (test) -----------------------------------------------------------
const NO_ANGLES = {
  "no-data": "No angles: the fast recording is empty.",
  "no-throw": "No throw was found in the fast recording, so there are no angles.",
  "no-release": "No angles: the fast recording ended before the disc had left the hand.",
  "no-still": "No angles: the disc was never held still before this throw, or the fast recording did not reach back "
    + "that far. Hold the disc still for a moment, then throw within about five seconds.",
};
const LONG_GAP_MS = 5000;

// An angle to one decimal with the side it leans to; no side when it rounds to nothing.
function sided(degrees, positive, negative, neither) {
  const shown = Math.abs(degrees).toFixed(1);
  if (shown === "0.0") return `0.0°, ${neither}`;
  return `${shown}° ${degrees > 0 ? positive : negative}`;
}

/** The angles block on the throw page: { title, items: [{ name, value, small }],
 *  notes, reason }, or null for a throw that came with no fast recording.
 *  result: what attitude.js's releaseAngles made of the throw's fast recording.
 *  error: why the fast recording did not arrive, when it was asked for.
 *  meta: what a real pod said about its fast recording (fast-wire.js), if it is one. */
export function angleStats({ result, error = null, meta = null }) {
  const title = "Angles at release (test)";
  if (!result) {
    if (!error) return null;
    return { title, items: [], notes: [], reason: `No angles: the fast recording did not arrive with this throw. ${error}` };
  }
  if (!result.ok) return { title, items: [], notes: [], reason: NO_ANGLES[result.reason] ?? "No angles could be worked out." };
  const notes = [];
  if (result.stillGrade === "loose") {
    notes.push("The disc was only held loosely still before this throw, so expect a degree or so more error.");
  }
  if (result.sinceStillMs > LONG_GAP_MS) {
    notes.push(`The throw came ${(result.sinceStillMs / 1000).toFixed(1)} s after the disc was last held still. `
      + "Past about five seconds the angles drift by more than a degree.");
  }
  const lost = meta ? meta.imuLost + meta.highLost : 0;
  if (lost || meta?.restarted) {
    notes.push("The pod lost readings during this fast recording"
      + (lost ? ` (a sensor's memory overflowed ${lost === 1 ? "once" : `${lost} times`})` : "")
      + ", so these angles may be off.");
  }
  notes.push("Test build. These come from the fast recording, and have been checked on made-up throws only, not against video.");
  if (meta) {
    notes.push(`Fast recording: ${meta.lengthS.toFixed(1)} s, the IMU at ${whole(meta.imuHz)} readings a second and the high-g `
      + `sensor at ${whole(meta.highHz)}${meta.quickBus ? "" : ", on the slower sensor bus"}.`);
  }
  return {
    title,
    items: [
      { name: "Hyzer angle", value: sided(result.hyzerDeg, "hyzer", "anhyzer", "flat"), small: "side-to-side tilt against level" },
      { name: "Nose angle", value: sided(result.noseDeg, "nose up", "nose down", "level"), small: "front-to-back tilt against the flight path" },
      { name: "Launch angle", value: sided(result.launchDeg, "upward", "downward", "level"), small: "the flight path against level" },
      {
        name: "Speed, measured",
        value: `${whole(result.speedMps * MPH_PER_MPS)} mph`,
        small: `${whole(result.speedMps * KMH_PER_MPS)} km/h, from the push of the throw`,
      },
    ],
    notes,
    reason: null,
  };
}

/** One line for the diagnostics console after a simulated throw with angles:
 *  what the throw was made with, which a real pod could not know. */
export function truthLine({ hyzerDeg, noseDeg, launchDeg, speedMps }) {
  return `The simulated throw was made with ${sided(hyzerDeg, "hyzer", "anhyzer", "flat")}, `
    + `${sided(noseDeg, "nose up", "nose down", "level")}, ${sided(launchDeg, "upward", "downward", "level")} launch, `
    + `at ${whole(speedMps * MPH_PER_MPS)} mph. The angles above should read within about a degree of that.`;
}

/** The live card: what can be said while the throw is still being recorded.
 *  pod: the pod's state as the live rows give it. flight: flight.js's reading
 *  of the rows so far, or null before any rows. Returns { title, note, rows }
 *  with rows of { name, value }. Nothing is claimed before it can be read:
 *  type and spin need half a second of flight, speed and distance 0.8 s. */
export function liveStats({ pod, flight }) {
  if (!flight?.found) {
    if (pod === "ARMED") {
      return { title: "Waiting for the throw", note: "The numbers show here while the disc is in the air.", rows: [] };
    }
    if (pod === "RECORDING") return { title: "Recording", note: "Reading the throw.", rows: [] };
    return { title: "Recording ended", note: "No throw was found in the live rows.", rows: [] };
  }
  const recording = pod === "RECORDING";
  let pending = recording ? "Working it out" : "Too short to estimate";
  if (flight.gentle) pending = NOT_ESTIMATED.value;
  let time = `${flight.flightS.toFixed(2)} s`;
  let distance = flight.distanceM === null ? pending : `${whole(flight.distanceM * FEET_PER_M)} ft`;
  if (!flight.complete) {
    time = recording ? `${flight.flightS.toFixed(1)} s so far` : `Over ${time}`;
    if (flight.distanceM !== null) distance = recording ? `${distance} so far` : `At least ${distance}`;
  }
  return {
    title: flight.complete ? "Landed" : recording ? "In the air" : "Recording ended in flight",
    note: flight.gentle
      ? "A putt is too gentle for the air-drag method, so it has no speed or distance. The charts start at the release."
      : "Speed and distance are estimates from air drag, from the rows so far. The charts start at the release.",
    rows: [
      { name: "Throw type", value: typeOf(flight).value },
      { name: "Spin at release", value: flight.spinReleaseRpm === null ? "Not read" : `${whole(flight.spinReleaseRpm)} RPM` },
      {
        name: "Speed at release",
        value: flight.releaseSpeedMps === null ? pending : `${whole(flight.releaseSpeedMps * MPH_PER_MPS)} mph`,
      },
      { name: "Time in air", value: time },
      { name: "Distance", value: distance },
    ],
  };
}

/** The live charts: speed and spin against seconds since the release, drawn
 *  as the rows arrive. rows: the rows so far. flight: flight.js's reading of
 *  them. Null until a throw has been read. Returns { x, seconds, speed, spin }:
 *  `x` has one time for each row of the flight so far, `seconds` is how far the
 *  time axis runs, and each chart is { values, top }, one value per time and the
 *  height its scale should at least reach. The frame is set from the release
 *  figures and only widens a whole second at a time, so the lines grow across
 *  it instead of being squeezed and stretched as rows arrive. */
export function liveCharts({ rows, flight }) {
  if (!flight?.found) return null;
  const x = [];
  const speed = [];
  const spin = [];
  rows.forEach((row, i) => {
    const seconds = row.t / 1000;
    if (seconds < flight.releaseS || seconds > flight.landS) return;
    x.push(seconds - flight.releaseS);
    // While the disc is in the air the line stops at the last reading: the
    // rows after it only repeat that reading until the next one can be taken.
    const carried = !flight.complete && flight.speedToS !== null && seconds > flight.speedToS + 1e-9;
    speed.push(flight.speedMps[i] === null || carried ? null : flight.speedMps[i] * MPH_PER_MPS);
    spin.push(flight.spinRpm[i]);
  });
  return {
    x,
    seconds: Math.max(3, Math.ceil(flight.flightS + 0.25)),
    // Speed is highest at its first reading. Until there is one, a scale that suits most throws.
    speed: { values: speed, top: flight.releaseSpeedMps === null ? 40 : flight.releaseSpeedMps * MPH_PER_MPS },
    // Spin gets a tenth of headroom: just off the hand it can read above the release figure.
    spin: { values: spin, top: flight.spinReleaseRpm === null ? 400 : 1.1 * flight.spinReleaseRpm },
  };
}

/** One line for the diagnostics console when a live throw ends: how many
 *  requests for rows the pod answered, and how long after the release each
 *  number first showed (null if it never did). */
export function liveSummary({ answers, misses, typeAfterS, speedAfterS }) {
  if (!answers) return `Live: the pod answered none of ${misses} requests.`;
  const counts = `Live: ${answers} answers, ${misses} missed.`;
  if (typeAfterS === null) return `${counts} No throw was found in the live rows.`;
  const type = `Type and spin showed ${typeAfterS.toFixed(1)} s after release`;
  return speedAfterS === null
    ? `${counts} ${type}; speed did not show.`
    : `${counts} ${type}, speed ${speedAfterS.toFixed(1)} s after.`;
}

/** The battery in the header, from the pod's vitals, or null when the pod gave
 *  no battery reading: `percent` fills the icon, `text` sits beside it, `label`
 *  is what a screen reader says, and `detail` (the volts) shows on hover. The
 *  gauge can read a little over 100% on a full battery and under 0% on a flat one. */
export function batteryView(vitals) {
  if (!vitals || vitals.batPct === null) return null;
  const percent = Math.round(Math.min(100, Math.max(0, vitals.batPct)));
  const low = percent < 15;
  return {
    percent,
    text: `${percent}%`,
    low,
    label: low ? `Battery low, ${percent}%` : `Battery ${percent}%`,
    detail: vitals.batV === null ? "" : `${vitals.batV.toFixed(2)} V`,
  };
}

/** The console line left when the finder closes. With the distances walked,
 *  it is the record of how signal strength falls with distance. */
export function findSummary({ answers, misses, weakest, strongest }) {
  if (!answers) return `Finder: the pod answered none of ${misses} requests.`;
  const counts = `Finder: ${answers} answers, ${misses} missed.`;
  return weakest === null
    ? `${counts} The pod gave no signal strength.`
    : `${counts} Signal from ${weakest} dBm to ${strongest} dBm.`;
}

const FIND_TITLE = { closer: "Getting closer", further: "Getting further", steady: "About the same" };

/** The finder's meter. reading: the signal track's { rssi, closeness, trend }
 *  or null. misses: requests in a row the pod has not answered. answered:
 *  whether the pod has answered at all. Returns { title, detail, closeness,
 *  signal }, with closeness null when there is nothing to put on the bar. */
export function findView({ reading, misses, answered }) {
  if (misses >= 3) {
    return {
      title: "Out of reach", closeness: null, signal: "",
      detail: "The pod is not answering. Walk towards where the disc went: the meter starts when this device is back on the pod's Wi-Fi.",
    };
  }
  if (!reading) {
    return answered
      ? {
        title: "No signal reading", closeness: null, signal: "",
        detail: "The pod answered, but could not say how strongly it hears this phone.",
      }
      : { title: "Listening for the pod", closeness: null, signal: "", detail: "Asking the pod how strongly it hears this phone." };
  }
  return {
    title: FIND_TITLE[reading.trend] ?? "Signal found",
    closeness: reading.closeness,
    signal: `${Math.round(reading.rssi)} dBm`,
    detail: "Higher is closer. It is a signal strength, not a distance, and it cannot tell which way: walk, and follow the number up.",
  };
}

/** What the throw page says beside the measured-distance box. */
export function measuredNote({ estimateM, measuredFt, gentle = false }) {
  if (gentle) return "A putt has no distance estimate to check, so a distance typed here is only kept with the throw.";
  if (measuredFt === null || measuredFt === undefined) return "Type the tape or GPS distance to check the estimate and tune it.";
  if (estimateM === null) return "";
  const gap = Math.round(estimateM * FEET_PER_M - measuredFt);
  if (gap === 0) return "The estimate matches.";
  return `The estimate is ${whole(Math.abs(gap))} ft ${gap < 0 ? "short" : "over"}.`;
}

/** Whether distance and speed are using the page's own tuning. `measured` is
 *  how many saved throws have a measured distance the tuning can use. */
export function tuningNote({ measured, tuned }) {
  if (tuned) return `Distance and speed are tuned to ${measured} measured throws.`;
  return `Distance and speed use the built-in constant. They tune themselves once ${MIN_TUNING_THROWS} throws have a measured distance `
    + `(${measured || "none"} so far).`;
}

/** One line for a throw in the saved-throws list. */
export function historyLine(flight) {
  if (!flight.found) return "No throw found";
  const parts = [typeOf(flight).value];
  if (flight.distanceM !== null) {
    const feet = `${whole(flight.distanceM * FEET_PER_M)} ft`;
    parts.push(flight.complete ? feet : `at least ${feet}`);
  }
  if (flight.releaseSpeedMps !== null) parts.push(`${whole(flight.releaseSpeedMps * MPH_PER_MPS)} mph`);
  return parts.join(", ");
}

/** A warning when the throw came long after the recording started: the pod
 *  was set off by something else, and a later throw could be cut off or missed. */
export function triggerNote(flight) {
  if (!flight.found || flight.releaseS < 1) return null;
  return `The recording started ${flight.releaseS.toFixed(1)} s before the throw, so something set the pod off early.`;
}
