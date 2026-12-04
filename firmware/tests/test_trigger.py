"""What starts a recording, from firmware 2.4 on: spin that lasts.

Firmware up to 2.3 started on any one reading over 3 g or 90 RPM. In the field
tests of 27 and 29 Nov 2026, 4 of 14 recordings were set off by a knock with no
spin, from 1.8 s to more than 5 s before the throw. One lost the whole throw
and two lost the landing to the five-second window.

From 2.4 the gyro has to read 75 RPM or more about the disc's axis for a tenth
of a second without a break. The recording then keeps the 0.6 s before that
moment. The last tests here play all 14 field recordings back through the
firmware's sensors: every knock is ignored and every throw starts a recording
within a quarter of a second of its release.
"""
import bisect
import math
from pathlib import Path

from sim import G, REST, STILL
from test_firmware import dump, lines_after, run, spin
from test_wifi import peek, peeked

FIELD = Path(__file__).resolve().parents[2] / "tests" / "fixtures"


def knock(g, start, stop):
    """A push of `g` sideways for a moment, on top of the disc's own weight."""
    return lambda t: (g * G, 0.0, G) if start <= t < stop else REST


def armed_then(end_s, at=None, **scenario):
    """ARM at 1.0 s, then whatever the scenario does, with STATUS asked at `at`."""
    commands = [(1.0, b"ARM\n")] + ([(at, b"STATUS\n")] if at else [])
    return run(end_s, commands, **scenario)


def live(end_s, peek_at, **scenario):
    """ARM LIVE at 1.0 s, so the pod answers a peek while it records."""
    return run(end_s, [(1.0, b"ARM LIVE\n")], http=[peek(peek_at)], **scenario)


def triggered_at(world):
    """Seconds since power-on when the recording started: when the pod said
    ARMED, plus the trigger time since arming that a peek carries."""
    armed = next(t for t, line in world.timed_lines if line == "ARMED")
    return armed + peeked(world)["trigger_us"] / 1e6


# One knock, or a moment of spin, starts nothing ------------------------------------------
def test_a_hard_knock_with_no_spin_does_not_start_a_recording():
    # Throw 12 of 29 Nov was set off by a 7.6 g knock, 1.8 s before its release.
    world = armed_then(4.0, at=3.5, high_g=knock(7.6, 2.0, 2.03))
    assert lines_after(world, 3.5) == ["ARMED"]


def test_a_long_shove_with_no_spin_does_not_start_a_recording():
    world = armed_then(4.0, at=3.5, high_g=knock(12.0, 2.0, 2.4))
    assert lines_after(world, 3.5) == ["ARMED"]


def test_a_flick_of_the_wrist_does_not_start_a_recording():
    world = armed_then(4.0, at=3.5, gyro=spin(150, 2.0, 2.06))
    assert lines_after(world, 3.5) == ["ARMED"]


def test_two_flicks_with_a_break_between_do_not_add_up():
    def gyro(t):
        return spin(150, 2.0, 2.07)(t) if t < 2.08 else spin(150, 2.10, 2.17)(t)
    world = armed_then(4.0, at=3.5, gyro=gyro)
    assert lines_after(world, 3.5) == ["ARMED"]


def test_slow_turning_under_75_rpm_does_not_start_a_recording():
    # Wind-ups in the field recordings reach 45 to 74 RPM.
    world = armed_then(6.0, at=5.5, gyro=spin(70, 2.0, 5.0))
    assert lines_after(world, 5.5) == ["ARMED"]


# Spin that lasts starts it -------------------------------------------------------------------
def test_spin_that_lasts_a_tenth_of_a_second_starts_the_recording():
    world = live(4.0, 3.0, gyro=spin(150, 2.0, 2.5))
    assert peeked(world)["state"] == "RECORDING"
    assert 2.09 <= triggered_at(world) <= 2.13


def test_spin_the_other_way_starts_it_too():
    world = live(4.0, 3.0, gyro=spin(-150, 2.0, 2.5))
    assert peeked(world)["state"] == "RECORDING"
    assert 2.09 <= triggered_at(world) <= 2.13


def test_a_putt_spinning_at_100_rpm_starts_it():
    # Throw 18 of 29 Nov, a putt from 13 ft, spun at 102 RPM for 0.58 s.
    world = live(4.0, 3.0, gyro=spin(100, 2.0, 2.58))
    assert peeked(world)["state"] == "RECORDING"


def test_spin_just_over_75_rpm_is_enough():
    world = live(4.0, 3.0, gyro=spin(80, 2.0, 2.5))
    assert peeked(world)["state"] == "RECORDING"


def test_the_recording_keeps_the_0_6_s_before_the_trigger():
    world = run(9.0, [(1.0, b"ARM\n"), (8.0, b"DUMP\n")], gyro=spin(150, 2.0, 2.5))
    _, rows, ended = dump(world)
    assert ended
    assert -610 <= float(rows[0][0]) <= -590
    # The spin began a tenth of a second before the trigger, so it is in the kept rows.
    spinning = [float(row[0]) for row in rows if abs(float(row[6])) > 10]
    assert -115 <= spinning[0] <= -85


def test_the_recording_still_runs_five_seconds_past_the_trigger():
    world = run(9.0, [(1.0, b"ARM\n"), (8.0, b"DUMP\n")], gyro=spin(150, 2.0, 2.5))
    _, rows, _ = dump(world)
    assert 4990 <= float(rows[-1][0]) <= 5010
    assert 555 <= len(rows) <= 562


