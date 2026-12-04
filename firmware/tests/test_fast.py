"""The fast recording, from firmware 2.5 on: ARM FAST and GET /api/fast.

The angle maths needs the last seconds before a throw at a fast, steady rate,
reaching back to a moment when the disc was held still. The pod gets that
from the two sensors' own FIFOs. These tests read the recording back the way
the page does and hold every reading against what the simulated sensors were
doing at that moment.
"""
import math
import struct

from sim import G, GYRO_LSB, HIGH_G_LSB, IMU_G_LSB, REST
from test_firmware import dump, lines_after, ready_fields, run
from test_wifi import get, peek, peeked

HEAD = struct.Struct("<4sBBHIIHHIIIIHHHHfff")
MARK = struct.Struct("<IIII")
RPM = math.pi / 30


# The disc: held still, then spun up at 3.0 s, as a throw does it ----------------------------
def throw_gyro(t):
    """A slow tilt that changes all the time, then 300 RPM from 3.0 s until
    the disc lands at 7.5 s. (The gyro stops reading at 382 RPM.)"""
    if t < 3.0:
        return (0.5 * math.sin(2 * math.pi * t / 1.7), 0.3 * math.cos(2 * math.pi * t / 2.3), 0.2 * math.sin(t))
    if t < 7.5:
        return (0.0, 0.0, min(300.0, (t - 3.0) * 6000.0) * RPM)
    return (0.0, 0.0, 0.0)


def throw_push(t):
    """The disc's weight, and a 20 g push along x for the 80 ms before 3.0 s."""
    push = 20.0 * math.sin(math.pi * (t - 2.92) / 0.08) if 2.92 <= t < 3.0 else 0.0
    return ((push + 0.4 * math.sin(2 * math.pi * t / 1.3)) * G, 0.0, G)


def fast_throw(end_s=10.0, commands=(), http=(), armed="ARM FAST", at=1.0, **scenario):
    scenario.setdefault("gyro", throw_gyro)
    scenario.setdefault("high_g", throw_push)
    scenario.setdefault("imu_accel", lambda t: tuple(min(16 * G, value) for value in throw_push(t)))
    return run(end_s, [(at, armed.encode() + b"\n"), *commands], http=[get("/api/fast", 9.0), *http], **scenario)


def fast(world, which=-1):
    """What the page gets from /api/fast, with every reading put on the pod's
    clock the way the page does it: seconds since power-on for each."""
    reply = world.response("/api/fast", which)
    assert reply["status"] == 200 and reply["complete"], reply
    body = reply["body"]
    (magic, version, flags, number, trigger_us, end_us, imu_hz, high_hz, imu_count, high_count,
     imu_total, high_total, imu_lost, high_lost, marks, _, gyro_lsb, imu_g_lsb, high_g_lsb) = HEAD.unpack_from(body)
    assert magic == b"DGF1" and version == 1
    assert len(body) == HEAD.size + MARK.size * marks + 12 * imu_count + 6 * high_count, "the sizes in the header add up"
    assert abs(gyro_lsb - GYRO_LSB) < 1e-9 and abs(imu_g_lsb - IMU_G_LSB) < 1e-9 and abs(high_g_lsb - HIGH_G_LSB) < 1e-7
    at = HEAD.size
    marked = [MARK.unpack_from(body, at + MARK.size * i) for i in range(marks)]
    at += MARK.size * marks
    imu = [struct.unpack_from("<hhhhhh", body, at + 12 * i) for i in range(imu_count)]
    at += 12 * imu_count
    high = [struct.unpack_from("<hhh", body, at + 6 * i) for i in range(high_count)]
    # When the pod armed, on the simulator's clock: a millisecond before it
    # first switched the IMU's FIFO off to start it. (The phone hears "ARMED"
    # a few milliseconds later, which is too loose to hold readings to.)
    starts = [world.i2c_writes[i][0] for i in range(len(world.i2c_writes) - 1)
              if world.i2c_writes[i][1:] == (0x6A, 0x0A, 0x00) and world.i2c_writes[i + 1][2] == 0x10]
    armed = max(t for t in starts if t < reply["asked"]) - 0.001

    def clock(points, total, count):
        """Seconds since power-on of each reading held, from a straight line
        through the marks: (time, readings made by then)."""
        n = len(points)
        mean_k = sum(k for _, k in points) / n
        mean_t = sum(t for t, _ in points) / n
        slope = (sum((k - mean_k) * (t - mean_t) for t, k in points) / sum((k - mean_k) ** 2 for _, k in points))
        return [armed + (mean_t + slope * (total - count + i + 0.5 - mean_k)) / 1e6 for i in range(count)], 1e6 / slope

    imu_t, imu_rate = clock([(m[0], m[1]) for m in marked], imu_total, imu_count)
    high_t, high_rate = clock([(m[2], m[3]) for m in marked], high_total, high_count)
    return {
        "flags": flags, "number": number, "trigger": armed + trigger_us / 1e6, "end": armed + end_us / 1e6,
        "imu_hz": imu_hz, "high_hz": high_hz, "imu": imu, "high": high, "imu_t": imu_t, "high_t": high_t,
        "imu_rate": imu_rate, "high_rate": high_rate, "imu_total": imu_total, "high_total": high_total,
        "imu_lost": imu_lost, "high_lost": high_lost, "marks": marked, "size": len(body), "armed": armed,
    }


