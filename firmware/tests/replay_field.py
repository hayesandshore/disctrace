"""Play the field recordings through a firmware file and save what it records.

    python3 firmware/tests/replay_field.py firmware/firmware_2.4.0/code.py tests/fixtures/fw24-replay 4 11 14 18

Each recording in tests/fixtures/field-* is fed to the firmware's sensors in
the simulator, a second after ARM, at the pace it was recorded. The firmware
file runs unmodified. What it captures is downloaded with DUMP and written to
<out>/throw-<n>.csv, so the page's tests can read a throw as that firmware
would have recorded it. With no numbers, every field throw is played.

A reading that falls between two saved rows is taken in proportion between
them, so a knock one row long comes out a little softer than it was. After a
file's last row the sensors hold that row's reading.
"""
import os
import sys
from pathlib import Path


def main(firmware, out, wanted):
    os.environ["DGT1_FIRMWARE"] = os.path.abspath(firmware)     # read by test_firmware.py at import
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import test_trigger as field
    from test_firmware import dump, lines_after, run

    Path(out).mkdir(parents=True, exist_ok=True)
    for day, number, _ in field.THROWS + [("field-2026-11-27", 9, None)]:
        if wanted and number not in wanted:
            continue
        sensors = field.played_back(field.recording(day, number), field.PLAY_AT)
        world = run(13.0, [(1.0, b"ARM\n"), (12.0, b"STATUS\n"), (12.2, b"DUMP\n")], **sensors)
        status = lines_after(world, 12.0)[0]
        if not status.startswith("READY"):
            print("throw %2d: no recording (%s)" % (number, status))
            continue
        header, rows, ended = dump(world)
        assert ended, "the download of throw %d did not finish" % number
        text = "\n".join([header] + [",".join(row) for row in rows] + ["END", ""])
        (Path(out) / ("throw-%d.csv" % number)).write_text(text)
        print("throw %2d: %d rows from %s to %s ms" % (number, len(rows), rows[0][0], rows[-1][0]))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2], {int(number) for number in sys.argv[3:]})
