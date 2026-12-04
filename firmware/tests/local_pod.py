"""Run the Wi-Fi firmware on this computer, to try the page without the board.

    python3 firmware/package_wifi.py
    python3 firmware/tests/local_pod.py

Then open http://localhost:8080/?link=wifi

The firmware file runs unmodified, in real time, on real network connections,
and serves the page files from the packaged CIRCUITPY folder. Only the board is
stood in for: the Wi-Fi radio, and two sensors that lie still until the disc is
"thrown", three seconds after each Arm (half a second at 150 RPM).

    python3 firmware/tests/local_pod.py --throw tests/fixtures/field-2026-11-27/throw-5.csv

plays a recorded capture back through the sensors instead, starting three
seconds after each Arm, so the page sees a real throw as it happens.

    python3 firmware/tests/local_pod.py --walk

makes the signal strength rise and fall as if you walked to the disc and away
again, forty seconds for the round trip, to try "Find the disc". --battery,
--gauge and --rssi set what the stand-in battery gauge and radio report.

    python3 firmware/tests/local_pod.py --angles

"throws" a made-up throw with known angles (12 degrees of hyzer, nose 2 down,
launched 8 up, 49 mph) 3.7 seconds after each Arm, and gives the sensors the
FIFOs that a fast recording reads (firmware 2.5 and later). With the page's
"Angles" switch on, the throw page should show those angles. Needs node.
--slow-bus makes the 400 kHz sensor bus fail to open, as on a board where it
cannot be used.
"""
import argparse
import bisect
import math
import os
import random
import runpy
import json
import socket
import subprocess
import sys
import time
import types
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sim import AdxlChip, ImuChip  # noqa: E402 - the sensors' own registers and FIFOs

G = 9.80665
RADIUS_M = 0.0291           # the high-g sensor's distance from the disc's centre
SPIN = 150 * math.pi / 30   # rad/s


class Disc:
    """Lies still. The firmware only reads the sensors while armed, so the
    first read after a pause means Arm. Three seconds later it spins."""

    def __init__(self):
        self.last = 0.0
        self.armed = None

    def rate(self):
        now = time.monotonic()
        if now - self.last > 0.5:
            self.armed = now
        self.last = now
        return SPIN if 3.0 <= now - self.armed < 3.5 else 0.0


class Replay:
    """Plays a saved capture back through the sensors. Lies still until three
    seconds after Arm, then gives the capture's readings at the pace they were
    recorded, in between its rows where a read falls between two."""

    def __init__(self, path, delay=3.0):
        self.delay = delay
        self.last = 0.0
        self.armed = None
        self.rows = []      # (seconds from the first row, ax, ay, az in g, gx, gy, gz in rad/s)
        lines = Path(path).read_text().splitlines()
        start = next(i for i, line in enumerate(lines) if line.startswith("t_ms,"))
        for line in lines[start + 1:]:
            fields = line.split(",")
            if len(fields) < 7 or line.startswith("END"):
                break
            self.rows.append(tuple(float(fields[i]) / (1000 if i == 0 else 1) for i in range(7)))
        first = self.rows[0][0]
        self.rows = [(row[0] - first,) + row[1:] for row in self.rows]
        self.times = [row[0] for row in self.rows]

    def reading(self):
        now = time.monotonic()
        if now - self.last > 0.5:       # the firmware only reads the sensors while armed
            self.armed = now
        self.last = now
        t = now - self.armed - self.delay
        if t < 0 or t >= self.times[-1]:
            return (0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0)
        after = bisect.bisect_right(self.times, t)
        a, b = self.rows[after - 1], self.rows[after]
        share = (t - a[0]) / (b[0] - a[0])
        return tuple(x + share * (y - x) for x, y in zip(a, b))

    def acceleration(self):
        return tuple(value * G for value in self.reading()[1:4])

    def gyro(self):
        return self.reading()[4:7]