def writes(world, address, register):
    return [value for _, a, r, value in world.i2c_writes if a == address and r == register]


# Saying so, and arming ---------------------------------------------------------------------
def test_hello_says_the_pod_can_make_a_fast_recording():
    assert run(1.0, http=[get("/api/hello")]).response("/api/hello")["body"].rstrip().endswith(b" fast=1")


def test_arm_fast_and_arm_live_fast_answer_armed():
    assert run(2.0, [(1.0, b"ARM FAST\n")]).lines == ["ARMED"]
    assert run(2.0, [(1.0, b"arm live fast\n")]).lines == ["ARMED"]


def test_plain_arm_leaves_the_sensors_own_settings_alone():
    world = run(9.5, [(1.0, b"ARM\n")], gyro=throw_gyro, high_g=throw_push)
    assert world.i2c_writes == []


def test_power_up_says_which_bus_the_sensors_are_on():
    assert "Sensors on a 400 kHz I2C bus." in run(1.0).console
    assert run(1.0).buses_opened == [400_000]


# The recording itself -------------------------------------------------------------------------
def test_a_throw_armed_fast_gives_a_fast_recording_from_arming_to_half_a_second_after_the_trigger():
    world = fast_throw()
    got = fast(world)
    assert got["flags"] == 1 and (got["imu_hz"], got["high_hz"]) == (416, 400)
    assert 3.0 < got["trigger"] < 3.25
    assert abs(got["end"] - got["trigger"] - 0.5) < 0.02
    # From the first reading after arming to the end, at each chip's true rate.
    seconds = got["end"] - got["armed"]
    assert abs(len(got["imu"]) - seconds * 416 * 1.015) < 8, len(got["imu"])
    assert abs(len(got["high"]) - seconds * 400 * 0.992) < 8, len(got["high"])
    assert got["imu_lost"] == got["high_lost"] == 0


def test_the_marks_give_each_chips_true_rate():
    got = fast(fast_throw())
    assert abs(got["imu_rate"] - 416 * 1.015) < 0.5, got["imu_rate"]
    assert abs(got["high_rate"] - 400 * 0.992) < 0.5, got["high_rate"]


def test_every_gyro_reading_is_what_the_disc_was_doing_at_its_time_and_in_order():
    got = fast(fast_throw())
    worst = 0.0
    for t, reading in zip(got["imu_t"], got["imu"]):
        if 2.9 < t < 3.15:
            continue        # the spin-up is too steep to hold a reading to a time
        for axis in range(3):
            worst = max(worst, abs(reading[axis] * GYRO_LSB - throw_gyro(t)[axis]))
    assert worst < 0.01, "worst gyro error %.4f rad/s" % worst      # 3 ms of the fastest tilt is 0.006


def test_every_acceleration_reading_is_what_the_disc_felt_at_its_time():
    got = fast(fast_throw())
    for t, reading in zip(got["high_t"], got["high"]):
        if not 2.9 < t < 3.02:
            assert abs(reading[0] * HIGH_G_LSB - throw_push(t)[0] / G) < 0.06, (t, reading)
            assert abs(reading[2] * HIGH_G_LSB - 1) < 0.03
    for t, reading in zip(got["imu_t"], got["imu"]):
        if not 2.9 < t < 3.02:
            assert abs(reading[3] * IMU_G_LSB - throw_push(t)[0] / G) < 0.02, (t, reading)


def test_both_sensors_are_on_one_clock():
    # The same push, seen by both: its peak is at 2.96 s.
    got = fast(fast_throw())
    high_peak = max(zip(got["high"], got["high_t"]), key=lambda pair: pair[0][0])[1]
    assert abs(high_peak - 2.96) < 0.003, high_peak
    # The IMU's accelerometer stops at 16 g, so take the middle of where it is stopped.
    stopped = [t for t, reading in zip(got["imu_t"], got["imu"]) if reading[3] >= 32767]
    assert abs((stopped[0] + stopped[-1]) / 2 - 2.96) < 0.003


