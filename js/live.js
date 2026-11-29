// Rows read from the pod while a throw is still being recorded (firmware 2.2
// and later, over Wi-Fi). The pod answers GET /api/peek?from=N with its state
// and up to 64 of the rows it holds, as they sit in its memory. This file
// reads one answer, puts answers together, and keeps asking. No DOM.

const HEAD_BYTES = 16;   // format, state, capture number, first row, rows held, trigger time in us
const ROW_BYTES = 28;    // time in us since arming, acceleration in g (x3), gyro in rad/s (x3)
const STATES = ["IDLE", "ARMED", "RECORDING", "READY", "SENSOR_ERROR"];
const RPM_PER_RAD_S = 30 / Math.PI;
const WARN_RAD_S = (1900 * Math.PI) / 180;   // the firmware flags the gyro here, and DUMP leaves the RPM empty

/** Reads one answer to a peek: { state, capture, first, total, rows }.
 *  `capture` goes up each time the pod is armed, `first` is the number of the
 *  first row sent and `total` how many the pod holds. Rows have the shape of
 *  downloaded rows and are timed from the trigger, in ms. Throws with the
 *  reason if the bytes are not a whole answer. */
export function decodePeek(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  if (bytes.byteLength < HEAD_BYTES) throw new Error("The pod's live answer is too short to read.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = view.getUint8(0);
  if (format !== 1) throw new Error(`The pod's live answer is in format ${format}, which this page does not know.`);
  const state = STATES[view.getUint8(1)];
  if (!state) throw new Error(`The pod's live answer names state ${view.getUint8(1)}, which this page does not know.`);
  if ((bytes.byteLength - HEAD_BYTES) % ROW_BYTES) throw new Error("The pod's live answer ends with part of a row.");
  const capture = view.getUint16(2, true);
  const first = view.getUint32(4, true);
  const total = view.getUint32(8, true);
  const triggerUs = view.getUint32(12, true);
  const count = (bytes.byteLength - HEAD_BYTES) / ROW_BYTES;
  if (first + count > total) throw new Error("The pod's live answer carries more rows than it says the pod holds.");
  const rows = [];
  for (let index = 0; index < count; index++) {
    const at = HEAD_BYTES + ROW_BYTES * index;
    const gz = view.getFloat32(at + 24, true);
    const nearLimit = Math.abs(gz) >= WARN_RAD_S;
    rows.push({
      t: (view.getUint32(at, true) - triggerUs) / 1000,
      ax: view.getFloat32(at + 4, true), ay: view.getFloat32(at + 8, true), az: view.getFloat32(at + 12, true),
      gx: view.getFloat32(at + 16, true), gy: view.getFloat32(at + 20, true), gz,
      rpm: nearLimit ? null : gz * RPM_PER_RAD_S,
      nearLimit,
      imu: null,
    });
  }
  return { state, capture, first, total, rows };
}

/** The rows of one capture, put together from one answer after another. */
export class LiveCapture {
  constructor() {
    this.reset();
  }

  reset() {
    this.capture = null;     // the pod's number for the capture these rows belong to
    this.state = "UNKNOWN";
    this.total = 0;          // rows the pod said it holds
    this.rows = [];
  }

  /** The row to ask for next. */
  get next() {
    return this.rows.length;
  }

  /** True while the pod holds rows that have not arrived here yet. */
  get behind() {
    return this.rows.length < this.total;
  }

  /** Takes one answer. Returns true if the rows or the state changed. */
  add(peek) {
    let changed = false;
    if (peek.capture !== this.capture || peek.total < this.rows.length) {
      // Armed again since the last answer: the rows held here are another throw's.
      changed = this.rows.length > 0;
      this.rows = [];
      this.capture = peek.capture;
    }
    if (peek.state !== this.state) {
      this.state = peek.state;
      changed = true;
    }
    this.total = peek.total;
    // Rows that do not start where these end were asked for before the pod
    // was armed again, or have already arrived. Either way they do not fit.
    if (peek.rows.length && peek.first === this.rows.length) {
      for (const row of peek.rows) this.rows.push(row);
      changed = true;
    }
    return changed;
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Keeps asking the pod for the rows it has not sent yet. `peek(from)` asks
 *  once and resolves with a decoded answer; `onChange(capture)` is called when
 *  rows arrive or the pod's state changes. A request that fails is counted and
 *  asked again: the feed never gives up by itself and never touches the link. */
export class LiveFeed {
  constructor({ peek, onChange = () => {}, intervalMs = 200, sleep = pause }) {
    this.peek = peek;
    this.onChange = onChange;
    this.intervalMs = intervalMs;
    this.sleep = sleep;
    this.capture = new LiveCapture();
    this.running = false;
    this.turn = 0;           // goes up at every start and stop, to tell a late answer from a live one
    this.answers = 0;
    this.misses = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.turn += 1;
    this.capture.reset();
    this.answers = 0;
    this.misses = 0;
    this.run(this.turn);
  }

  stop() {
    this.running = false;
    this.turn += 1;
  }

  async run(turn) {
    const live = () => this.running && this.turn === turn;
    while (live()) {
      let peek = null;
      try {
        peek = await this.peek(this.capture.next);
      } catch {
        if (!live()) return;
        this.misses += 1;    // out of range, or a pod that answers nothing while it records
      }
      if (!live()) return;
      if (peek) {
        this.answers += 1;
        const before = this.capture.rows.length;
        if (this.capture.add(peek)) this.onChange(this.capture);
        // The pod sends at most 64 rows at a time: if it holds more, ask again at once.
        if (this.capture.rows.length > before && this.capture.behind) continue;
      }
      await this.sleep(this.intervalMs);
    }
  }
}

/** Notes how long after the release each live number first showed, going by
 *  the time of the newest row then. `timing` is { typeAfterS, speedAfterS },
 *  null until each has shown; `flight` is flight.js's reading of the rows so
 *  far. Returns the timing to keep. */
export function noteTiming(timing, flight, lastRowMs) {
  if (!flight?.found) return timing;
  const afterS = lastRowMs / 1000 - flight.releaseS;
  return {
    typeAfterS: timing.typeAfterS ?? afterS,
    speedAfterS: timing.speedAfterS ?? (flight.releaseSpeedMps === null ? null : afterS),
  };
}