class MadeUp:
    """A made-up throw with known angles, from js/fast-sim.js, on this
    computer's clock. The disc is held still from each Arm, the table starts
    1.5 s later, and the disc leaves the hand 3.7 s after Arm. It lands five
    seconds after that. The sensors' own offsets are the ones measured on the
    pod. This also stands in for the firmware simulator's World, as far as
    its two sensor chips ask."""
    START_S = 1.5
    FLIES_S = 5.0
    HIGH_OFFSET_G = (0.434, 0.585, 0.126)
    GYRO_OFFSET = tuple(math.radians(value) for value in (0.6, -5.9, -0.3))
    imu_rate_error = 0.015          # each chip's clock is a little off, as real ones are
    adxl_rate_error = -0.008

    def __init__(self):
        script = Path(__file__).resolve().parent / "fast_table.mjs"
        options = {"hyzerDeg": 12, "noseDeg": -2, "launchDeg": 8}
        self.table = json.loads(subprocess.run(
            ["node", str(script), json.dumps(options)], check=True, capture_output=True, text=True).stdout)
        self.release = self.START_S + self.table["truth"]["releaseMs"] / 1000
        self.last = 0.0
        self.armed = None

    @property
    def now(self):
        return time.monotonic_ns()

    @property
    def t(self):
        return time.monotonic()

    def touched(self):
        """Any sensor activity after a pause means the pod has just been armed."""
        now = time.monotonic()
        if now - self.last > 0.5:
            self.armed = now
        self.last = now

    def at(self, key, t, offset, unit):
        if self.armed is None:
            self.armed = time.monotonic()
        since = t - self.armed
        lists = self.table[key]
        last = len(lists[0]) - 1
        place = min(max((since - self.START_S) * self.table["hz"], 0.0), float(last))
        low = min(int(place), last - 1)
        part = place - low
        landed = key == "gyro" and since > self.release + self.FLIES_S
        return tuple(((0.0 if landed else lists[axis][low] * (1 - part) + lists[axis][low + 1] * part)
                      + offset[axis] + random.gauss(0.0, 0.001)) * unit for axis in range(3))

    def gyro(self, t):
        return self.at("gyro", t, self.GYRO_OFFSET, 1.0)

    def imu_accel(self, t):
        return self.at("imu", t, (0.0, 0.0, 0.0), G)

    def high_g(self, t):
        return self.at("high", t, self.HIGH_OFFSET_G, G)


class Bus:
    """The I2C bus as far as the firmware uses it directly: the battery gauge,
    and, with a made-up throw, the sensors' own registers for a fast recording.
    gauge is "max17048" (read by the firmware), "lc709203f" (the older chip,
    named but not read) or "none"."""

    def __init__(self, gauge, percent, disc=None, frequency=100_000):
        self.gauge = gauge
        self.percent = percent
        self.locked = False
        self.frequency = frequency
        self.disc = disc if isinstance(disc, MadeUp) else None
        self.chips = {0x6A: ImuChip(self.disc), 0x53: AdxlChip(self.disc)} if self.disc else {}

    def faster(self):
        """The same bus and sensors, opened by the firmware at 400 kHz."""
        self.frequency = 400_000
        return self

    def deinit(self):
        pass

    def writeto(self, address, buffer):
        if address not in self.chips:
            raise OSError(19, "No such device")
        self.disc.touched()
        data = bytes(buffer)
        self.chips[address].write(data[0], data[1])

    def try_lock(self):
        if self.locked:
            return False
        self.locked = True
        return True

    def unlock(self):
        self.locked = False

    def scan(self):
        found = [0x53, 0x6A]        # the two sensors
        if self.gauge == "max17048":
            found.append(0x36)
        if self.gauge == "lc709203f":
            found.append(0x0B)
        return sorted(found)

    def writeto_then_readfrom(self, address, out, into, *, in_start=0, in_end=None):
        if address in self.chips:
            self.disc.touched()
            in_end = len(into) if in_end is None else in_end
            into[in_start:in_end] = self.chips[address].read(bytes(out)[0], in_end - in_start)
            return
        if address != 0x36 or self.gauge != "max17048":
            raise OSError(19, "No such device")
        volts = 3.5 + 0.7 * self.percent / 100       # near enough for a stand-in
        raw = round(volts / 78.125e-6) if bytes(out)[0] == 0x02 else round(self.percent * 256)
        into[0], into[1] = raw >> 8, raw & 0xFF


class Signal:
    """How strongly the stand-in radio hears the browser, in dBm. Steady, or
    with walk: up from -85 to -40 and back down over forty seconds, a little
    unsteady as real readings are."""

    def __init__(self, rssi, walk):
        self.rssi = rssi
        self.walk = walk
        self.start = time.monotonic()

    def now(self):
        if not self.walk:
            return self.rssi
        t = (time.monotonic() - self.start) % 40.0
        share = t / 20.0 if t < 20.0 else 2.0 - t / 20.0
        return round(-85 + 45 * share + random.uniform(-2, 2))


class Sock:
    """A real socket that shows only what a CircuitPython 10.3.2 socket has."""

    def __init__(self, real, where):
        self._real = real
        self._where = where

    def bind(self, address):
        self._real.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._real.bind(self._where)      # the firmware asks for port 80 on every interface

    def listen(self, backlog):
        self._real.listen(backlog)

    def settimeout(self, value):
        self._real.settimeout(value)

    def accept(self):
        connection, peer = self._real.accept()
        return Sock(connection, None), peer

    def recv_into(self, buffer, bufsize=0):
        return self._real.recv_into(buffer, bufsize)

    def send(self, data):
        return self._real.send(data)

    def close(self):
        self._real.close()


