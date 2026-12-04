"""DGT-1 Prototype 1, firmware 2.5.0: Wi-Fi, with USB as a backup, live rows,
battery level, signal strength, a trigger that needs spin, and a fast
recording of the throw itself for working out its angles.

Copy code.py and the www folder to CIRCUITPY. Wiring and libraries are as
before; the Bluetooth library is no longer used.

The pod makes its own Wi-Fi network, DGT-1, and serves the DiscTrace page on
it. Join that network on a phone or computer and open http://192.168.4.1 in
any browser. The address is printed on USB at power-up.

Same CSV as 1.0.2: nine columns, five seconds past the trigger. What sets the
trigger off changed in 2.4: see below. The commands are the same text lines.
Each is sent as the body of an
HTTP POST to /api/cmd, and the reply lines come back as the response.
- INFO and BENCH are answered, as in 1.1.
- Nothing is sent without being asked. A line that Bluetooth firmware pushed
  (READY ..., IDLE armed timeout, SENSOR_ERROR with a reason) is the answer to
  the next STATUS instead.
- While recording, the pod does nothing but sample. A request sent then is
  answered when the recording ends. (ARM LIVE changes this: see below.)
- The network starts before the sensors, so a sensor fault can be read on the
  page.
- Anything unexpected is printed on USB and the program restarts.

New in 2.1: USB as a backup for Wi-Fi.
- The same commands, one per line, are also taken on the USB serial port and
  answered there. Use the website's "Connect over USB" button (Chrome or Edge
  on a computer), or type them in any serial terminal.
- If Wi-Fi does not start, or fails later, the pod no longer restarts. It
  carries on over USB, keeps a throw that has not been downloaded, and tries
  Wi-Fi again every 30 seconds.

New in 2.2: the rows so far, while the throw is still being recorded. A test.
- ARM LIVE arms like ARM and marks the capture as live. While a live capture
  records, the network gets the same one small step between samples that it
  gets while the pod is armed, so requests are answered during the recording.
  Plain ARM behaves exactly as in 2.1.
- GET /api/peek?from=N answers with the capture's state and up to 64 of the
  rows recorded so far, starting at row N, as the pod holds them in memory:
  a 16-byte header (PEEK_HEAD below), then 28 bytes a row (FORMAT below).
  Nothing is formatted as text, so an answer costs the sampling loop little.
- INFO and /api/hello end in live=1.
- Not yet run on the board. What to watch: max_gap_ms in the READY line of a
  live capture, against the same throw armed with plain ARM.

New in 2.3: battery level, and how strongly the pod hears the phone. A test.
- GET /api/vitals answers with one line, for example
  VITALS bat_v=3.92 bat_pct=71.4 rssi=-58
  A number the pod does not have is left out.
- bat_v and bat_pct come from the MAX17048 gauge on the Feather, at 0x36 on
  the sensors' I2C bus. It is read only when the pod is not armed or
  recording, and at most every five seconds; in between, the last reading is
  repeated. A board without it, or a read that fails, only loses the battery
  numbers. Power-up says on USB which gauge was found. Older Feathers carry
  an LC709203F at 0x0B instead, which is named and not read.
- rssi is how strongly the pod hears the phone that asked, in dBm, from the
  radio's list of phones joined to its network. The page uses it as a
  warmer/colder meter for finding the disc.
- INFO and /api/hello end in vitals=1.
- Not yet run on the board.

New in 2.4: a recording starts on spin that lasts, not on one knock. A test.
- Up to 2.3 any one reading over 3 g or 90 RPM started the recording. In the
  field tests of 27 and 29 Nov 2026 a knock with no spin set off 4 of 14
  recordings, from 1.8 s to more than 5 s before the throw. One lost the
  whole throw and two lost the landing.
- Now the gyro has to read 75 RPM or more about the disc's axis for a tenth
  of a second without a break. Acceleration plays no part. Played back
  through this file, the 13 throws in those recordings each start it between
  0.19 s before the release and 0.07 s after. Earlier than 0.3 s before a
  release, nothing in them reads over 72 RPM.
- The recording keeps the 0.6 s before the trigger (0.3 s before), because
  the trigger now falls at about the release, not at the start of the pull.
  INFO says pre=60. A whole capture is about 562 rows.
- A putt spinning under 75 RPM starts nothing. Spinning the disc in the hand
  at 75 RPM or more for a tenth of a second does start a recording.
- Not yet run on the board.

New in 2.5: a fast recording of the throw, for hyzer, nose and launch angle. A test.
- ARM FAST arms like ARM and also keeps a fast recording. ARM LIVE FAST does
  that with live rows too. Plain ARM and ARM LIVE behave exactly as in 2.4.
- While armed with FAST, both sensors fill their own small memories (FIFOs)
  at a steady rate and the pod empties them every 10 ms: the turning rate and
  acceleration from the IMU, and the acceleration from the high-g sensor. The
  last 8 seconds are kept, so the recording reaches back to a moment when the
  disc was held still. It ends half a second after the trigger. The sensors
  are then put back as they were and the usual capture carries on.
- While the fast recording runs, the usual 100-a-second rows are made from
  the newest fast readings, which are up to a few milliseconds old.
- GET /api/fast answers with the fast recording of the capture the pod holds:
  a 56-byte header (FAST_HEAD below), time marks of 16 bytes each, then the
  IMU's readings (12 bytes each: gyro x, y, z, acceleration x, y, z) and the
  high-g sensor's (6 bytes each), as the chips gave them. 404 if the capture
  was not armed with FAST. Not available over USB.
- The sensors' bus is opened at 400 kHz, which leaves room for 416 and 400
  readings a second. If that bus does not open, or the sensors do not start
  on it, the board's own 100 kHz bus is used as before, and the fast
  recording runs at 104 and 100 a second. Power-up says which on USB.
- INFO and /api/hello end in fast=1.
- Not yet run on the board. What to watch: the "Fast recording:" line on USB
  after a throw, which gives the rates reached and whether a FIFO overflowed,
  and max_gap_ms in the READY line.

Optional, in settings.toml:
- DGT_WIFI_PASSWORD = "..."  8 to 63 characters. Without it the network is open.
- DGT_I2C_HZ = 100000  keeps the sensors on the board's own 100 kHz bus.
If settings.toml also sets up CircuitPython's own web tool on port 80
(CIRCUITPY_WIFI_SSID with CIRCUITPY_WEB_API_PASSWORD), the page is on port
8080 instead: http://192.168.4.1:8080
"""
import gc
import math
import os
import struct
import time
from errno import EAGAIN

import board
import socketpool
import usb_cdc
import wifi
from adafruit_adxl37x import ADXL375
from adafruit_lsm6ds import GyroRange, Rate
from adafruit_lsm6ds.lsm6ds3trc import LSM6DS3TRC

