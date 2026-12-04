// A simulated DGT-1 pod. It speaks the same text protocol as the firmware, in
// pieces of at most 20 bytes, so every screen can be used and tested without
// the disc. Nothing here touches Bluetooth or Wi-Fi.

import { HEADER_9, HEADER_12, parseRow } from "./protocol.js";
import { G, DEFAULT_OFFSET_G } from "./metrics.js";
import { makeFastThrow } from "./fast-sim.js";

const RPM_PER_RAD_S = 30 / Math.PI;
const WARN_RAD_S = (1900 * Math.PI) / 180;       // firmware flags the gyro here (316.7 RPM)
const GYRO_FULL_SCALE = 40.0288;                 // the raw gyro reading stops here (2,294 dps, 382 RPM)

const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

// Small repeatable noise source so simulated captures look like sensor data.
function noiseSource(seed) {
  let state = seed >>> 0;
  return (amplitude) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 4294967296 - 0.5) * 2 * amplitude;
  };
}

// True motion of the disc at time t (seconds from the trigger).
function motion(kind, t) {
  if (kind === "handspin") {
    // Spun flat on a table by hand: quick ramp to 240 RPM, then friction.
    let rpm = 0;
    if (t >= -0.08 && t < 0.1333) rpm = (t + 0.08) * 1125;
    else if (t >= 0.1333) rpm = 240 * Math.exp(-(t - 0.1333) / 1.8);
    return { rpm: rpm < 3 ? 0 : rpm, push: 0, wobble: 0, lift: 1, impact: 0, drag: 0, turned: 0 };
  }
  // A backhand throw: pull, release at 0.12 s, about 3.5 s of flight, landing.
  const release = 0.12;
  const landing = 3.6;
  if (t < 0) return { rpm: t > -0.05 ? (t + 0.05) * 1800 : 0, push: 0, wobble: 0, lift: 1, impact: 0, drag: 0, turned: 0 };
  if (t < release) {
    const phase = t / release;
    return { rpm: 90 + 1060 * phase, push: 22 * Math.sin(Math.PI * phase), wobble: 0, lift: 1, impact: 0, drag: 0, turned: 0 };
  }
  if (t < landing) {
    const flight = t - release;
    return {
      rpm: 1150 * Math.exp(-flight / 14), push: 0, wobble: 1.2 * Math.exp(-flight / 0.8), lift: 0.9, impact: 0,
      // Air drag fades as the disc slows. `turned` is how far the disc has
      // turned since release, in radians: drag stays put while the sensor turns.
      drag: 0.75 * Math.exp(-flight / 1.6),
      turned: (1150 / RPM_PER_RAD_S) * 14 * (1 - Math.exp(-flight / 14)),
    };
  }
  const after = t - landing;
  const atLanding = 1150 * Math.exp(-(landing - release) / 14);
  return {
    rpm: after < 0.25 ? atLanding * (1 - after / 0.25) : 0,
    push: 0, wobble: 0, lift: 1, drag: 0, turned: 0,
    impact: after < 0.005 ? 1 : after < 0.015 ? 0.5 : 0,
  };
}

/** The angles the simulated pod's throws are made with, one set after another:
 *  hyzer, anhyzer and flat; nose up and down. They are the right answers that
 *  the page's angle numbers can be held against. */
export const SIM_ANGLES = [
  { hyzerDeg: 12, noseDeg: -2, launchDeg: 8 },
  { hyzerDeg: 0, noseDeg: 1, launchDeg: 5 },
  { hyzerDeg: -8, noseDeg: 3, launchDeg: 10 },
  { hyzerDeg: 20, noseDeg: -4, launchDeg: 3 },
];

// The real sensors' faults, as the angle maths' own tests use them: the gyro's
// and the IMU accelerometer's ceilings, the pod's resting offsets, step sizes
// and noise. Speed and spin are the ones the page reads from simulateCapture's
// throw, so the two recordings of one throw agree.
const FAST_THROW = {
  speedMps: 21.7, spinRpm: 1200,
  gyroClipDps: 2294, imuAccelClipG: 16, quantize: true, noise: 1,
  highBiasG: [DEFAULT_OFFSET_G.ax, DEFAULT_OFFSET_G.ay, DEFAULT_OFFSET_G.az], gyroBiasDps: [0.6, -5.9, -0.3],
};