def test_armed_for_a_long_time_it_keeps_the_last_eight_seconds():
    late = lambda function: (lambda t: function(t - 10.0) if t > 10.0 else function(0.0))
    world = run(20.0, [(1.0, b"ARM FAST\n")], http=[get("/api/fast", 19.0)],
                gyro=late(throw_gyro), high_g=late(throw_push), imu_accel=late(throw_push))
    got = fast(world)
    assert len(got["imu"]) == 8 * 425 and len(got["high"]) == 8 * 410
    assert 13.0 < got["trigger"] < 13.25
    assert abs(got["imu_t"][-1] - got["end"]) < 0.02
    assert 7.9 < got["end"] - got["imu_t"][0] < 8.4 and 8.0 < got["end"] - got["high_t"][0] < 8.5
    # Still in order after going round the ring: the gyro's slow tilt follows the disc.
    for t, reading in zip(got["imu_t"], got["imu"]):
        if t < 12.9:
            assert abs(reading[0] * GYRO_LSB - late(throw_gyro)(t)[0]) < 0.02


# The usual capture alongside it -----------------------------------------------------------------
def test_the_usual_capture_is_whole_and_on_time_with_a_fast_recording_alongside():
    world = fast_throw(commands=[(8.6, b"STATUS\n"), (8.7, b"DUMP\n")])
    fields = ready_fields(world)
    assert 555 <= int(fields["samples"]) <= 566
    assert float(fields["max_gap_ms"]) < 12.5, fields
    header, rows, ended = dump(world)
    assert ended and len(rows) == int(fields["samples"])
    # The rows made from the newest fast readings carry the spin, a few ms late at most.
    spin = [float(row[6]) for row in rows if 0.2 < float(row[0]) / 1000 < 0.4]
    assert all(abs(value - 300 * RPM) < 0.05 for value in spin)


def test_the_sensors_are_put_back_as_they_were_when_the_fast_part_ends():
    world = fast_throw()
    got = fast(world)
    assert writes(world, 0x6A, 0x0A) == [0x00, 0x36, 0x00]          # FIFO off, on at 416 a second, off
    assert writes(world, 0x6A, 0x10) == [0x64, 0x48] and writes(world, 0x6A, 0x11) == [0x6C, 0x4C]
    assert writes(world, 0x53, 0x38) == [0x00, 0x80, 0x00] and writes(world, 0x53, 0x2C) == [0x0C, 0x0A]
    last = max(t for t, *_ in world.i2c_writes)
    assert abs(last - got["end"]) < 0.02


def test_the_usb_console_says_how_the_fast_recording_went():
    world = fast_throw()
    got = fast(world)
    assert ("Fast recording: IMU %d readings at 416 a second, high-g %d at 400, on a 400 kHz bus. "
            "FIFO overflows: IMU 0, high-g 0." % (len(got["imu"]), len(got["high"]))) in world.console


def test_live_rows_and_a_fast_recording_together():
    world = fast_throw(armed="ARM LIVE FAST", http=[peek(4.0)])
    assert peeked(world)["state"] == "RECORDING" and peeked(world)["answered"] < 4.1
    assert len(fast(world)["imu"]) > 900


# When there is none ---------------------------------------------------------------------------------
def test_there_is_no_fast_recording_after_a_plain_arm():
    world = run(10.0, [(1.0, b"ARM\n")], http=[get("/api/fast", 9.0)], gyro=throw_gyro, high_g=throw_push)
    reply = world.response("/api/fast")
    assert reply["status"] == 404 and reply["body"] == b"The pod holds no fast recording.\r\n"


def test_there_is_no_fast_recording_before_the_recording_has_ended():
    world = fast_throw(http=[get("/api/fast", 2.0), get("/api/fast", 8.5)], armed="ARM LIVE FAST")
    assert [world.response("/api/fast", i)["status"] for i in range(3)] == [404, 200, 200]


def test_arming_again_throws_the_fast_recording_away():
    world = fast_throw(end_s=11.0, commands=[(9.2, b"DUMP\n"), (9.5, b"ARM\n")], http=[get("/api/fast", 10.0)])
    assert world.response("/api/fast", 0)["status"] == 200
    assert world.response("/api/fast", 1)["status"] == 404


def test_cancel_stops_the_fast_recording_and_puts_the_sensors_back():
    world = run(4.0, [(1.0, b"ARM FAST\n"), (2.0, b"CANCEL\n")], http=[get("/api/fast", 3.0)])
    assert world.lines == ["ARMED", "IDLE"]
    assert writes(world, 0x6A, 0x0A)[-1] == 0x00 and writes(world, 0x53, 0x38)[-1] == 0x00
    assert writes(world, 0x6A, 0x10)[-1] == 0x48 and writes(world, 0x53, 0x2C)[-1] == 0x0A
    assert world.response("/api/fast")["status"] == 404
    assert not world.bus_locked