VERSION = "2.5.0"
G = 9.80665
PERIOD_NS = 10_000_000  # Target 100 samples/s.
PRE = 60                 # Up to 0.60 s of history.
WINDOW_NS = 5_000_000_000  # Recording time after the trigger.
ARM_TIMEOUT_NS = 3_600_000_000_000  # Keep elapsed microseconds within uint32.
RPM_PER_RAD_S = 30 / math.pi
TRIGGER_RPM = 75.0       # Spin about the disc's axis that starts a recording...
TRIGGER_RAD_S = TRIGGER_RPM / RPM_PER_RAD_S
TRIGGER_HOLD_NS = 100_000_000  # ...once it has lasted this long without a break.
WARN_RAD_S = math.radians(1900)
FORMAT = "<Iffffff"  # time in us, acceleration in g, gyro in rad/s
ROW = struct.calcsize(FORMAT)
CAPACITY = PRE + WINDOW_NS // PERIOD_NS + 2
HEADER = "t_ms,ax_g,ay_g,az_g,gx_rad_s,gy_rad_s,gz_rad_s,z_rpm,z_near_limit"
COLUMNS = 9
COMMANDS = "ARM STATUS DUMP CANCEL INFO BENCH"
STATES = ("IDLE", "ARMED", "RECORDING", "READY", "SENSOR_ERROR")  # Their places are the numbers a peek sends.
PEEK_HEAD = "<BBHIII"  # format 1, state, capture number, first row sent, rows held, trigger time in us
PEEK_ROWS = 64         # Most rows in one peek: under 2 kB, so it is sent in one or two steps.
GAUGE = 0x36                    # The MAX17048 battery gauge on the Feather.
GAUGE_VOLTS = 0x02              # Register: cell voltage, 78.125 uV a step.
GAUGE_PERCENT = 0x04            # Register: state of charge, 1/256 % a step.
GAUGE_EVERY_NS = 5_000_000_000  # The gauge is read at most this often.
LIVE_MARGIN_NS = 5_000_000  # While a live capture records, a network step starts only if the next sample is at least this far off.

# The fast recording (ARM FAST). Both chips are read directly here, register
# by register, because their drivers do not offer the FIFOs.
IMU_ADDRESS = 0x6A              # LSM6DS3TR-C
HIGH_ADDRESS = 0x53             # ADXL375
IMU_FIFO_CTRL3 = 0x08           # which readings go into the FIFO
IMU_FIFO_CTRL5 = 0x0A           # the FIFO's rate and mode
IMU_CTRL1_XL = 0x10             # accelerometer rate and range
IMU_CTRL2_G = 0x11              # gyro rate and range
IMU_FIFO_STATUS = 0x3A          # four bytes: words waiting, flags, place in the pattern
IMU_FIFO_DATA = 0x3E            # the oldest word; reading on keeps taking words
HIGH_BW_RATE = 0x2C             # data rate
HIGH_DATA = 0x32                # six bytes: one reading, the oldest in the FIFO
HIGH_FIFO_CTL = 0x38            # the FIFO's mode
HIGH_FIFO_STATUS = 0x39         # readings waiting
# (IMU readings a second, its rate code, high-g readings a second, its rate code)
FAST_ON_400_KHZ = (416, 6, 400, 0x0C)
FAST_ON_100_KHZ = (104, 4, 100, 0x0A)   # A slow bus has no time for more.
FAST_KEEP_S = 8                 # How far back the fast recording reaches.
FAST_AFTER_NS = 500_000_000     # It ends this long after the trigger.
IMU_SET = 12                    # Bytes in one IMU reading: gyro x, y, z, acceleration x, y, z.
HIGH_SET = 6                    # Bytes in one high-g reading: x, y, z.
IMU_KEEP = FAST_KEEP_S * 425    # Readings kept. A chip's clock can run a few percent fast.
HIGH_KEEP = FAST_KEEP_S * 410
IMU_DEPTH = 341                 # Readings the IMU's FIFO holds before it writes over the oldest.
HIGH_DEPTH = 32
DRAIN_MOST = 12                 # Most readings taken from one FIFO in one pass, so a pass stays short.
MARK = "<IIII"                  # IMU: time in us since arming, readings so far. High-g: the same.
MARK_SIZE = struct.calcsize(MARK)
MARKS = 128                     # Time marks kept...
MARK_EVERY = 10                 # ...one every this many passes: a tenth of a second.
GYRO_LSB = math.radians(0.070)  # rad/s in one count, at 2000 dps
IMU_G_LSB = 0.000488            # g in one count, at +/-16 g
HIGH_G_LSB = 0.049              # g in one count
# What /api/fast starts with: "DGF1", format 1, flags (1: 400 kHz bus, 2: a FIFO
# had to be started again part-way), capture number, trigger and end time in us
# since arming, the two nominal rates, readings held (IMU, high-g), readings
# taken since the start (IMU, high-g), times a FIFO overflowed (IMU, high-g),
# time marks, a spare, and what one count is worth (gyro, IMU acceleration,
# high-g acceleration).
FAST_HEAD = "<4sBBHIIHHIIIIHHHHfff"
FAST_HEAD_SIZE = struct.calcsize(FAST_HEAD)

SSID = "DGT-1"
WEB_ROOT = "www"            # The page files, in a folder next to this file.
MAX_CLIENTS = 4             # Browser connections open at once. The board has about eight sockets.
REQUEST_LIMIT = 4096        # Bytes. A browser's request is well under 1 kB.
BODY_LIMIT = 256            # Bytes. A command is a few characters.
CHUNK = 1024                # Bytes of a file sent in one step.
SILENT_NS = 5_000_000_000   # A connection that gets nowhere for this long is closed.
LOOK_NS = 20_000_000        # While armed with no browser connected, look for one this often.
RETRY_NS = 30_000_000_000   # While Wi-Fi is down, try to start it again this often.
USB_WRITE_S = 2             # A computer that takes no USB data for this long has stopped reading.
TEXT = "text/plain; charset=utf-8"
BINARY = "application/octet-stream"
TYPES = {
    "html": "text/html; charset=utf-8",
    "css": "text/css; charset=utf-8",
    "js": "text/javascript; charset=utf-8",  # A browser refuses a module with any other type.
    "json": "application/json",
    "svg": "image/svg+xml",
    "png": "image/png",
    "ico": "image/x-icon",
    "txt": TEXT,
}