/** The fast recording a pod would hold after a capture: { imu, high, truth }.
 *  A throw is the nth made-up throw with known angles. A hand spin is a disc
 *  lying flat that never leaves the table, so the maths finds no throw in it. */
export function simulateFast(kind, n) {
  if (kind === "throw") {
    return makeFastThrow({ ...FAST_THROW, ...SIM_ANGLES[(n - 1) % SIM_ANGLES.length], seed: n });
  }
  const noise = noiseSource(n);
  const imu = { t: [], gx: [], gy: [], gz: [], ax: [], ay: [], az: [] };
  const high = { t: [], x: [], y: [], z: [] };
  for (let j = 0; j < 800; j += 1) {
    imu.t.push(j * 2.5);
    for (const key of ["gx", "gy", "gz"]) imu[key].push(noise(0.002));
    imu.ax.push(noise(0.002));
    imu.ay.push(noise(0.002));
    imu.az.push(-1 + noise(0.002));
    high.t.push(j * 2.5);
    high.x.push(DEFAULT_OFFSET_G.ax + noise(0.05));
    high.y.push(DEFAULT_OFFSET_G.ay + noise(0.05));
    high.z.push(DEFAULT_OFFSET_G.az - 1 + noise(0.05));
  }
  return { imu, high, truth: null };
}

/** Builds the CSV rows and READY summary a pod would hold after a capture. */
export function simulateCapture(kind, { windowMs, columns, trueRadiusMm, seed = 1 }) {
  const noise = noiseSource(seed);
  const radiusM = trueRadiusMm / 1000;
  const rows = [];
  let peakG = 0;
  let peakRpm = 0;
  let limited = false;
  for (let ms = -300; ms <= windowMs; ms += 10) {
    const t = ms / 1000;
    const { rpm, push, wobble, lift, impact, drag, turned } = motion(kind, t);
    const spin = rpm / RPM_PER_RAD_S;
    const pull = (spin * spin * radiusM) / G;       // inward pull at the sensor, in g
    // ADXL375: +/-200 g, 0.049 g steps, with the real pod's resting offset on
    // each axis. Whatever holds the disc up, the table or the air, reads as
    // negative z on this board.
    const step = (value) => clamp(Math.round(value / 0.049) * 0.049, 200);
    const ax = step(DEFAULT_OFFSET_G.ax - 0.6 * pull + push + drag * Math.cos(turned) + 35 * impact + noise(0.03));
    const ay = step(DEFAULT_OFFSET_G.ay + 0.8 * pull - drag * Math.sin(turned) - 50 * impact + noise(0.03));
    const az = step(DEFAULT_OFFSET_G.az - lift - 60 * impact + noise(0.03));
    // LSM6DS3TR-C: the gyro's raw reading stops at 2,294 dps, the accelerometer at +/-16 g.
    const gz = clamp(spin, GYRO_FULL_SCALE) + noise(0.002);
    const gx = wobble * Math.sin(2 * Math.PI * 7 * t) + noise(0.002);
    const gy = wobble * Math.cos(2 * Math.PI * 7 * t) + noise(0.002);
    const flag = Math.abs(gz) >= WARN_RAD_S;
    const fields = [
      ms.toFixed(3), ax.toFixed(3), ay.toFixed(3), az.toFixed(3),
      gx.toFixed(4), gy.toFixed(4), gz.toFixed(4),
      flag ? "" : (gz * RPM_PER_RAD_S).toFixed(2), flag ? "1" : "0",
    ];
    if (columns === 12) {
      fields.push(
        clamp(0.02 + 0.6 * pull + push + noise(0.005), 16).toFixed(3),
        clamp(-0.01 + 0.8 * pull + noise(0.005), 16).toFixed(3),
        clamp(lift + noise(0.005), 16).toFixed(3),
      );
    }
    rows.push(fields.join(","));
    peakG = Math.max(peakG, Math.hypot(ax, ay, az));
    peakRpm = Math.max(peakRpm, Math.abs(gz) * RPM_PER_RAD_S);
    limited ||= flag;
  }
  let summary = `READY samples=${rows.length} peak_g=${peakG.toFixed(2)} `
    + `peak_abs_rpm=${limited ? "NEAR_LIMIT" : peakRpm.toFixed(1)} max_gap_ms=10.0`;
  if (columns === 12) summary += " rate_hz=100.0";
  return { rows, summary };
}

