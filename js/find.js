// The pod's vitals (firmware 2.3, over Wi-Fi): its battery level, and how
// strongly it hears this phone. The second is what the finder runs on: the
// signal gets stronger as the phone gets nearer the disc. It says how close,
// roughly, and never which way. No DOM.

/** Reads the pod's answer to GET /api/vitals, for example
 *  "VITALS bat_v=3.92 bat_pct=71.4 rssi=-58". Returns { batV, batPct, rssi },
 *  with null for a number the pod left out. Throws if it is not such a line. */
export function parseVitals(text) {
  const words = text.trim().split(/\s+/);
  if (words[0] !== "VITALS") throw new Error("The pod's answer is not a vitals line.");
  const fields = {};
  for (const word of words.slice(1)) {
    const at = word.indexOf("=");
    if (at > 0) fields[word.slice(0, at)] = word.slice(at + 1);
  }
  const number = (name) => {
    const value = fields[name] === undefined || fields[name] === "" ? NaN : Number(fields[name]);
    return Number.isFinite(value) ? value : null;
  };
  return { batV: number("bat_v"), batPct: number("bat_pct"), rssi: number("rssi") };
}

// The scale the meter shows. -90 dBm is about where Wi-Fi stops working and
// -30 dBm is a phone held against the pod. Nothing here is in metres: how
// signal falls with distance for a disc on grass has not been measured.
const WEAKEST_DBM = -90;
const STRONGEST_DBM = -30;

/** Signal strength in dBm as closeness from 0 to 100. */
export function closeness(rssi) {
  const share = (rssi - WEAKEST_DBM) / (STRONGEST_DBM - WEAKEST_DBM);
  return Math.round(100 * Math.min(1, Math.max(0, share)));
}

/** How long between ticks of the finder, in ms: slow far away, fast up close. */
export function tickEveryMs(close) {
  return Math.round(1200 - 10.5 * Math.min(100, Math.max(0, close)));
}

const middle = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

const SMOOTH_OVER = 5;      // readings: the meter shows the middle one, so one odd reading does not move it
const TREND_OVER = 4;       // readings in each of the two groups the trend compares
const TREND_DB = 3;         // the newer group must differ by this much to count as a change
const GAP_MS = 3000;        // readings further apart than this are not one walk

/** Follows the signal strength over the last few seconds of a search. */
export class SignalTrack {
  constructor() {
    this.reset();
  }

  reset() {
    this.values = [];
    this.lastMs = null;
  }

  /** One reading in dBm, and when it was taken. */
  add(rssi, atMs) {
    // After a spell out of reach, what the signal did before says nothing about now.
    if (this.lastMs !== null && atMs - this.lastMs > GAP_MS) this.values = [];
    this.lastMs = atMs;
    this.values.push(rssi);
    if (this.values.length > 2 * TREND_OVER) this.values.shift();
  }

  /** { rssi, closeness, trend } or null with no readings. `trend` is
   *  "closer", "further" or "steady", and null until there are enough
   *  readings to compare the last second or so with the one before. */
  get reading() {
    if (!this.values.length) return null;
    const rssi = middle(this.values.slice(-SMOOTH_OVER));
    let trend = null;
    if (this.values.length >= 2 * TREND_OVER) {
      const change = middle(this.values.slice(-TREND_OVER)) - middle(this.values.slice(0, TREND_OVER));
      trend = change >= TREND_DB ? "closer" : change <= -TREND_DB ? "further" : "steady";
    }
    return { rssi, closeness: closeness(rssi), trend };
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether to ask for vitals now. Measuring a throw comes first: while the
 *  pod is armed or recording it is sampling a hundred times a second, and a
 *  battery number can wait. An open finder is the user asking, so it carries on. */
export function vitalsWanted({ ok, finding, pod }) {
  if (!ok) return false;
  return finding || (pod !== "ARMED" && pod !== "RECORDING");
}

/** Keeps asking the pod for its vitals. `read()` asks once and resolves with
 *  { batV, batPct, rssi }; `interval()` gives the pause before the next
 *  request, asked afresh each time so it can be long for the battery and
 *  short while the finder is open; `poke()` ends the current pause now. A
 *  request that fails is a miss and is asked again: out of reach is the
 *  finder's normal starting point, not an error. */
export class VitalsFeed {
  constructor({ read, onReading = () => {}, onMiss = () => {}, interval, sleep = wait }) {
    this.read = read;
    this.onReading = onReading;
    this.onMiss = onMiss;
    this.interval = interval;
    this.sleep = sleep;
    this.running = false;
    this.turn = 0;          // goes up at every start and stop, to tell a late answer from a live one
    this.misses = 0;        // requests in a row with no answer
    this.wake = null;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.turn += 1;
    this.misses = 0;
    this.run(this.turn);
  }

  stop() {
    this.running = false;
    this.turn += 1;
    this.poke();
  }

  /** Ends the pause the feed is in, so it asks again now. */
  poke() {
    this.wake?.();
  }

  async run(turn) {
    const live = () => this.running && this.turn === turn;
    while (live()) {
      let reading = null;
      try {
        reading = await this.read();
      } catch {
        if (!live()) return;
        this.misses += 1;
        this.onMiss(this.misses);
      }
      if (!live()) return;
      if (reading) {
        this.misses = 0;
        this.onReading(reading);
      }
      await Promise.race([this.sleep(this.interval()), new Promise((resolve) => {
        this.wake = resolve;
      })]);
      this.wake = null;
    }
  }
}