class Capture:
    def __init__(self):
        self.data = bytearray(ROW * CAPACITY)
        self.state = "IDLE"
        self.head = self.count = 0  # head too: a peek can come before the first arm.
        self.partial = False  # Recording was cut short by a sensor error.
        self.dumped = False   # A DUMP of this capture reached the browser's connection whole.
        self.confirm = False  # User was warned that ARM discards this capture.
        self.live = False     # Armed with ARM LIVE: requests are answered while it records.
        self.number = 0       # Goes up with every arm, so a page can tell a new capture from the last.
        self.trigger_us = 0
        self.spun = None      # When the spin now being read went over TRIGGER_RPM. None while it is under.

    def arm(self, now, live=False):
        self.start = now
        self.head = self.count = 0
        self.partial = self.dumped = self.confirm = False
        self.live = live
        self.number = (self.number + 1) & 0xFFFF
        self.trigger_us = 0
        self.spun = None
        self.state = "ARMED"

    def sample(self, now, accel, gyro):
        # Plain divisions: no generator object to allocate on every sample.
        ax = accel[0] / G
        ay = accel[1] / G
        az = accel[2] / G
        gx, gy, gz = gyro
        if self.state == "ARMED":
            # A throw leaves the disc spinning; a knock or a flick of the wrist
            # does not. So the acceleration plays no part in starting.
            if abs(gz) < TRIGGER_RAD_S:
                self.spun = None
            elif self.spun is None:
                self.spun = now
            if self.spun is not None and now - self.spun >= TRIGGER_HOLD_NS:
                self.trigger_us = (now - self.start) // 1000
                self.end = now + WINDOW_NS
                self.state = "RECORDING"
            elif self.count == PRE:
                self.head = (self.head + 1) % CAPACITY
                self.count -= 1
        slot = (self.head + self.count) % CAPACITY
        struct.pack_into(FORMAT, self.data, ROW * slot, (now-self.start)//1000,
                         ax, ay, az, gx, gy, gz)
        self.count += 1
        if self.state == "RECORDING" and (now >= self.end or self.count == CAPACITY):
            self.state = "READY"

    def rows(self):
        for i in range(self.count):
            offset = ROW * ((self.head + i) % CAPACITY)
            yield struct.unpack_from(FORMAT, self.data, offset)

    def peek(self, first):
        """The state and up to PEEK_ROWS rows from row `first`, as they are
        held in memory. Rows are numbered from the trigger on: before it the
        oldest row is still being replaced, so none are sent."""
        held = self.count if self.state in ("RECORDING", "READY") else 0
        first = min(max(first, 0), held)
        count = min(held - first, PEEK_ROWS)
        head = struct.pack(PEEK_HEAD, 1, STATES.index(self.state), self.number, first, held,
                           self.trigger_us if held else 0)
        start = (self.head + first) % CAPACITY
        end = start + count
        view = memoryview(self.data)
        if end <= CAPACITY:
            return head + bytes(view[ROW * start:ROW * end])
        # The capture runs off the end of the buffer and carries on from its start.
        return head + bytes(view[ROW * start:]) + bytes(view[:ROW * (end - CAPACITY)])

    def summary(self):
        peak_g = peak_rpm = 0.0
        limited = False
        largest_gap = 0
        previous = None
        for t, ax, ay, az, gx, gy, gz in self.rows():
            peak_g = max(peak_g, math.sqrt(ax*ax + ay*ay + az*az))
            peak_rpm = max(peak_rpm, abs(gz)*RPM_PER_RAD_S)
            limited |= abs(gz) >= WARN_RAD_S
            if previous is not None:
                largest_gap = max(largest_gap, t - previous)
            previous = t
        spin = "NEAR_LIMIT" if limited else "%.1f" % peak_rpm
        return "READY samples=%d peak_g=%.2f peak_abs_rpm=%s max_gap_ms=%.1f%s" % (
            self.count, peak_g, spin, largest_gap / 1000,
            " partial=1" if self.partial else "")


