// Prints a made-up throw as a fine table, for replay_fast.py: what each sensor
// would read 2,000 times a second with nothing wrong with it, and the throw's
// true angles. The firmware simulator's chips add the rest.
//   node firmware/tests/fast_table.mjs '{"hyzerDeg":12,"noseDeg":-2,"launchDeg":8}'
import { makeFastThrow } from "../../js/fast-sim.js";

const options = JSON.parse(process.argv[2] ?? "{}");
const made = makeFastThrow({
  speedMps: 21.7, spinRpm: 1200, stillMs: 1500, flightMs: 900, imuHz: 2000, highHz: 2000, ...options,
});
const round = (list) => list.map((value) => Math.round(value * 1e6) / 1e6);
process.stdout.write(JSON.stringify({
  hz: 2000,
  gyro: [round(made.imu.gx), round(made.imu.gy), round(made.imu.gz)],
  imu: [round(made.imu.ax), round(made.imu.ay), round(made.imu.az)],
  high: [round(made.high.x), round(made.high.y), round(made.high.z)],
  truth: {
    releaseMs: made.truth.releaseMs, hyzerDeg: made.truth.hyzerDeg, noseDeg: made.truth.noseDeg,
    launchDeg: made.truth.launchDeg, speedMps: made.truth.speedMps, spinRadS: made.truth.spinRadS,
  },
}));
