// The fast recording as the pod sends it (GET /api/fast, firmware 2.5), turned
// into what the angle maths reads: two sets of equal-length lists, with times
// in ms from the trigger, turning in rad/s and acceleration in g.
//
// What arrives: a 56-byte header, time marks of 16 bytes each, then the IMU's
// readings (12 bytes each) and the high-g sensor's (6 bytes each), as the
// chips gave them. The readings carry no times. Each chip makes them at a
// steady rate of its own that is a percent or two off what it says, so the
// pod notes now and then how many each chip had made by when. A straight line
// through those marks puts every reading on the pod's clock.
// No browser features: runs in Node for the tests.

const HEAD = 56;
const MARK = 16;
const IMU_SET = 12;
const HIGH_SET = 6;

/** When each of `count` readings was made, in microseconds on the pod's clock.
 *  points: [time in us, readings made by then]. total: readings made in all;
 *  the ones held are the last `count` of them. */
function clock(points, total, count, nominalHz, endUs) {
  let step = 1e6 / nominalHz;
  let meanAt = endUs;
  let meanMade = total;
  const spread = points.length ? points[points.length - 1][1] - points[0][1] : 0;
  if (points.length >= 2 && spread > 0) {
    meanAt = points.reduce((sum, [at]) => sum + at, 0) / points.length;
    meanMade = points.reduce((sum, [, made]) => sum + made, 0) / points.length;
    let over = 0;
    let under = 0;
    for (const [at, made] of points) {
      over += (made - meanMade) * (at - meanAt);
      under += (made - meanMade) ** 2;
    }
    step = over / under;
  }
  // A mark sees the newest reading up to one step after it was made: half a step on average.
  const times = new Array(count);
  for (let i = 0; i < count; i += 1) times[i] = meanAt + step * (total - count + i + 0.5 - meanMade);
  return { times, hz: 1e6 / step };
}

/**
 * Reads a fast recording. buffer: an ArrayBuffer or a Uint8Array.
 * Returns { imu: { t, gx, gy, gz, ax, ay, az }, high: { t, x, y, z }, meta }, where meta is
 * { capture, quickBus, restarted, imuHz, highHz, imuLost, highLost, lengthS }: the capture's number,
 * whether the sensors' bus ran at 400 kHz, whether a FIFO had to be started again part-way, the rates
 * each chip really ran at, how often each FIFO overflowed, and how long the recording is.
 * Throws an Error in plain words if the bytes are not a whole fast recording.
 */
export function parseFast(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = bytes.length >= 4 ? String.fromCharCode(...bytes.subarray(0, 4)) : "";
  if (bytes.length < HEAD || magic !== "DGF1") throw new Error("What the pod sent is not a fast recording.");
  if (view.getUint8(4) !== 1) {
    throw new Error(`The pod's fast recording is in a newer form (${view.getUint8(4)}) than this page reads.`);
  }
  const flags = view.getUint8(5);
  const triggerUs = view.getUint32(8, true);
  const endUs = view.getUint32(12, true);
  const imuCount = view.getUint32(20, true);
  const highCount = view.getUint32(24, true);
  const imuTotal = view.getUint32(28, true);
  const highTotal = view.getUint32(32, true);
  const marks = view.getUint16(40, true);
  const gyroLsb = view.getFloat32(44, true);
  const imuLsb = view.getFloat32(48, true);
  const highLsb = view.getFloat32(52, true);
  const size = HEAD + MARK * marks + IMU_SET * imuCount + HIGH_SET * highCount;
  if (bytes.length !== size) {
    throw new Error(`The fast recording arrived incomplete: ${bytes.length} of ${size} bytes.`);
  }

  const imuMarks = [];
  const highMarks = [];
  for (let i = 0; i < marks; i += 1) {
    const at = HEAD + MARK * i;
    imuMarks.push([view.getUint32(at, true), view.getUint32(at + 4, true)]);
    highMarks.push([view.getUint32(at + 8, true), view.getUint32(at + 12, true)]);
  }
  const imuClock = clock(imuMarks, imuTotal, imuCount, view.getUint16(16, true), endUs);
  const highClock = clock(highMarks, highTotal, highCount, view.getUint16(18, true), endUs);
  const ms = (us) => (us - triggerUs) / 1000;

  const imu = { t: imuClock.times.map(ms), gx: [], gy: [], gz: [], ax: [], ay: [], az: [] };
  let at = HEAD + MARK * marks;
  for (let i = 0; i < imuCount; i += 1, at += IMU_SET) {
    imu.gx.push(view.getInt16(at, true) * gyroLsb);
    imu.gy.push(view.getInt16(at + 2, true) * gyroLsb);
    imu.gz.push(view.getInt16(at + 4, true) * gyroLsb);
    imu.ax.push(view.getInt16(at + 6, true) * imuLsb);
    imu.ay.push(view.getInt16(at + 8, true) * imuLsb);
    imu.az.push(view.getInt16(at + 10, true) * imuLsb);
  }
  const high = { t: highClock.times.map(ms), x: [], y: [], z: [] };
  for (let i = 0; i < highCount; i += 1, at += HIGH_SET) {
    high.x.push(view.getInt16(at, true) * highLsb);
    high.y.push(view.getInt16(at + 2, true) * highLsb);
    high.z.push(view.getInt16(at + 4, true) * highLsb);
  }
  const first = Math.min(imu.t[0] ?? 0, high.t[0] ?? 0);
  return {
    imu,
    high,
    meta: {
      capture: view.getUint16(6, true),
      quickBus: Boolean(flags & 1),
      restarted: Boolean(flags & 2),
      imuHz: Math.round(imuClock.hz * 10) / 10,
      highHz: Math.round(highClock.hz * 10) / 10,
      imuLost: view.getUint16(36, true),
      highLost: view.getUint16(38, true),
      lengthS: Math.round((ms(endUs) - first) / 10) / 100,
    },
  };
}