class Fast:
    """The fast recording: both sensors' FIFOs, emptied into two rings that
    keep the last FAST_KEEP_S seconds. Everything is read straight into
    memory set aside at power-up, so a pass allocates nothing."""

    def __init__(self):
        self.imu = bytearray(IMU_SET * IMU_KEEP)
        self.high = bytearray(HIGH_SET * HIGH_KEEP)
        self.marks = bytearray(MARK_SIZE * MARKS)
        self.register = bytearray(1)
        self.pair = bytearray(2)
        self.status = bytearray(4)
        self.bus = None
        self.on = False         # The FIFOs are running.
        self.held = False       # A finished fast recording is in memory.
        self.number = 0         # The capture it belongs to.
        self.serial = 0         # Goes up whenever the rings are started afresh.
        self.gyro = self.accel = None   # The newest readings, as the drivers would give them.
        self.saved = None       # The sensors' settings before the fast recording changed them.

    # One register at a time ---------------------------------------------------
    def put(self, address, register, value):
        self.pair[0] = register
        self.pair[1] = value
        if not self.bus.try_lock():
            raise OSError("the I2C bus is busy")
        try:
            self.bus.writeto(address, self.pair)
        finally:
            self.bus.unlock()

    def get(self, address, register, into, start, end):
        self.register[0] = register
        if not self.bus.try_lock():
            raise OSError("the I2C bus is busy")
        try:
            self.bus.writeto_then_readfrom(address, self.register, into, in_start=start, in_end=end)
        finally:
            self.bus.unlock()

    def one(self, address, register):
        self.get(address, register, self.status, 0, 1)
        return self.status[0]

    # Starting and stopping ------------------------------------------------------
    def start(self, bus, quick, start):
        """Sets both sensors filling their FIFOs. `start` is the capture's own
        start time, which the time marks count from. Raises what the bus raises."""
        self.bus = bus
        self.quick = quick
        self.imu_hz, imu_code, self.high_hz, high_code = FAST_ON_400_KHZ if quick else FAST_ON_100_KHZ
        self.held = False
        self.serial += 1
        self.began = start
        self.imu_at = self.imu_count = self.imu_total = self.imu_lost = 0
        self.high_at = self.high_count = self.high_total = self.high_lost = 0
        self.mark_at = self.mark_count = self.passes = 0
        self.broken = False
        self.gyro = self.accel = None
        self.imu_mode = (imu_code << 3) | 0x06          # at the gyro's rate, writing over the oldest when full
        self.saved = (self.one(IMU_ADDRESS, IMU_CTRL1_XL), self.one(IMU_ADDRESS, IMU_CTRL2_G),
                      self.one(HIGH_ADDRESS, HIGH_BW_RATE))
        self.on = True                                  # From here on, stop() has something to undo.
        self.put(IMU_ADDRESS, IMU_FIFO_CTRL5, 0x00)     # Off, which also empties it.
        self.put(IMU_ADDRESS, IMU_CTRL1_XL, (imu_code << 4) | 0x04)   # +/-16 g
        self.put(IMU_ADDRESS, IMU_CTRL2_G, (imu_code << 4) | 0x0C)    # 2000 dps
        self.put(IMU_ADDRESS, IMU_FIFO_CTRL3, 0x09)     # The gyro and the accelerometer, every reading.
        self.put(HIGH_ADDRESS, HIGH_FIFO_CTL, 0x00)
        self.put(HIGH_ADDRESS, HIGH_BW_RATE, high_code)
        self.put(IMU_ADDRESS, IMU_FIFO_CTRL5, self.imu_mode)
        self.put(HIGH_ADDRESS, HIGH_FIFO_CTL, 0x80)     # Stream: keeps the newest 32.

    def stop(self):
        """Turns the FIFOs off and puts the sensors' settings back. Never
        raises: True if the sensors took it, False if they have to be started
        again before they can be trusted."""
        if not self.on:
            return True
        self.on = False
        try:
            self.put(IMU_ADDRESS, IMU_FIFO_CTRL5, 0x00)
            self.put(HIGH_ADDRESS, HIGH_FIFO_CTL, 0x00)
            self.put(IMU_ADDRESS, IMU_CTRL1_XL, self.saved[0])
            self.put(IMU_ADDRESS, IMU_CTRL2_G, self.saved[1])
            self.put(HIGH_ADDRESS, HIGH_BW_RATE, self.saved[2])
            return True
        except Exception as error:
            print("The sensors were not put back after the fast recording: %s" % error)
            return False

    def finish(self, number, trigger_us, now):
        """The fast recording is complete and belongs to this capture."""
        self.number = number
        self.trigger_us = trigger_us
        self.end_us = (now - self.began) // 1000
        self.held = True
        print("Fast recording: IMU %d readings at %d a second, high-g %d at %d, on a %d kHz bus. "
              "FIFO overflows: IMU %d, high-g %d.%s" % (
                  self.imu_count, self.imu_hz, self.high_count, self.high_hz, 400 if self.quick else 100,
                  self.imu_lost, self.high_lost, " A FIFO was started again part-way." if self.broken else ""))

    # One pass ---------------------------------------------------------------------
    def drain(self):
        """Empties both FIFOs into the rings, at most DRAIN_MOST readings each.
        Raises what the bus raises."""
        # The IMU: how many words wait, whether any were lost, and whether the
        # next word is the first of a reading.
        imu_ns = time.monotonic_ns()
        self.get(IMU_ADDRESS, IMU_FIFO_STATUS, self.status, 0, 4)
        waiting = (self.status[0] | ((self.status[1] & 0x07) << 8)) // 6
        if self.status[1] & 0x40:
            self.imu_lost += 1
        if self.status[2] | (self.status[3] & 0x03):
            # Out of step: a word was lost on the way. Start the FIFO afresh
            # rather than keep readings whose axes are mixed up.
            self.put(IMU_ADDRESS, IMU_FIFO_CTRL5, 0x00)
            self.put(IMU_ADDRESS, IMU_FIFO_CTRL5, self.imu_mode)
            self.broken = True
            waiting = 0
        imu_seen = self.imu_total + waiting
        take = min(waiting, DRAIN_MOST, IMU_KEEP - self.imu_at)   # Never past the end of the ring in one read.
        if take:
            start = IMU_SET * self.imu_at
            self.get(IMU_ADDRESS, IMU_FIFO_DATA, self.imu, start, start + IMU_SET * take)
            newest = struct.unpack_from("<hhh", self.imu, start + IMU_SET * (take - 1))
            self.gyro = (newest[0] * GYRO_LSB, newest[1] * GYRO_LSB, newest[2] * GYRO_LSB)
            self.imu_at = (self.imu_at + take) % IMU_KEEP
            self.imu_total += take
            self.imu_count = min(self.imu_count + take, IMU_KEEP)
        # The high-g sensor: one reading comes out of its FIFO each time its
        # six data bytes are read.
        high_ns = time.monotonic_ns()
        waiting = self.one(HIGH_ADDRESS, HIGH_FIFO_STATUS) & 0x3F
        if waiting >= HIGH_DEPTH:
            self.high_lost += 1
        high_seen = self.high_total + waiting
        take = min(waiting, DRAIN_MOST)
        for _ in range(take):
            start = HIGH_SET * self.high_at
            self.get(HIGH_ADDRESS, HIGH_DATA, self.high, start, start + HIGH_SET)
            self.high_at = (self.high_at + 1) % HIGH_KEEP
        if take:
            newest = struct.unpack_from("<hhh", self.high, HIGH_SET * ((self.high_at - 1) % HIGH_KEEP))
            scale = HIGH_G_LSB * G
            self.accel = (newest[0] * scale, newest[1] * scale, newest[2] * scale)
            self.high_total += take
            self.high_count = min(self.high_count + take, HIGH_KEEP)
        # Now and then, note how many readings each chip had made by when. The
        # chips' clocks are a little off; these marks put both on the pod's.
        if self.passes % MARK_EVERY == 0:
            struct.pack_into(MARK, self.marks, MARK_SIZE * self.mark_at,
                             (imu_ns - self.began) // 1000, imu_seen, (high_ns - self.began) // 1000, high_seen)
            self.mark_at = (self.mark_at + 1) % MARKS
            self.mark_count = min(self.mark_count + 1, MARKS)
        self.passes += 1

    # Handing it over ----------------------------------------------------------------
    def size(self):
        return FAST_HEAD_SIZE + MARK_SIZE * self.mark_count + IMU_SET * self.imu_count + HIGH_SET * self.high_count

    def pieces(self):
        """Where the recording lies in memory, oldest first: (buffer, start, end) each."""
        head = struct.pack(FAST_HEAD, b"DGF1", 1, (1 if self.quick else 0) | (2 if self.broken else 0), self.number,
                           self.trigger_us, self.end_us, self.imu_hz, self.high_hz, self.imu_count, self.high_count,
                           self.imu_total, self.high_total, self.imu_lost, self.high_lost, self.mark_count, 0,
                           GYRO_LSB, IMU_G_LSB, HIGH_G_LSB)
        found = [(head, 0, len(head))]
        for buffer, size, at, count, keep in ((self.marks, MARK_SIZE, self.mark_at, self.mark_count, MARKS),
                                              (self.imu, IMU_SET, self.imu_at, self.imu_count, IMU_KEEP),
                                              (self.high, HIGH_SET, self.high_at, self.high_count, HIGH_KEEP)):
            first = (at - count) % keep
            if first + count <= keep:
                found.append((buffer, size * first, size * (first + count)))
            else:
                # It runs off the end of the ring and carries on from its start.
                found.append((buffer, size * first, size * keep))
                found.append((buffer, 0, size * (first + count - keep)))
        return found

    def reader(self):
        return FastReader(self)


class FastReader:
    """The fast recording as something the web server can read like a file, a
    piece at a time, so 60 kB never has to be copied in one go."""

    def __init__(self, fast):
        self.fast = fast
        self.serial = fast.serial
        self.pieces = fast.pieces()
        self.at = 0

    def read(self, most):
        if self.serial != self.fast.serial:
            return b""   # The pod was armed again: what is in memory is no longer this recording.
        while self.pieces:
            buffer, start, end = self.pieces[0]
            if self.at >= end - start:
                self.pieces.pop(0)
                self.at = 0
                continue
            piece = bytes(memoryview(buffer)[start + self.at:min(end, start + self.at + most)])
            self.at += len(piece)
            return piece
        return b""

    def close(self):
        self.pieces = []


def parse_request(data):
    """(method, path, body) once a whole HTTP request has arrived, else None.
    Raises ValueError for anything a browser would not send."""
    end = data.find(b"\r\n\r\n")
    if end < 0:
        if len(data) > REQUEST_LIMIT:
            raise ValueError("request too long")
        return None
    lines = data[:end].split(b"\r\n")
    parts = lines[0].split(b" ")
    if len(parts) != 3 or not parts[2].startswith(b"HTTP/"):
        raise ValueError("not HTTP")
    length = 0
    for line in lines[1:]:
        if line[:15].lower() == b"content-length:":
            length = int(str(line[15:], "utf-8"))
    if not 0 <= length <= BODY_LIMIT:
        raise ValueError("body too long")
    body = data[end + 4:]
    if len(body) < length:
        return None
    return parts[0], str(parts[1], "utf-8"), body[:length]


def peek_from(query):
    """The row number in from=N. Anything else means from the first row."""
    for item in query.split("&"):
        if item.startswith("from="):
            try:
                return int(item[5:])
            except ValueError:
                pass
    return 0


def page_file(path):
    """The response for one file of the page: (status, type, body, file, size, done)."""
    if path == "/":
        path = "/index.html"
    name = WEB_ROOT + path
    try:
        if ".." in path or not path.startswith("/"):
            raise OSError  # Only what is inside the page folder is served.
        info = os.stat(name)
        if info[0] & 0x4000:
            raise OSError  # A folder.
        source = open(name, "rb")
    except OSError:
        message = "Not found."
        if path == "/index.html":
            message = "The page files are not on the pod. Copy the www folder next to code.py on CIRCUITPY."
        return "404 Not Found", TEXT, (message + "\r\n").encode(), None, 0, None
    kind = TYPES.get(name[name.rfind(".") + 1:], "application/octet-stream")
    return "200 OK", kind, b"", source, info[6], None


class Battery:
    """The battery gauge on the Feather. It shares the I2C bus with the
    sensors, so it is only read when the pod is not sampling, and nothing
    here raises: a pod whose gauge is missing or silent still records."""

    def __init__(self):
        self.bus = None
        self.found = False
        self.volts = self.percent = None
        self.read_at = None   # When the gauge was last read, or tried.
        self.silent = False   # Its last read failed, and USB has been told.
        self.two = bytearray(2)

    def register(self, number):
        """One 16-bit register, most significant byte first."""
        if not self.bus.try_lock():
            raise OSError("the I2C bus is busy")
        try:
            self.bus.writeto_then_readfrom(GAUGE, bytes((number,)), self.two)
        finally:
            self.bus.unlock()
        return (self.two[0] << 8) | self.two[1]

    def start(self, bus, now):
        """Look for the gauge, once, and say on USB what is there."""
        if self.bus is not None:
            return
        self.bus = bus
        print("Looking for the battery gauge.")  # If this is the last line on USB, the I2C bus is stuck.
        try:
            if not bus.try_lock():
                raise OSError("the I2C bus is busy")
            try:
                seen = bus.scan()
            finally:
                bus.unlock()
            self.found = GAUGE in seen
            if self.found and self.reading(now, False):
                print("Battery gauge MAX17048: %.2f V, %d %%." % (self.volts, round(self.percent)))
            elif not self.found:
                print("No battery gauge at 0x36. I2C devices found: %s." % " ".join(["0x%02x" % a for a in seen]))
                if 0x0B in seen:
                    print("0x0b is the older LC709203F gauge, which this firmware does not read.")
        except Exception as error:
            print("Battery gauge not looked for: %s" % error)

    def reading(self, now, sampling):
        """(volts, percent), or None. Reads the gauge if the last reading is
        old and the pod is not sampling; otherwise repeats the last one."""
        if not self.found:
            return None
        if not sampling and (self.read_at is None or now - self.read_at >= GAUGE_EVERY_NS):
            self.read_at = now
            try:
                volts = self.register(GAUGE_VOLTS) * 78.125e-6
                percent = self.register(GAUGE_PERCENT) / 256
                self.volts, self.percent = volts, percent
                self.silent = False
            except Exception as error:
                self.volts = self.percent = None
                if not self.silent:
                    self.silent = True
                    print("Battery gauge did not answer: %s" % error)
        if self.volts is None:
            return None
        return self.volts, self.percent


def heard(peer):
    """How strongly the pod hears the phone at this address, in dBm, or None.
    With one phone joined it is that phone, whatever its address."""
    try:
        stations = wifi.radio.stations_ap  # Not in every CircuitPython.
        if not stations:
            return None
        for station in stations:
            if str(station.ipv4_address) == peer:
                return station.rssi
        if len(stations) == 1:
            return stations[0].rssi
    except Exception:
        pass
    return None


class Client:
    """One browser connection: a request coming in, then its response going out."""

    def __init__(self, sock, now, peer=None):
        self.sock = sock
        self.peer = peer   # The address it came from.
        self.active = now  # When it last got anywhere.
        self.inbox = b""   # The request so far.
        self.out = None    # The rest of the piece being sent. None until there is a response.
        self.file = None   # An open file the following pieces come from.
        self.done = None   # Called once the whole response has been handed to the radio.


class Server:
    """A small web server that never waits. Every socket is non-blocking, so
    a slow or silent browser cannot hold up the sampling loop or another
    browser. Each connection carries one request and is then closed."""

    def __init__(self, pool, port, respond):
        self.respond = respond
        self.clients = []
        self.scratch = bytearray(512)
        self.listener = pool.socket(pool.AF_INET, pool.SOCK_STREAM)
        self.listener.bind(("", port))  # Every network the board is on.
        self.listener.listen(MAX_CLIENTS)
        self.listener.settimeout(0)

    def poll(self, everyone):
        """One pass. Returns True if anything moved. With everyone, each
        connection takes a step. Without, the pass ends at the first step
        that got somewhere, so that a sample is never kept waiting."""
        now = time.monotonic_ns()
        moved = self.accept(now)
        for client in tuple(self.clients):
            if self.step(client, now):
                moved = True
                if not everyone:
                    if client in self.clients:  # The others go first next time.
                        self.clients.remove(client)
                        self.clients.append(client)
                    break
        return moved

    def accept(self, now):
        if len(self.clients) >= MAX_CLIENTS:
            return False
        try:
            sock, peer = self.listener.accept()
        except OSError as error:
            if error.errno != EAGAIN:
                raise
            return False  # Nobody is waiting.
        sock.settimeout(0)
        self.clients.append(Client(sock, now, peer[0] if peer else None))
        return True

    def step(self, client, now):
        """Moves one connection forward without waiting. True if it moved."""
        try:
            moved = self.read(client) if client.out is None else self.write(client)
        except OSError as error:
            if error.errno != EAGAIN:
                self.drop(client)  # The browser has gone.
                return True
            moved = False  # Nothing has arrived yet, or the radio's buffer is full.
        if moved:
            client.active = now
        elif now - client.active > SILENT_NS:
            self.drop(client)
        return moved

    def read(self, client):
        count = client.sock.recv_into(self.scratch, len(self.scratch))
        if not count:
            self.drop(client)  # Closed by the browser.
            return True
        client.inbox += bytes(self.scratch[:count])
        try:
            request = parse_request(client.inbox)
        except ValueError:
            self.reply(client, "400 Bad Request", TEXT, b"Not a request this pod understands.\r\n")
            return True
        if request is not None:
            # The whole request has been read, so closing after the response
            # cannot cut the connection short and lose the response.
            method, path, body = request
            self.reply(client, *self.respond(method, path, body, client.peer))
        return True

    def reply(self, client, status, kind, body, source=None, size=0, done=None):
        head = ("HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\n"
                "Cache-Control: no-store\r\nConnection: close\r\n\r\n") % (
                    status, kind, len(body) if source is None else size)
        client.out = memoryview(head.encode() + body)
        client.file = source
        client.done = done

    def write(self, client):
        if len(client.out) == 0 and client.file is not None:
            piece = client.file.read(CHUNK)
            if piece:
                client.out = memoryview(piece)
            else:
                client.file.close()
                client.file = None
        if len(client.out):
            sent = client.sock.send(client.out)  # Takes what the radio's buffer has room for.
            client.out = client.out[sent:]
            if len(client.out) or client.file is not None:
                return sent > 0
        # Everything has been handed to the radio. Closing sends what is queued.
        done = client.done
        self.drop(client)
        if done:
            done()
        return True

    def drop(self, client):
        if client in self.clients:
            self.clients.remove(client)
        try:
            if client.file is not None:
                client.file.close()
            client.sock.close()
        except OSError:
            pass

    def close(self):
        """Lets go of every socket, so that a new server can take the port."""
        for client in tuple(self.clients):
            self.drop(client)
        try:
            self.listener.close()
        except OSError:
            pass


def web_port():
    """Port 80, unless CircuitPython's own web tool is set up in settings.toml
    and has it. That tool listens whenever the board manages to join the
    Wi-Fi named there, so the page moves to 8080 for good, not only then."""
    if os.getenv("CIRCUITPY_WIFI_SSID") and os.getenv("CIRCUITPY_WEB_API_PASSWORD"):
        if str(os.getenv("CIRCUITPY_WEB_API_PORT") or 80) == "80":
            return 8080
    return 80


def start_network():
    """Starts the pod's own Wi-Fi network. Returns the socket pool."""
    wifi.radio.enabled = True  # Off if the board tried and failed to join the Wi-Fi in settings.toml.
    password = str(os.getenv("DGT_WIFI_PASSWORD") or "")
    if password and not 8 <= len(password) <= 63:
        print("DGT_WIFI_PASSWORD must be 8 to 63 characters. Starting the network without a password.")
        password = ""
    wifi.radio.start_ap(SSID, password)
    for _ in range(60):
        if wifi.radio.ap_active:
            break
        time.sleep(0.05)
    else:
        raise RuntimeError("The Wi-Fi network did not start.")
    print("Wi-Fi network %s is up, %s." % (SSID, "with a password" if password else "with no password"))
    return socketpool.SocketPool(wifi.radio)


def explain(error):
    """Prints an error nobody expected, with where it came from if possible."""
    try:
        import traceback
        traceback.print_exception(error)
    except Exception:
        print(repr(error))


def run():
    print("DGT-1 firmware " + VERSION)
    port = web_port()
    capture = Capture()
    battery = Battery()
    fast = Fast()
    bus = None           # The sensors' I2C bus, once one has opened.
    quick = False        # It runs at 400 kHz.
    slow_only = str(os.getenv("DGT_I2C_HZ") or "") == "100000"   # Never try 400 kHz.
    high_g = imu = None  # Both stay None until both sensors have started.
    fault = None         # Why they have not started, as text for SENSOR_ERROR.
    due = 0
    look = 0             # When to look for a waiting browser next, while armed.
    notice = None        # A line the pod has to say. It is the answer to the next STATUS.
    suspect = False      # A sensor read failed, so the sensors' settings cannot be trusted.
    server = None        # The web server. None while Wi-Fi is down.
    page = None          # The page's address, once Wi-Fi is up.
    retry = 0            # When to try Wi-Fi again, while it is down.
    wifi_error = None    # Last Wi-Fi failure printed, so that it is printed once.
    usb = usb_cdc.console  # The USB serial port. None if it was switched off in boot.py.
    command = bytearray()  # The line arriving on USB.
    discard = False        # That line is too long to be a command.
    if usb is not None:
        usb.write_timeout = USB_WRITE_S  # The default is to wait for ever.

    def start_sensors():
        """Start both sensors. Returns True when they are ready. Otherwise
        fault names each part that did not start, and why."""
        nonlocal high_g, imu, fault, suspect, bus, quick, slow_only
        high_g = imu = None
        fast.on = False   # Whatever the FIFOs were doing, the drivers set the sensors up afresh.
        print("Starting sensors.")  # If this is the last line on USB, a driver hung.
        while True:
            try:
                if bus is None or not quick:
                    bus, quick = open_bus()
            except Exception as error:
                fault = "I2C bus did not start: %s" % error
                return False
            problems = []
            new_high_g = new_imu = None
            try:
                new_high_g = ADXL375(bus)
            except Exception as error:
                problems.append("ADXL375 did not start: %s" % error)
            try:
                new_imu = LSM6DS3TRC(bus)
                new_imu.gyro_range = GyroRange.RANGE_2000_DPS
                new_imu.gyro_data_rate = Rate.RATE_104_HZ
            except Exception as error:
                problems.append("LSM6DS3TR-C did not start: %s" % error)
            if len(problems) == 2 and quick:
                # Neither sensor answers at 400 kHz. Long or poor cables can do
                # that, so try once more on the board's own, slower bus.
                print("The sensors did not start on the 400 kHz bus. Trying the board's own bus.")
                try:
                    bus.deinit()
                except Exception:
                    pass
                bus = None
                slow_only = True
                continue
            break
        # After the drivers, so that "Starting sensors." stays the last line
        # on USB when one of them hangs.
        battery.start(bus, time.monotonic_ns())
        if problems:
            fault = "; ".join(problems)
            return False
        high_g, imu, fault = new_high_g, new_imu, None
        suspect = False
        return True

    def open_bus():
        """The sensors' I2C bus and whether it runs at 400 kHz. A fast
        recording at 400 readings a second needs the quicker bus; everything
        else works on either."""
        if not slow_only:
            try:
                import busio
                opened = busio.I2C(board.SCL, board.SDA, frequency=400000)
                print("Sensors on a 400 kHz I2C bus.")
                return opened, True
            except Exception as error:
                print("A 400 kHz I2C bus did not open (%s). Using the board's own bus." % error)
        opened = board.STEMMA_I2C()
        print("Sensors on the board's own I2C bus. A fast recording runs at %d and %d readings a second."
              % (FAST_ON_100_KHZ[0], FAST_ON_100_KHZ[2]))
        return opened, False

    def end_fast(keep):
        """Stops the fast recording, if one is running. With keep, it is the
        capture's; without, it is thrown away."""
        nonlocal suspect
        if not fast.on:
            return
        if not fast.stop():
            suspect = True   # The next ARM starts the sensors again.
        if keep:
            fast.finish(capture.number, capture.trigger_us, time.monotonic_ns())

    def dispatch(cmd, out, after):
        """Handles one command. The reply lines go on out. Anything to do once
        the reply has reached the browser's connection goes on after."""
        nonlocal notice, suspect
        if cmd in (b"ARM", b"ARM LIVE", b"ARM FAST", b"ARM LIVE FAST") and capture.state != "RECORDING":
            if capture.state == "READY" and not (capture.dumped or capture.confirm):
                capture.confirm = True
                out.append("UNSAVED capture not dumped. Send ARM again to discard.")
                return
            # After any sensor fault the sensors are started again. One that lost
            # power comes back switched off and would read zeros for ever.
            if (high_g is None or suspect) and not start_sensors():
                # Still no sensors. Say why, then refuse in the usual words.
                capture.state = "SENSOR_ERROR"
                notice = None  # The reason is in this reply.
                out.append("SENSOR_ERROR " + fault)
                out.append("State SENSOR_ERROR. Commands: " + COMMANDS)
                return
            notice = None
            end_fast(False)      # Armed again while already armed with FAST.
            fast.held = False    # The capture being discarded takes its fast recording with it.
            gc.collect()
            capture.arm(time.monotonic_ns(), cmd.startswith(b"ARM LIVE"))
            if cmd.endswith(b" FAST"):
                try:
                    fast.start(bus, quick, capture.start)
                except Exception as error:  # An I2C error, or anything else the bus raises.
                    end_fast(False)
                    suspect = True
                    capture.state = "SENSOR_ERROR"
                    out.append("SENSOR_ERROR fast recording did not start: %s" % error)
                    out.append("State SENSOR_ERROR. Commands: " + COMMANDS)
                    return
            out.append("ARMED")
        elif cmd == b"CANCEL" and capture.state == "ARMED":
            end_fast(False)
            capture.state = "IDLE"
            out.append("IDLE")
        elif cmd == b"STATUS":
            if notice is not None:
                # The waiting line starts with the state, so it is the answer.
                # It stops waiting once this reply has got through.
                told = notice

                def heard():
                    nonlocal notice
                    if notice is told:
                        notice = None

                after.append(heard)
                out.append(told)
            elif capture.state == "READY":
                out.append(capture.summary())
            elif high_g is None:
                out.append("SENSOR_ERROR " + fault)  # Names the part that did not start.
            else:
                out.append(capture.state)
        elif cmd == b"DUMP" and capture.state == "READY":
            out.append(HEADER)
            for t, ax, ay, az, gx, gy, gz in capture.rows():
                flag = abs(gz) >= WARN_RAD_S
                rpm = "" if flag else "%.2f" % (gz*RPM_PER_RAD_S)
                out.append("%.3f,%.3f,%.3f,%.3f,%.4f,%.4f,%.4f,%s,%d" %
                           ((t-capture.trigger_us)/1000, ax, ay, az, gx, gy, gz, rpm, flag))
            out.append("END")
            sent = capture.start

            def downloaded():
                # Only if the capture that was sent is still the one held.
                if capture.state == "READY" and capture.start == sent:
                    capture.dumped = True

            after.append(downloaded)
        elif cmd == b"INFO":
            out.append(info())
        elif cmd == b"BENCH" and capture.state not in ("ARMED", "RECORDING"):
            # How many full two-sensor reads fit in one second, with nothing
            # else running. Shows how far the sample rate could be raised.
            if high_g is None:
                out.append("SENSOR_ERROR " + fault)
                return
            reads = 0
            stop = time.monotonic_ns() + 1000000000
            try:
                while time.monotonic_ns() < stop:
                    high_g.acceleration
                    imu.gyro
                    reads += 1
                out.append("BENCH reads_per_s=%d" % reads)
            except Exception as error:  # An I2C error, or anything else a driver raises.
                suspect = True
                out.append("SENSOR_ERROR %s" % error)
        else:
            out.append("State " + capture.state + ". Commands: " + COMMANDS)

    def info():
        return "DGT-1 fw=%s target_hz=%d window_s=%d pre=%d cols=%d live=1 vitals=1 fast=1" % (
            VERSION, 1000000000 // PERIOD_NS, WINDOW_NS // 1000000000, PRE, COLUMNS)

    def vitals(peer):
        """Battery level and how strongly the pod hears the phone that asked."""
        words = ["VITALS"]
        level = battery.reading(time.monotonic_ns(), capture.state in ("ARMED", "RECORDING"))
        if level:
            words.append("bat_v=%.2f" % level[0])
            words.append("bat_pct=%.1f" % level[1])
        rssi = heard(peer)
        if rssi is not None:
            words.append("rssi=%d" % rssi)
        return (" ".join(words) + "\r\n").encode()

    def respond(method, path, body, peer=None):
        """What to send back for one request: (status, type, body, file, size, done)."""
        parts = path.split("?")
        path = parts[0]
        if path == "/api/cmd":
            if method != b"POST":
                return "405 Method Not Allowed", TEXT, b"Send commands with POST.\r\n", None, 0, None
            out = []
            after = []
            for raw in body.replace(b"\r", b"\n").split(b"\n"):
                cmd = raw.strip().upper()
                if cmd and len(raw) <= 32:  # A longer line is dropped without a reply.
                    dispatch(cmd, out, after)

            def done():
                for act in after:
                    act()

            return "200 OK", TEXT, "".join([line + "\r\n" for line in out]).encode(), None, 0, done
        if method != b"GET":
            return "405 Method Not Allowed", TEXT, b"Only GET here.\r\n", None, 0, None
        if path == "/api/hello":
            return "200 OK", TEXT, (info() + "\r\n").encode(), None, 0, None
        if path == "/api/vitals":
            return "200 OK", TEXT, vitals(peer), None, 0, None
        if path == "/api/peek":
            return "200 OK", BINARY, capture.peek(peek_from(parts[1] if len(parts) > 1 else "")), None, 0, None
        if path == "/api/fast":
            if not fast.held or capture.state != "READY" or fast.number != capture.number:
                return "404 Not Found", TEXT, b"The pod holds no fast recording.\r\n", None, 0, None
            return "200 OK", BINARY, b"", fast.reader(), fast.size(), None
        return page_file(path)

    def address(ip):
        return "http://%s%s" % (ip, "" if port == 80 else ":%d" % port)

    def start_wifi(now):
        """Brings up the pod's network and its web server. If that fails, the
        reason is printed once, the pod carries on over USB, and this is tried
        again later."""
        nonlocal server, page, retry, wifi_error
        try:
            server = Server(start_network(), port, respond)
        except Exception as error:  # Whatever the radio raises. USB does not depend on it.
            if str(error) != wifi_error:
                wifi_error = str(error)
                print("Wi-Fi did not start: %s" % wifi_error)
                print("USB still works. Trying Wi-Fi again every %d seconds." % (RETRY_NS // 1000000000))
            retry = now + RETRY_NS
            return
        wifi_error = None
        page = address(wifi.radio.ipv4_address_ap)
        print("Page: " + page)
        if wifi.radio.ipv4_address:
            print("Also on the Wi-Fi this board joined: " + address(wifi.radio.ipv4_address))

    def stop_wifi(error, now):
        """The web server failed in a way nobody expected. Restarting the
        program would erase a throw that has not been downloaded, so only the
        server is given up; USB carries on, and Wi-Fi is tried again later."""
        nonlocal server, retry
        print("Wi-Fi stopped on an unexpected error:")
        explain(error)
        print("USB still works. Trying Wi-Fi again in %d seconds." % (RETRY_NS // 1000000000))
        server.close()
        server = None
        retry = now + RETRY_NS

    def serve_usb():
        """Takes commands arriving on the USB serial port, one per line, and
        answers them there. Never waits: it reads only what has arrived."""
        nonlocal command, discard
        if usb is None:
            return
        waiting = usb.in_waiting
        if not waiting:
            return
        for char in usb.read(min(64, waiting)):
            if char in (10, 13):
                if command and not discard:
                    out = []
                    after = []
                    dispatch(bytes(command).strip().upper(), out, after)
                    for line in out:
                        data = (line + "\r\n").encode()
                        if usb.write(data) != len(data):
                            break  # The computer has stopped reading. Nothing counts as delivered.
                    else:
                        for act in after:
                            act()
                command = bytearray()
                discard = False
            elif len(command) < 32:
                command.append(char)
            else:
                discard = True

    # The network before the sensors, so the pod can be reached even if a
    # sensor driver never returns. A sensor fault is then reported on the page.
    start_wifi(time.monotonic_ns())
    try:
        os.stat(WEB_ROOT + "/index.html")
    except OSError:
        print("The page files are missing. Copy the www folder next to code.py on CIRCUITPY.")
    if start_sensors():
        if server is None:
            print("DGT-1 ready. Wi-Fi is down: connect over USB.")
        else:
            print("DGT-1 ready. Join the Wi-Fi network %s and open %s" % (SSID, page))
    else:
        capture.state = "SENSOR_ERROR"
        notice = "SENSOR_ERROR " + fault
        print("DGT-1 " + notice)
        print("STATUS reports this fault; ARM tries the sensors again.")
    while True:
        now = time.monotonic_ns()
        if capture.state in ("ARMED", "RECORDING") and now >= due:
            # Stay on a fixed 10 ms grid so loop lateness does not stretch the
            # period; resync if more than one period behind (or just armed).
            due = now + PERIOD_NS if now - due > PERIOD_NS else due + PERIOD_NS
            if capture.state == "ARMED" and now-capture.start >= ARM_TIMEOUT_NS:
                end_fast(False)
                capture.state = "IDLE"
                notice = "IDLE armed timeout"
            else:
                try:
                    if fast.on:
                        # The FIFOs hold the readings now. The newest of each
                        # stands in for what the drivers would have read.
                        fast.drain()
                        accel, gyro = fast.accel, fast.gyro
                    else:
                        accel = high_g.acceleration
                        gyro = imu.gyro
                except Exception as error:  # An I2C error, or anything else a driver raises.
                    print(error)
                    suspect = True
                    fast.on = False   # The bus failed: the sensors are started again at the next ARM.
                    if capture.state == "RECORDING":
                        # Keep what was recorded so far instead of losing it.
                        capture.partial = True
                        capture.state = "READY"
                    else:
                        capture.state = "SENSOR_ERROR"
                        notice = "SENSOR_ERROR %s" % error
                else:
                    if accel is not None and gyro is not None:   # The FIFOs are empty for a moment after arming.
                        capture.sample(now, accel, gyro)
                    if fast.on and capture.state != "ARMED" and (
                            capture.state == "READY" or now >= capture.end - WINDOW_NS + FAST_AFTER_NS):
                        end_fast(True)
                if capture.state == "READY":
                    notice = capture.summary()
        # Keep network and USB traffic and formatting out of the recording
        # loop. A request sent now waits and is answered afterwards. A capture
        # armed with ARM LIVE is the exception: the network gets one small
        # step that never waits, as it does while armed. USB still waits.
        if capture.state == "RECORDING":
            # Only early in the gap between two samples, so that a step
            # that takes a few milliseconds is over before the next is due.
            if capture.live and server is not None and due - time.monotonic_ns() >= LIVE_MARGIN_NS:
                try:
                    if server.clients or now >= look:
                        look = now + LOOK_NS
                        server.poll(False)
                except Exception as error:
                    stop_wifi(error, now)
            time.sleep(0.001)
            continue
        armed = capture.state == "ARMED"
        looking = now >= look
        if looking:
            look = now + LOOK_NS
        if looking or not armed:
            serve_usb()
        try:
            if server is None:
                if not armed and now >= retry:
                    start_wifi(now)
            elif armed:
                # Between samples: one small step that never waits.
                if server.clients or looking:
                    server.poll(False)
            else:
                # Not sampling: serve for as long as anything moves.
                while server.poll(True) and capture.state != "ARMED":
                    pass
        except Exception as error:
            stop_wifi(error, now)
        time.sleep(0.001 if capture.state == "ARMED" else 0.01)


try:
    run()
except Exception as error:
    # Nothing above expected this. Say what it was on USB, then start again:
    # a pod sealed inside a disc cannot be reset by hand.
    print("DGT-1 stopped on an unexpected error. Restarting in 5 seconds.")
    explain(error)
    time.sleep(5)
    import supervisor
    supervisor.reload()