def stand_ins(disc, where, bus, signal, slow_bus=False):
    board = types.ModuleType("board")
    board.STEMMA_I2C = lambda: bus
    board.SCL, board.SDA = "SCL", "SDA"

    # Firmware 2.5 opens the sensors' bus itself, at 400 kHz.
    busio = types.ModuleType("busio")

    def open_i2c(scl, sda, *, frequency=100_000):
        if slow_bus:
            raise ValueError("SCL in use")
        return bus.faster()

    busio.I2C = open_i2c
    made_up = disc if isinstance(disc, MadeUp) else None

    adxl = types.ModuleType("adafruit_adxl37x")

    class ADXL375:
        def __init__(self, i2c):
            pass

        @property
        def acceleration(self):
            if made_up:
                made_up.touched()
                return made_up.high_g(time.monotonic())
            if isinstance(disc, Replay):
                return disc.acceleration()
            rate = disc.rate()
            return (rate * rate * RADIUS_M, 0.0, G)     # the pull towards the centre while spinning

    adxl.ADXL375 = ADXL375

    lsm = types.ModuleType("adafruit_lsm6ds")
    lsm.Rate = types.SimpleNamespace(RATE_104_HZ=4)
    lsm.GyroRange = types.SimpleNamespace(RANGE_2000_DPS=3)
    lsm.AccelRange = types.SimpleNamespace(RANGE_16G=1)
    lsm3 = types.ModuleType("adafruit_lsm6ds.lsm6ds3trc")

    class LSM6DS3TRC:
        def __init__(self, i2c):
            pass

        @property
        def gyro(self):
            if made_up:
                made_up.touched()
                return made_up.gyro(time.monotonic())
            if isinstance(disc, Replay):
                return disc.gyro()
            return (0.0, 0.0, disc.rate())

        @property
        def acceleration(self):
            return (0.0, 0.0, G)

    lsm3.LSM6DS3TRC = LSM6DS3TRC

    wifi = types.ModuleType("wifi")

    class Radio:
        enabled = False
        ap_active = False
        ipv4_address = None
        ipv4_address_ap = where[0]

        def start_ap(self, ssid, password=b"", *, channel=1, authmode=(), max_connections=4):
            self.ap_active = True

        @property
        def stations_ap(self):
            # One phone joined: the browser on this computer.
            return [types.SimpleNamespace(ipv4_address="127.0.0.1", rssi=signal.now())]

    wifi.radio = Radio()

    socketpool = types.ModuleType("socketpool")

    class SocketPool:
        AF_INET, SOCK_STREAM = 2, 1

        def __init__(self, radio):
            pass

        def socket(self, family=2, type=1):
            return Sock(socket.socket(socket.AF_INET, socket.SOCK_STREAM), where)

    socketpool.SocketPool = SocketPool

    usb_cdc = types.ModuleType("usb_cdc")
    usb_cdc.console = None      # no USB serial here: commands come over the network only

    supervisor = types.ModuleType("supervisor")

    def reload():
        raise SystemExit("The firmware asked to restart. On the board it would start again from the top.")

    supervisor.reload = reload

    return {
        "board": board, "busio": busio, "adafruit_adxl37x": adxl, "adafruit_lsm6ds": lsm, "adafruit_lsm6ds.lsm6ds3trc": lsm3,
        "wifi": wifi, "socketpool": socketpool, "usb_cdc": usb_cdc, "supervisor": supervisor,
    }


def main():
    builds = sorted((Path(__file__).resolve().parent.parent / "build").glob("DGT-1_wifi_*/CIRCUITPY"))
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--drive", type=Path, default=builds[-1] if builds else None,
                        help="the CIRCUITPY folder to run (default: the newest package)")
    parser.add_argument("--host", default="127.0.0.1", help="address to listen on (default: this computer only)")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--throw", type=Path, default=None,
                        help="a saved capture (CSV) to play back through the sensors three seconds after each Arm")
    parser.add_argument("--battery", type=float, default=71.0, help="battery percent the gauge reports (default 71)")
    parser.add_argument("--gauge", choices=("max17048", "lc709203f", "none"), default="max17048",
                        help="which battery gauge the board has (default max17048, the one the firmware reads)")
    parser.add_argument("--rssi", type=int, default=-58, help="signal strength the radio reports, in dBm (default -58)")
    parser.add_argument("--walk", action="store_true",
                        help="signal strength rises and falls, as if walking to the disc and away again")
    parser.add_argument("--angles", action="store_true",
                        help="a made-up throw with known angles 3.7 seconds after each Arm, and sensors with FIFOs")
    parser.add_argument("--slow-bus", action="store_true", help="the 400 kHz sensor bus does not open")
    args = parser.parse_args()
    disc = MadeUp() if args.angles else Replay(args.throw.resolve()) if args.throw else Disc()
    if args.drive is None or not (args.drive / "code.py").exists():
        sys.exit("No packaged firmware found. Run firmware/package_wifi.py first.")
    os.chdir(args.drive)                # the firmware opens www/... beside itself
    sys.modules.update(stand_ins(disc, (args.host, args.port), Bus(args.gauge, args.battery, disc),
                                 Signal(args.rssi, args.walk), args.slow_bus))
    print("Simulated pod%s. Open http://localhost:%d/?link=wifi  (Ctrl-C stops it)" % (
        ", throwing a made-up throw with known angles" if args.angles
        else ", playing back %s" % args.throw.name if args.throw else "", args.port), flush=True)
    try:
        runpy.run_path("code.py", run_name="__main__")
    except KeyboardInterrupt:
        print("Stopped.")


if __name__ == "__main__":
    main()
