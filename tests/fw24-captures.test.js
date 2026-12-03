// Four field throws as firmware 2.4.0 records them: the recording starts on
// spin that lasts, so its zero is within a fifth of a second of the release,
// and it keeps the 0.6 s before that. The files were made by playing the
// field recordings through the firmware file in its simulator:
//
//     python3 firmware/tests/replay_field.py firmware/firmware_2.4.0/code.py tests/fixtures/fw24-replay 4 11 14 18
//
// Past the end of a field recording the replay holds its last reading, so the
// tail of throw 4, whose recording ended while the disc was still bouncing, is
// not real. Everything up to its landing is.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { parseCapturedText } from "../js/protocol.js";
import { analyseFlight } from "../js/flight.js";
import { historyLine, triggerNote } from "../js/view.js";

const rowsOf = (folder, n) => parseCapturedText(
  readFileSync(new URL(`./fixtures/${folder}/throw-${n}.csv`, import.meta.url), "utf8"),
).rows;
const within = (actual, expected, tolerance, what = "value") =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);

const CAPTURES = [
  { n: 4, was: "field-2026-11-27" },
  { n: 11, was: "field-2026-11-29" },
  { n: 14, was: "field-2026-11-29" },
  { n: 18, was: "field-2026-11-29" },
];

for (const { n, was } of CAPTURES) {
  test(`throw ${n} as firmware 2.4.0 records it reads the same as the field recording`, () => {
    const before = analyseFlight(rowsOf(was, n), { radiusMm: 26.8 });
    const now = analyseFlight(rowsOf("fw24-replay", n), { radiusMm: 26.8 });
    assert.equal(now.found, true);
    assert.equal(now.complete, true);
    assert.equal(now.gentle, before.gentle);
    assert.equal(now.type, before.type);
    within(now.flightS, before.flightS, 0.02, "time in the air");
    within(now.spinReleaseRpm, before.spinReleaseRpm, before.spinReleaseRpm * 0.01, "spin at release");
    if (before.distanceM !== null) within(now.distanceM, before.distanceM, 1, "distance in metres");
  });

  test(`throw ${n} as firmware 2.4.0 records it starts 0.6 s before a trigger that is at the release`, () => {
    const rows = rowsOf("fw24-replay", n);
    within(rows[0].t, -600, 5, "first row");
    const flight = analyseFlight(rows, { radiusMm: 26.8 });
    within(flight.releaseS, 0, 0.2, "release");
    assert.equal(triggerNote(flight), null);
  });
}

test("throw 4 was set off 2.5 s early by a knock in the field, and is not by firmware 2.4.0", () => {
  assert.match(triggerNote(analyseFlight(rowsOf("field-2026-11-27", 4), { radiusMm: 26.8 })), /2\.5 s before the throw/);
  const now = analyseFlight(rowsOf("fw24-replay", 4), { radiusMm: 26.8 });
  assert.equal(triggerNote(now), null);
  assert.match(historyLine(now), /^Backhand, \d+ ft, \d+ mph$/);
});

test("a release just before the recording's zero is read like any other", () => {
  // The putts spin up late, so the trigger falls a few hundredths of a second after the release.
  for (const n of [14, 18]) {
    const flight = analyseFlight(rowsOf("fw24-replay", n), { radiusMm: 26.8 });
    assert.ok(flight.releaseS < 0, `throw ${n} released at ${flight.releaseS} s`);
    assert.equal(historyLine(flight), "Putt");
  }
});