export class SimPod {
  /** firmware: "1.1"; "1.0" for the firmware in the handoff ZIP (nine columns,
   *  five-second window, no INFO/BENCH, no pushed lines, no unsaved warning);
   *  "1.0-drive" for the Drive copy of 1.0, which adds the pushed lines and
   *  the unsaved warning; "2.2" for the Wi-Fi firmware with live rows (the
   *  1.0 capture, INFO and BENCH, the unsaved warning, nothing pushed: a
   *  waiting line is the answer to the next STATUS; ARM LIVE and peek());
   *  "2.3" for the same with vitals(): battery and signal strength; or "2.5",
   *  which no pod runs yet, for the same with ARM FAST and fast(): the fast
   *  recording that the angle maths needs.
   *  speed: how many times faster than real time it runs. */
  constructor({ firmware = "1.1", speed = 1, trueRadiusMm = 31 } = {}) {
    this.kind = "sim";
    this.name = "Simulated DGT-1";
    this.firmware = firmware;
    this.speed = speed;
    this.trueRadiusMm = trueRadiusMm;
    this.connected = false;
    this.outOfRange = false;
    this.onData = () => {};
    this.onDisconnect = () => {};
    this.state = "IDLE";
    this.rows = [];
    this.summary = "";
    this.dumped = false;
    this.confirm = false;
    this.notice = null;
    this.received = [];        // every command the pod has been sent
    this.queued = [];          // commands that arrived while it was busy recording
    this.inbox = "";
    this.chain = Promise.resolve();
    this.captures = 0;
    this.arms = 0;             // goes up with every arm: the capture number a peek reports
    this.live = false;         // armed with ARM LIVE: it answers while it records
    this.keepFast = false;     // armed with FAST: it keeps the fast recording too
    this.fastHeld = null;      // the fast recording of the capture it holds: { imu, high }
    this.fastTruth = null;     // the true angles of that throw, which a real pod could not know
    this.taking = [];          // the capture being recorded, as CSV rows
    this.startedAt = 0;        // when its trigger was, on this computer's clock
    this.parsed = null;        // the same rows as numbers, once a peek has asked for them
    this.finished = Promise.resolve();   // settles when the recording under way ends
    this.batteryPct = 86;      // what its battery gauge reads
    this.distanceM = 3;        // how far the phone is from the disc, for the finder
    this.jitter = () => 4 * (Math.random() - 0.5);   // dB of scatter on each signal reading
    this.faultNextDump = null; // test hooks: "drop-row", "drop-link", "stall"
    this.mute = false;         // test hook: the pod receives but never answers
    this.connectDelayMs = 0;   // test hook: how long a connection attempt takes
  }

  get modern() {
    return this.firmware === "1.1";
  }

  /** The Wi-Fi firmware with live rows. */
  get wifi() {
    return this.firmware === "2.2" || this.firmware === "2.3" || this.firmware === "2.5";
  }

  /** Reports its battery level and how strongly it hears the phone. */
  get hasVitals() {
    return this.firmware === "2.3" || this.firmware === "2.5";
  }

  /** Can be armed with FAST, and then keeps the fast recording for the angle maths. */
  get hasFast() {
    return this.firmware === "2.5";
  }

  /** Sends lines without being asked, as Bluetooth firmware after the handoff ZIP does. */
  get pushes() {
    return this.firmware !== "1.0" && !this.wifi;
  }

  /** Warns before ARM throws away a capture that was not downloaded. */
  get warns() {
    return this.firmware !== "1.0";
  }

