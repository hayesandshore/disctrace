"""Make-believe throws with known angles, recorded by the firmware itself.

    python3 firmware/tests/replay_fast.py [firmware/firmware_2.5.0/code.py]

For each throw below, js/fast-sim.js works out what the two sensors would
feel (firmware/tests/fast_table.mjs, run with node). The firmware simulator's
chips then add what real ones do: the offsets measured on the pod, noise,
whole counts, ceilings, and clocks that run a little fast or slow. The
firmware is armed with ARM FAST, the disc is "thrown", and what the page
would get from GET /api/fast is written to tests/fixtures/fw25-fast/, with
the throw's true angles beside it. tests/fast-wire.test.js reads those files
and holds the page's angle maths to the truth.

This checks the whole path off the board: FIFOs, rings, time marks, the bytes
sent, the page's reading of them, and the maths. It does not check the real
chips, a real hand or a real release.
"""
import json
import math
import random
import subprocess
import sys
from pathlib import Path

import sim
from sim import G, World

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
OUT = REPO / "tests" / "fixtures" / "fw25-fast"
STARTS = 2.0                                    # seconds after power-on that the made-up throw's own clock starts
LANDS = 9.0                                     # when the disc stops spinning
HIGH_OFFSET_G = (0.434, 0.585, 0.126)           # as measured on the pod, 27 Nov 2026
GYRO_OFFSET = tuple(math.radians(value) for value in (0.6, -5.9, -0.3))   # 29 Nov 2026

THROWS = {
    "backhand-hyzer": ({"hyzerDeg": 12, "noseDeg": -2, "launchDeg": 8}, {}),
    "forehand-anhyzer": ({"hyzerDeg": -8, "noseDeg": 3, "launchDeg": 10, "backhand": False}, {}),
    "backhand-flat-slow-bus": ({"hyzerDeg": 0, "noseDeg": 1, "launchDeg": 5},
                               {"busio_fail": ValueError("SCL in use")}),
}


def noisy(seed, sigma):
    """Noise that depends only on the moment asked about, so a sensor read twice agrees with itself."""
    return lambda t: random.Random(seed * 1_000_003 + round(t * 1e6)).gauss(0.0, sigma)


def sensor(table, hz, offset, noise, unit=1.0, stops_at=None):
    """A function of seconds since power-on, from three lists sampled `hz` times a second."""
    last = len(table[0]) - 1

    def read(t):
        place = min(max((t - STARTS) * hz, 0.0), float(last))
        low = min(int(place), last - 1)
        part = place - low
        landed = stops_at is not None and t >= stops_at
        return tuple(
            ((0.0 if landed else table[axis][low] * (1 - part) + table[axis][low + 1] * part)
             + offset[axis] + noise[axis](t)) * unit
            for axis in range(3))

    return read


def record(firmware, name, options, scenario):
    table = json.loads(subprocess.run(
        ["node", str(HERE / "fast_table.mjs"), json.dumps(options)], check=True, capture_output=True, text=True).stdout)
    world = World(
        16.0, [(1.0, b"ARM FAST\n")], http=[(15.0, "GET", "/api/fast", b"")],
        gyro=sensor(table["gyro"], table["hz"], GYRO_OFFSET,
                    [noisy(seed, math.radians(0.07)) for seed in (1, 2, 3)], stops_at=LANDS),
        imu_accel=sensor(table["imu"], table["hz"], (0.0, 0.0, 0.0), [noisy(seed, 0.0015) for seed in (4, 5, 6)], unit=G),
        high_g=sensor(table["high"], table["hz"], HIGH_OFFSET_G, [noisy(seed, 0.07) for seed in (7, 8, 9)], unit=G),
        **scenario)
    sim.run(firmware, world)
    reply = world.response("/api/fast")
    assert reply["status"] == 200 and reply["complete"], reply
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / (name + ".bin")).write_bytes(reply["body"])
    # When the pod armed, a millisecond before it first touched the IMU's FIFO.
    armed = next(t for t, address, register, value in world.i2c_writes if (address, register, value) == (0x6A, 0x0A, 0)) - 0.001
    trigger_us = int.from_bytes(reply["body"][8:12], "little")
    truth = dict(table["truth"])
    release = STARTS + truth.pop("releaseMs") / 1000
    truth["releaseMsAfterTrigger"] = round((release - armed) * 1000 - trigger_us / 1000, 2)
    (OUT / (name + ".json")).write_text(json.dumps(truth, indent=2) + "\n")
    line = next(line for line in world.console.splitlines() if line.startswith("Fast recording:"))
    print("%-24s %6d bytes  release %+.0f ms from the trigger  %s" % (name, len(reply["body"]), truth["releaseMsAfterTrigger"], line))


if __name__ == "__main__":
    firmware = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "firmware_2.5.0" / "code.py"
    for name, (options, scenario) in THROWS.items():
        record(firmware, name, options, scenario)