def test_info_reports_the_longer_lead_in():
    world = run(1.0, [(0.5, b"INFO\n")])
    assert " pre=60 " in world.lines[0]


def test_a_knock_long_before_the_throw_no_longer_costs_the_landing():
    # Knocked at 2.0 s, thrown at 4.5 s, in the air for 4 s. The old trigger's
    # five seconds ran out at 7.0 s, a second and a half before the landing.
    world = run(11.5, [(1.0, b"ARM\n"), (11.0, b"DUMP\n")],
                high_g=knock(7.6, 2.0, 2.03), gyro=spin(400, 4.5, 8.5))
    _, rows, ended = dump(world)
    assert ended
    spinning = [float(row[0]) for row in rows if abs(float(row[6])) > 10]
    assert -115 <= spinning[0] <= -85            # the throw, not the knock, is at the trigger
    assert 3880 <= spinning[-1] <= 3920          # and its whole four seconds are in the recording
    assert float(rows[-1][0]) >= 4990


# The field recordings, played back through the sensors ----------------------------------------
def recording(day, number):
    """A saved capture as rows of (seconds from its first row, ax, ay, az in g, gx, gy, gz in rad/s)."""
    lines = (FIELD / day / ("throw-%d.csv" % number)).read_text().splitlines()
    rows = []
    for line in lines[1:]:
        fields = line.split(",")
        if len(fields) < 7:
            break
        rows.append(tuple(float(field) for field in fields[:7]))
    first = rows[0][0]
    return [((row[0] - first) / 1000,) + row[1:] for row in rows]


def played_back(rows, at):
    """Sensor readings that lie still until `at` seconds, then give the saved
    rows at the pace they were recorded, and hold the last one afterwards."""
    times = [row[0] for row in rows]

    def reading(t):
        s = t - at
        if s < 0:
            return None
        if s >= times[-1]:
            return rows[-1]
        after = bisect.bisect_right(times, s)
        a, b = rows[after - 1], rows[after]
        share = (s - a[0]) / (b[0] - a[0])
        return tuple(x + share * (y - x) for x, y in zip(a, b))

    def high_g(t):
        row = reading(t)
        return REST if row is None else tuple(value * G for value in row[1:4])

    def gyro(t):
        row = reading(t)
        return STILL if row is None else row[4:7]

    return {"high_g": high_g, "gyro": gyro}


# (day, throw, seconds from the old trigger to the release). The release times
# are the bench page's, except the two putts (14 and 18), read from the rows.
# Each file starts 0.3 s before its old trigger.
THROWS = [
    ("field-2026-11-27", 4, 2.500), ("field-2026-11-27", 5, 0.120), ("field-2026-11-27", 6, 0.410),
    ("field-2026-11-27", 7, 0.180), ("field-2026-11-27", 8, 0.190),
    ("field-2026-11-29", 11, 0.150), ("field-2026-11-29", 12, 1.770), ("field-2026-11-29", 13, 0.121),
    ("field-2026-11-29", 14, 0.170), ("field-2026-11-29", 15, 0.260), ("field-2026-11-29", 16, 2.900),
    ("field-2026-11-29", 17, 0.190), ("field-2026-11-29", 18, 0.159),
]
STARTED_BY_A_KNOCK = {4, 12, 16}
PLAY_AT = 2.0       # seconds: the pod is armed at 1.0 and the recording starts playing here


def play(day, number, end_s=13.0):
    rows = recording(day, number)
    return run(end_s, [(1.0, b"ARM LIVE\n")], http=[peek(end_s - 0.5)], **played_back(rows, PLAY_AT))


def test_every_field_throw_starts_a_recording_within_a_quarter_second_of_its_release():
    late_or_early = []
    for day, number, release in THROWS:
        world = play(day, number)
        assert peeked(world)["state"] in ("RECORDING", "READY"), "throw %d started nothing" % number
        release_at = PLAY_AT + 0.3 + release
        gap = triggered_at(world) - release_at
        if not -0.25 <= gap <= 0.15:
            late_or_early.append((number, round(gap, 3)))
    assert not late_or_early, late_or_early


def test_the_knocks_that_set_off_three_field_recordings_are_ignored():
    for day, number, release in THROWS:
        if number not in STARTED_BY_A_KNOCK:
            continue
        knock_at = PLAY_AT + 0.3            # where the old trigger fired
        assert triggered_at(play(day, number)) > knock_at + 1.5, "throw %d" % number


def test_field_throw_9_whose_throw_came_after_the_recording_starts_nothing():
    # A 3.8 g knock, the disc held for 4.6 s, and the first 0.3 s of a wind-up.
    rows = recording("field-2026-11-27", 9)
    # Lie still again once the file ends, as if the throw never came.
    still = rows + [(rows[-1][0] + 0.01, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0)]
    world = run(13.0, [(1.0, b"ARM LIVE\n")], http=[peek(12.5)], **played_back(still, PLAY_AT))
    assert peeked(world)["state"] == "ARMED"


def test_the_two_field_throws_that_lost_their_landing_now_have_five_seconds_from_the_release():
    for day, number, release in THROWS:
        if number not in (12, 16):
            continue
        world = play(day, number)
        release_at = PLAY_AT + 0.3 + release
        # The longest flight recorded so far is 3.7 s.
        assert triggered_at(world) + 5.0 - release_at >= 4.85, "throw %d" % number