  /** Answers INFO and BENCH. */
  get answersInfo() {
    return this.modern || this.wifi;
  }

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms / this.speed));
  }

  // Transport interface ---------------------------------------------------------
  async connect() {
    if (this.connectDelayMs) await this.sleep(this.connectDelayMs);
    if (this.outOfRange) throw new Error("The simulated pod is out of range.");
    this.connected = true;
    this.inbox = "";
    this.flushNotice();
  }

  async disconnect() {
    if (!this.connected) return;
    this.connected = false;
    this.onDisconnect();
  }

  async write(text) {
    if (!this.connected) throw new Error("Not connected.");
    for (const char of text) {
      if (char === "\n" || char === "\r") {
        const command = this.inbox.trim().toUpperCase();
        const tooLong = this.inbox.length > 32;
        this.inbox = "";
        if (command && !tooLong) {
          this.received.push(command);
          this.chain = this.chain.then(() => this.dispatch(command));
        }
      } else {
        this.inbox += char;
      }
    }
  }

  // Controls for the demo screen and tests ----------------------------------------
  /** Starts a capture as if the armed disc had just been thrown or spun. */
  throwDisc(kind = "throw") {
    if (this.state !== "ARMED") return false;
    this.captures += 1;
    const capture = simulateCapture(kind, {
      windowMs: this.modern ? 10000 : 5000,
      columns: this.modern ? 12 : 9,
      trueRadiusMm: this.trueRadiusMm,
      seed: this.captures,
    });
    const fast = this.keepFast ? simulateFast(kind, this.captures) : null;
    this.state = "RECORDING";
    this.taking = capture.rows;
    this.parsed = null;
    this.startedAt = Date.now();
    this.finished = this.sleep(this.modern ? 10000 : 5000).then(() => {
      this.rows = capture.rows;
      this.summary = capture.summary;
      this.fastHeld = fast && { imu: fast.imu, high: fast.high };
      this.fastTruth = fast?.truth ?? null;
      this.dumped = false;
      this.confirm = false;
      this.state = "READY";
      if (this.pushes) this.notice = this.summary;
      this.flushNotice();
      const waiting = this.queued.splice(0);
      for (const command of waiting) this.chain = this.chain.then(() => this.dispatch(command));
    });
    return true;
  }

  /** Moves the pod out of Bluetooth range (true) or back in range (false). */
  setOutOfRange(out) {
    this.outOfRange = out;
    if (out && this.connected) {
      this.connected = false;
      this.inbox = "";
      this.onDisconnect();
    }
  }

  expireArm() {
    if (this.state !== "ARMED") return;
    this.state = "IDLE";
    if (this.pushes || this.wifi) this.notice = "IDLE armed timeout";
    this.flushNotice();
  }

  raiseSensorError() {
    if (this.state !== "ARMED") return;
    this.state = "SENSOR_ERROR";
    if (this.pushes || this.wifi) this.notice = "SENSOR_ERROR [Errno 5] Input/output error";
    this.flushNotice();
  }

  // Firmware behaviour --------------------------------------------------------------
  emit(line) {
    if (!this.connected) return false;
    if (this.mute) return true;
    const payload = `${line}\r\n`;
    for (let i = 0; i < payload.length; i += 20) {
      if (!this.connected) return false;
      this.onData(payload.slice(i, i + 20));
    }
    return true;
  }

  flushNotice() {
    // Wi-Fi firmware pushes nothing: its waiting line is the answer to the next STATUS.
    if (this.pushes && this.notice && this.connected && this.emit(this.notice)) this.notice = null;
  }

  /** The rows so far, as firmware 2.2 answers GET /api/peek: the state, the
   *  capture number, and at most 64 rows from row `from`. Rows are numbered
   *  from the trigger on. A pod armed without ARM LIVE answers nothing while
   *  it records, so the answer then comes when the recording ends. */
  async peek(from = 0) {
    if (!this.connected) throw new Error("Not connected.");
    if (!this.wifi) throw new Error("This pod's firmware cannot send live rows.");
    if (this.state === "RECORDING" && !this.live) await this.finished;
    if (!this.connected) throw new Error("Not connected.");
    let held = [];
    if (this.state === "RECORDING" || this.state === "READY") {
      this.parsed ??= this.taking.map((text) => parseRow(text, 9));
      const elapsedMs = this.state === "READY" ? Infinity : (Date.now() - this.startedAt) * this.speed;
      held = this.parsed.filter((row) => row.t <= elapsedMs);
    }
    const first = Math.min(Math.max(from, 0), held.length);
    return { state: this.state, capture: this.arms, first, total: held.length, rows: held.slice(first, first + 64) };
  }

  /** Battery level and signal strength, as firmware 2.3 answers GET
   *  /api/vitals. The signal falls by 20 dB for every ten times the distance,
   *  as in open air, with a little scatter. Past 45 m, or out of range, the
   *  pod cannot be heard and the request gets no answer. */
  async vitals() {
    if (!this.hasVitals) throw new Error("This pod's firmware cannot report vitals.");
    if (this.outOfRange || this.distanceM > 45) throw new Error("no answer for 1.5 seconds.");
    const rssi = Math.round(-38 - 20 * Math.log10(Math.max(this.distanceM, 0.3)) + this.jitter());
    return { batV: Math.round((3.5 + 0.007 * this.batteryPct) * 100) / 100, batPct: this.batteryPct, rssi };
  }

  /** The fast recording of the capture the pod holds: { imu, high }, each a
   *  set of equal-length lists, with times in ms, turning in rad/s and
   *  acceleration in g. Only after a capture armed with FAST. How a real pod
   *  will hand this over is not decided: this is the page's side of it. */
  async fast() {
    if (!this.connected) throw new Error("Not connected.");
    if (!this.hasFast) throw new Error("This pod's firmware cannot make a fast recording.");
    if (this.state !== "READY" || !this.fastHeld) throw new Error("The pod holds no fast recording.");
    return this.fastHeld;
  }

  refusal() {
    const commands = this.answersInfo ? "ARM STATUS DUMP CANCEL INFO BENCH" : "ARM STATUS DUMP CANCEL";
    return `State ${this.state}. Commands: ${commands}`;
  }

  async dispatch(command) {
    if (this.state === "RECORDING" && !this.live) {
      this.queued.push(command);   // the real pod reads no commands while recording, unless armed with ARM LIVE
      return;
    }
    const arming = command === "ARM" || (this.wifi && command === "ARM LIVE")
      || (this.hasFast && (command === "ARM FAST" || command === "ARM LIVE FAST"));
    if (arming && this.state !== "RECORDING") {
      if (this.warns && this.state === "READY" && !(this.dumped || this.confirm)) {
        this.confirm = true;
        this.emit("UNSAVED capture not dumped. Send ARM again to discard.");
        return;
      }
      this.notice = null;
      this.rows = [];
      this.taking = [];
      this.parsed = null;
      this.live = command.startsWith("ARM LIVE");
      this.keepFast = command.endsWith(" FAST");
      this.fastHeld = null;
      this.fastTruth = null;
      this.arms += 1;
      this.state = "ARMED";
      this.emit("ARMED");
    } else if (command === "CANCEL" && this.state === "ARMED") {
      this.state = "IDLE";
      this.emit("IDLE");
    } else if (command === "STATUS") {
      if (this.wifi && this.notice) {
        const waiting = this.notice;     // said once, as the answer to this STATUS
        this.notice = null;
        this.emit(waiting);
      } else {
        this.emit(this.state === "READY" ? this.summary : this.state);
      }
    } else if (command === "DUMP" && this.state === "READY") {
      await this.dump();
    } else if (command === "INFO" && this.answersInfo) {
      this.emit(this.wifi
        ? `DGT-1 fw=${this.firmware}.0 target_hz=100 window_s=5 pre=30 cols=9 live=1${this.hasVitals ? " vitals=1" : ""}`
          + (this.hasFast ? " fast=1" : "")
        : "DGT-1 fw=1.1 target_hz=100 window_s=10 pre=30 cols=12");
    } else if (command === "BENCH" && this.answersInfo && this.state !== "ARMED" && this.state !== "RECORDING") {
      await this.sleep(1000);
      this.emit("BENCH reads_per_s=318");
    } else {
      this.emit(this.refusal());
    }
  }

  async dump() {
    const fault = this.faultNextDump;
    this.faultNextDump = null;
    const rows = fault === "drop-row" ? this.rows.filter((_, index) => index !== 100) : this.rows;
    if (!this.emit(this.modern ? HEADER_12 : HEADER_9)) return;
    for (let i = 0; i < rows.length; i++) {
      if (i === 300 && fault === "stall") return;
      if (i === 300 && fault === "drop-link") {
        this.setOutOfRange(true);
        setTimeout(() => this.setOutOfRange(false), 30);
      }
      if (!this.emit(rows[i])) return;
      if (i % 8 === 7) await this.sleep(16);
    }
    this.dumped = this.emit("END");
  }
}