def test_a_second_fast_throw_replaces_the_first():
    again = lambda function: (lambda t: function(t) if t < 9.5 else function(t - 9.0 if t > 12.0 else 0.0))
    world = run(20.0, [(1.0, b"ARM FAST\n"), (9.2, b"DUMP\n"), (9.5, b"ARM FAST\n")],
                http=[get("/api/fast", 9.0), get("/api/fast", 19.0)],
                gyro=again(throw_gyro), high_g=again(throw_push), imu_accel=again(throw_push))
    first, second = fast(world, 0), fast(world, 1)
    assert second["number"] == first["number"] + 1
    assert 12.0 < second["trigger"] < 12.25 and second["armed"] > 9.4


# When things go wrong ---------------------------------------------------------------------------------
def test_a_sensor_fault_while_armed_fast_is_reported_and_the_next_arm_starts_afresh():
    world = fast_throw(end_s=12.0, commands=[(2.5, b"STATUS\n"), (4.0, b"ARM FAST\n"), (5.0, b"STATUS\n")],
                       sensor_fail=lambda t: 2.0 <= t < 2.2, gyro=lambda t: (0.0, 0.0, 0.0))
    assert lines_after(world, 2.4)[0].startswith("SENSOR_ERROR")
    assert lines_after(world, 3.9) == ["ARMED", "ARMED"]
    assert "Starting sensors." in world.console.split("ARMED")[-1] or world.console.count("Starting sensors.") == 2
    assert not world.bus_locked


def test_a_sensor_fault_part_way_through_keeps_the_usual_capture_and_gives_no_fast_recording():
    world = fast_throw(commands=[(8.6, b"STATUS\n")], sensor_fail=lambda t: 3.3 <= t < 3.4)
    assert "partial=1" in next(line for line in world.lines if line.startswith("READY "))
    assert world.response("/api/fast")["status"] == 404


def test_a_fast_recording_that_cannot_start_says_so_and_is_not_armed():
    world = run(4.0, [(1.0, b"ARM FAST\n"), (3.0, b"ARM\n")], sensor_fail=lambda t: 0.9 <= t < 1.2)
    assert world.lines[0].startswith("SENSOR_ERROR fast recording did not start: ")
    assert world.lines[1] == "State SENSOR_ERROR. Commands: ARM STATUS DUMP CANCEL INFO BENCH"
    assert world.lines[2] == "ARMED" and not world.bus_locked


def test_a_stalled_pod_says_how_often_a_fifo_overflowed():
    # The clock jumps 0.3 s at 2.0 s, as if the pod had hung. The high-g
    # sensor's FIFO holds 80 ms, the IMU's 820 ms.
    got = fast(fast_throw(jumps=[(2.0, 0.3)]))
    assert got["high_lost"] >= 1 and got["imu_lost"] == 0
    assert "FIFO overflows: IMU 0, high-g %d." % got["high_lost"] in fast_throw(jumps=[(2.0, 0.3)]).console


# The slower bus -------------------------------------------------------------------------------------
def test_without_a_400_khz_bus_the_fast_recording_runs_slower_on_the_boards_own():
    world = fast_throw(busio_fail=ValueError("SCL in use"))
    assert world.buses_opened == [100_000]
    assert "A 400 kHz I2C bus did not open (SCL in use). Using the board's own bus." in world.console
    got = fast(world)
    assert got["flags"] == 0 and (got["imu_hz"], got["high_hz"]) == (104, 100)
    assert abs(got["imu_rate"] - 104 * 1.015) < 0.3 and abs(got["high_rate"] - 100 * 0.992) < 0.3
    assert writes(world, 0x6A, 0x0A)[1] == 0x26 and writes(world, 0x53, 0x2C)[0] == 0x0A
    for t, reading in zip(got["imu_t"], got["imu"]):
        if t < 2.9:
            assert abs(reading[0] * GYRO_LSB - throw_gyro(t)[0]) < 0.03


def test_sensors_that_do_not_answer_at_400_khz_are_started_on_the_boards_own_bus():
    world = fast_throw(fast_bus_dead=True, commands=[(8.6, b"STATUS\n")])
    assert world.buses_opened == [400_000, 100_000]
    assert "The sensors did not start on the 400 kHz bus. Trying the board's own bus." in world.console
    assert world.console.count("DGT-1 ready.") == 1
    assert fast(world)["flags"] == 0


def test_a_setting_keeps_the_sensors_on_the_boards_own_bus():
    world = fast_throw(settings={"DGT_I2C_HZ": 100000})
    assert world.buses_opened == [100_000] and fast(world)["imu_hz"] == 104


def test_the_usual_capture_keeps_its_timing_on_the_slower_bus():
    world = fast_throw(busio_fail=ValueError("SCL in use"), commands=[(8.6, b"STATUS\n")])
    assert float(ready_fields(world)["max_gap_ms"]) < 12.5
