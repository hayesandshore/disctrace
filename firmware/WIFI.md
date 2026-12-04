# DGT-1 Wi-Fi firmware: 2.1.0, 2.2.0 with live numbers, 2.3.0 with battery and finder, 2.4.0 with a trigger that needs spin, 2.5.0 with a fast recording for angles

| Version | What it is | When |
| --- | --- | --- |
| `firmware_2.1.0/code.py` | Wi-Fi, with USB as a backup. | The one to use. |
| `firmware_2.2.0/code.py` | 2.1.0 plus live numbers during the throw. A test. | To try live numbers. See "Live numbers" below. |
| `firmware_2.3.0/code.py` | 2.2.0 plus the battery level and a signal meter for finding the disc. A test. | To try those. See "Battery level and Find the disc" below. |
| `firmware_2.4.0/code.py` | 2.3.0 with a new trigger: spin that lasts starts a recording, one knock does not. A test. | To stop knocks setting the pod off early. See "The trigger" below. |
| `firmware_2.5.0/code.py` | 2.4.0 plus a fast recording of the throw itself, which the page works hyzer, nose and launch angle out from. A test. | To try angles. See "Angles: the fast recording" below. Run 2.4.0 first. |

**Firmware 2.4.0 and 2.5.0 have not run on the board yet.** 2.3.0 has: on 4 Dec 2026 the finder was reported working on the pod at close range, though no readings from that have been seen here. All five versions were tested off-device: in the simulator (99 checks for 2.1.0, 121 for 2.2.0, 138 for 2.3.0, 154 for 2.4.0, 181 for 2.5.0), and with the real page driving the firmware on a computer over real network connections. The USB link was tested against stand-ins only, on both sides.

Each version adds to the one before, so 2.5.0 is two untried steps from the 2.3.0 that has run on the board. If it misbehaves, step back one version at a time to find which step did it.

## What it does

The pod makes its own Wi-Fi network, **DGT-1**, and serves the DiscTrace page on it. Join that network and open the pod's address in any browser. Bluetooth is not used, so iPhones, Safari and Firefox work too.

The same commands also work over a USB cable, as a backup: see "If Wi-Fi does not work: USB" below.

The capture and the CSV are the same as 1.0.2: nine columns, five seconds past the trigger. Up to 2.3.0 the trigger is the same too. Wiring and libraries are unchanged.

## Install

1. Back up the `code.py` currently on CIRCUITPY.
2. Copy `code.py` and the `www` folder to the root of CIRCUITPY. In the package they are inside the `CIRCUITPY` folder. Leave `lib` and `settings.toml` as they are.
3. Open the USB serial console. A healthy start prints (with the version you copied):

       DGT-1 firmware 2.1.0
       Wi-Fi network DGT-1 is up, with no password.
       Page: http://192.168.4.1:8080
       Starting sensors.
       DGT-1 ready. Join the Wi-Fi network DGT-1 and open http://192.168.4.1:8080

## Keeping the pod's page up to date

The page the pod serves is the copy in its `www` folder. A change to the website on GitHub does not reach it. After the website changes, build the package again and copy the new `www` folder over the old one. `code.py` can stay as it is.

The page's version is the first line of its diagnostics console, for example `2026-11-28 live charts`.

## Live numbers (firmware 2.2.0, a test)

Firmware 2.2.0 is 2.1.0 with one addition: the page can read the rows of a throw while the pod is still recording it, and show throw type, spin and speed while the disc is in the air.

**What changes on the pod.** Nothing, unless the page asks. The page's **Live numbers during the throw** switch is off by default. With it on, Arm sends `ARM LIVE` instead of `ARM`. While that capture records, the pod gives the network one small step between samples, started only in the first half of the 10 ms between two samples, and answers requests for the rows so far. The capture, the trigger and the download are the same.

**Install.** As above, with `code.py` from `firmware_2.2.0` and the `www` folder from the same package. The console's first line reads `DGT-1 firmware 2.2.0`, and the page shows the switch under the Arm button.

**Bench test.** Please do these in order and send back the page's diagnostics console (Copy all) and the pod's USB console text.

1. **Switch off.** Arm, spin the disc by hand, download. This should behave exactly as on 2.1.0. Note **Longest gap**.
2. **Switch on, at the bench.** Arm, spin by hand, and watch the live card: it should say Recording, then Recording ended, and the throw should save by itself. A hand spin is not a throw, so no numbers are expected. Note **Longest gap** again.
3. **Switch on, a real throw, phone close to the flight.** The card should show the throw type and spin about half a second after release, the speed a little later, and the landing, with two charts under the numbers drawing speed and spin as the disc flies. The console gets a line starting `Live:`.
4. **The same throw with the switch off**, for a Longest gap to compare.

**What to look for.**

- **Longest gap** on live throws against throws with the switch off. A few ms more is fine. Much more, or fewer than about 525 samples, means answering the page is getting in the way of sampling, and live numbers should stay off.
- The **`Live:` line**: how many requests the pod answered and missed, and how soon the numbers showed. Many missed means the Wi-Fi link did not hold while the disc was in the air.
- Whether the numbers on the live card match the saved throw.

**If it misbehaves.** Turn the switch off: the pod then behaves as 2.1.0. To go all the way back, copy the 2.1.0 `code.py` onto CIRCUITPY; the `www` folder can stay.

## Battery level and Find the disc (firmware 2.3.0, a test)

Firmware 2.3.0 is 2.2.0 with one addition: the page can ask the pod for its battery level and for how strongly the pod hears the phone.

**What changes on the pod.**

- At power-up it looks for the battery gauge on the Feather and says on USB what it found.
- It answers a new request, `GET /api/vitals`. Nothing else changes: the trigger, the capture, the download and live numbers are the same as 2.2.0.
- The gauge is read only when the pod is not armed or recording, and at most every 5 seconds. A gauge that is missing or stops answering leaves the battery numbers out and never stops a recording.

**What the page shows.**

- **Battery** next to Disconnect: a small battery icon and a percent, for example `71%`, asked for every 30 seconds. Under 15% the percent turns bold and the icon's fill turns red. Hovering over it on a computer shows the volts. With the finder closed the page does not ask while the pod is armed or recording, and keeps showing the last reading.
- **Find the disc** opens a signal meter: a closeness number from 0 to 100, the signal strength in dBm under it, a line saying getting closer or further, and a tick and buzz that speed up as the signal gets stronger. It asks about three times a second. **Ticks** switches the sound and buzz off.
- The meter is a signal strength. It is not a distance and it cannot tell which way the disc is. Walk, and follow the number up.
- If the pod stops answering, the meter says **Out of reach** and keeps asking. It starts again by itself when the phone is back on the pod's Wi-Fi.

**Install.** As above, with `code.py` from `firmware_2.3.0` and the `www` folder from the same package. A healthy start now has two more lines before the ready line:

       Looking for the battery gauge.
       Battery gauge MAX17048: 3.92 V, 71 %.

If the second line reads `No battery gauge at 0x36. I2C devices found: ...` instead, please send it back as it is. Two known reasons:

- **No battery is plugged in.** The gauge takes its power from the battery, so on USB power alone it does not answer.
- **The board has the older gauge chip** (LC709203F, shown as `0x0b` in that list). This firmware names it but does not read it. Say so and it can be added.

**Bench test.** Please do these in order and send back the pod's USB console text from power-up, the page's diagnostics console (Copy all), and the table from step 3.

1. **Battery.** Connect. The battery line should appear within a second or two. Note what it says, and whether it looks right for how charged the battery is.
2. **Finder at the bench.** Press **Find the disc** with the phone next to the pod, then carry the phone to the other side of the room and back. The number should fall and rise and the ticks should slow down and speed up.
3. **Walk test, outside.** Put the disc on grass, the way it lands. Open the finder and walk away in a straight line. Write down the closeness and the dBm figure at 1, 2, 5, 10, 15, 20 and 30 m, and the distance where the meter says Out of reach. Walk back and write down where it comes alive again, and whether the phone rejoined DGT-1 by itself. If there is time, repeat with the disc upside down.
4. **A throw.** With the finder closed, arm and throw as usual, once with live numbers off and once on. **Longest gap** should be what it was on 2.2.0.

**What to look for.**

- Whether closeness changes steadily with distance. If the number jumps around more than it changes between 5 m and 20 m, the meter will not lead anyone to a disc, and that is the answer we need.
- Where it goes out of reach. This is also the pod's Wi-Fi range, which has not been measured yet.
- Closing the finder leaves one line in the diagnostics console, for example `Finder: 141 answers, 3 missed. Signal from -86 dBm to -39 dBm.`

**Things to know.**

- **Keep the phone's screen on.** The page stops asking when the screen sleeps. The pod's own page cannot keep the screen awake, because browsers only allow that on a secure site. Raise the phone's screen timeout for the walk test.
- **The phone may leave DGT-1 when the signal gets weak**, for another Wi-Fi it knows or for mobile data. The meter then reads Out of reach until the phone is back on DGT-1.
- **The signal strength needs CircuitPython's list of joined devices** (`wifi.radio.stations_ap`). If the installed CircuitPython does not have it, the battery line still works and the finder says so.
- **Leave the finder closed while you throw.** An open finder keeps asking while the pod is armed and recording, which is extra work between samples.

**If it misbehaves.** Copy the 2.2.0 or 2.1.0 `code.py` onto CIRCUITPY; the `www` folder can stay. The page hides the battery line and the Find button for a pod that does not report them.

## The trigger (firmware 2.4.0, a test)

**What was wrong.** Up to 2.3.0, any one reading over 3 g or 90 RPM starts the recording. In the field tests of 27 and 29 Nov 2026 a knock with no spin did that in 4 of 14 recordings, from 1.8 s to more than 5 s before the throw. The five seconds then ran out early: throw 9 was lost and throws 12 and 16 lost their landings.

**What 2.4.0 does.** A recording starts when the gyro has read 75 RPM or more about the disc's axis for a tenth of a second without a break. Acceleration plays no part. The recording keeps the 0.6 s before that moment, up from 0.3 s, because the trigger now falls at about the release instead of at the start of the pull. `INFO` says `pre=60`, and a whole capture is about 562 rows.

**How it was checked.** All 14 field recordings were played back through the firmware file's sensors in the simulator (`tests/test_trigger.py`):

- Every knock was ignored, including the 7.6 g one that set off throw 12.
- All 13 throws started a recording, between 0.19 s before the release and 0.07 s after it. That includes the two putts, at 102 and 150 RPM.
- Earlier than 0.3 s before a release, nothing in the recordings reads over 72 RPM.
- Throw 9's recording, a knock and a long hold with the throw after its end, started nothing.
- The page read the same type, spin and time in the air from what 2.4.0 recorded as from the originals.

**What that check cannot show.** The field recordings only begin where the old trigger fired. They hold four knocks and thirteen wind-ups, not an hour of the disc being carried, handled and dropped while armed.

**What to watch on the board.**

- Arm, then knock and shake the pod without spinning it. It should stay **Armed**.
- Throw. The throw page should show no "set the pod off early" line, and the release should be within about 0.2 s of zero on the charts.
- Arm, then spin the disc in your hands. More than a tenth of a second at 75 RPM or faster starts a recording: that is expected, and the page then says **None found**.
- A very soft putt, spinning under 75 RPM, starts nothing. The softest recorded so far spun at 102 RPM from 13 ft.

**If it misbehaves.** Copy the 2.3.0 `code.py` onto CIRCUITPY; the `www` folder can stay.

## Angles: the fast recording (firmware 2.5.0, a test)

**What it is for.** Hyzer, nose and launch angle come from following every turn of the disc from a moment when it was held still to the moment it leaves the hand. The usual capture cannot give that: it starts about half a second before the release, at 100 readings a second. So 2.5.0 can keep a second, fast recording that reaches back eight seconds.

**What 2.5.0 does.**

- `ARM FAST` arms as before and also starts the fast recording. `ARM LIVE FAST` does that with live numbers too. Plain `ARM` and `ARM LIVE` are exactly as in 2.4.0, and never touch the sensors' own settings.
- While armed with FAST, both sensors fill their own small memories (FIFOs) at a steady rate, and the pod empties them every 10 ms into memory set aside at power-up. The IMU gives turning rate and acceleration, the high-g sensor gives acceleration. The last 8 seconds are kept.
- The fast recording ends half a second after the trigger. The sensors are then put back as they were, and the usual capture carries on to its five seconds.
- While the fast recording runs, the usual 100-a-second rows are made from the newest fast readings, which are a few milliseconds old at most.
- The page fetches the fast recording after the usual download and saves it with the throw. `INFO` ends in `fast=1`.

**The sensor bus.** 400 and 416 readings a second from two chips need a quicker bus than the board's own. At power-up 2.5.0 opens the sensors' bus at 400 kHz, and says so on USB:

    Sensors on a 400 kHz I2C bus.

If that bus does not open, or neither sensor answers on it, the pod falls back by itself to the board's own 100 kHz bus, as in every earlier version. The fast recording then runs at 104 and 100 readings a second, which in made-up throws costs a few tenths of a degree. The USB console then says:

    Sensors on the board's own I2C bus. A fast recording runs at 104 and 100 readings a second.

To keep the pod on the board's own bus whatever happens, add `DGT_I2C_HZ = 100000` to `settings.toml`. Do that if the sensors start but then drop out with 2.5.0 and not with 2.4.0: long sensor cables can be marginal at 400 kHz.

**Install.** Run 2.4.0 on the board first. Then copy `code.py` from `firmware_2.5.0` and the `www` folder from the same package.

**Try it.**

1. On the page, turn on **Angles: hyzer, nose and launch (test)**, under the pod panel.
2. Arm. Hold the disc still for a moment, by hand is fine, then throw within about five seconds.
3. Download. The throw page gets an **Angles at release (test)** block: four numbers, or a plain reason why not.
4. After each throw the USB console has a line like this:

       Fast recording: IMU 1554 readings at 416 a second, high-g 1461 at 400, on a 400 kHz bus. FIFO overflows: IMU 0, high-g 0.

**What to send back.**

- The USB console text from power-up through two or three throws: the bus line, and each "Fast recording:" line.
- The page's diagnostics console (Copy all).
- "Longest gap" for a throw with the Angles switch on and one with it off. The fast recording gives the pod more to do between samples.
- What the Angles block said for each throw, and roughly how the disc was really thrown (hyzer, flat or anhyzer). Nothing more exact is needed yet.

**How it was checked.**

- 27 checks in the simulator (`tests/test_fast.py`), with simulated chips whose FIFOs fill, overflow and run 1.5% fast and 0.8% slow. Every reading read back is held against what the simulated disc was doing at that moment, to within 3 ms.
- Three made-up throws with known angles were recorded by the firmware in the simulator and read by the page's own code (`tests/replay_fast.py`, `tests/fixtures/fw25-fast/` in the repository). The angles came back within 0.9 degrees and the speed within 0.4 m/s, on both bus speeds.
- The unmodified file was run on a computer in real time (`tests/local_pod.py --angles`) with the real page in Chrome: two throws made with 12 degrees of hyzer, nose 2 down and 8 up read 12.1, 2.0 down and 7.7 up.

**What none of that can show.**

- **Whether the chips behave as their data sheets say.** The firmware reads the IMU's FIFO in one long read that is expected to carry on from word to word, and takes the high-g sensor's readings one at a time. Neither has met the real chips. A wrong assumption shows as a "Fast recording:" line with odd counts, as angles that are plainly wrong, or as `SENSOR_ERROR`.
- **Whether the pod keeps up.** Each pass takes about 3 ms of a 10 ms step in the simulator's reckoning. On the board it may take more. "FIFO overflows" above zero, or a longer "Longest gap", means it does not.
- **Whether the 400 kHz bus opens on this board,** and whether the sensors' cables are short enough for it.
- **How accurate the angles are on a real throw.** The made-up throws have no real hand or release in them. Only video can say.

**If it misbehaves.** Copy the 2.4.0 `code.py` onto CIRCUITPY (or 2.3.0, if 2.4.0 has not been tried); the `www` folder can stay. The page hides the Angles switch for a pod that does not say `fast=1`.

## The address

**On the board as it is set up today the address is `http://192.168.4.1:8080`.** Its `settings.toml` turns on CircuitPython's own web tool on port 80, so the page uses port 8080.

To get the short address, `http://192.168.4.1`, remove the `CIRCUITPY_WEB_API_PASSWORD` line from `settings.toml`. That turns CircuitPython's web tool off. Removing the `CIRCUITPY_WIFI_SSID` line as well stops the board from spending several seconds at each power-up looking for that network.

The console always prints the address to use. If the board has joined the Wi-Fi named in `settings.toml`, it prints a second address on that network too, and the page works there without leaving your normal Wi-Fi.

## Use

1. Power the pod. On the phone or computer, join the Wi-Fi network **DGT-1**. It has no password and no internet. If the phone asks, choose to stay connected.
2. Open the address. The page connects by itself and should read **Idle**.
3. Press **Arm**, throw, then **Download and save**, as before.

## If Wi-Fi does not work: USB

The pod takes the same commands on its USB serial port, whether or not Wi-Fi is working.

**From the website.** Plug the pod into a computer. Open <https://hayesandshore.github.io/disctrace/> in Chrome or Edge and press **Connect over USB**. Pick the pod in the browser's list: it shows as a Feather ESP32-S3 or a CircuitPython port. Arm, throw and download as usual. This needs Chrome or Edge on a computer; phones, Safari and Firefox cannot do it. Close any serial terminal first, because only one program can use the port at a time.

**From a serial terminal.** Type `STATUS`, `ARM`, `CANCEL`, `DUMP`, `INFO` or `BENCH` and press Enter. To keep a throw this way, copy the `DUMP` output and paste it into the website under **Import a capture**. Do not press Ctrl-C: that stops the pod's program.

**If Wi-Fi fails on the pod itself**, the pod no longer restarts. The console prints `Wi-Fi did not start:` or `Wi-Fi stopped on an unexpected error:` with the reason. The pod carries on over USB, keeps a throw that has not been downloaded, and tries Wi-Fi again every 30 seconds.

## Things to know

- **No internet while on DGT-1.** A phone may drop a network with no internet or send traffic over mobile data instead. If the page says it cannot reach the pod, check the phone is still on DGT-1, and turn mobile data off if it keeps happening.
- **The pod is silent while it records**, for five seconds. The page shows Recording and picks up the result when the pod answers again. The exception is a throw armed with live numbers on, on firmware 2.2.0 and later.
- **Saved throws belong to the address.** Throws saved on the pod's page are kept in that browser for that address. They are separate from throws saved on the github.io site. Export the ones you want to move.
- **The network is open** unless you add `DGT_WIFI_PASSWORD = "..."` (8 to 63 characters) to `settings.toml`. Anyone nearby can otherwise join and arm or download.
- **Wi-Fi draws much more power than Bluetooth.** Expect shorter battery life.
- **One pod at a time.** Two pods with this firmware would both be DGT-1 at the same address.
- **The github.io site cannot reach a pod on Wi-Fi.** Browsers stop a secure site from talking to a device on the local network. It reaches this firmware over USB, and the Bluetooth firmware over Bluetooth.
- **The pod's own page has no USB button.** Browsers only allow USB serial on a secure site, so USB goes through the github.io site.

## If something goes wrong

- **No DGT-1 network.** Look at the USB console. `Wi-Fi did not start:` and `DGT-1 stopped on an unexpected error` are each followed by the reason; copy those lines and send them. The pod can still be used over USB.
- **The network is there but the page does not open.** Check the address, including `:8080`. If the browser shows "The page files are not on the pod", the `www` folder is missing from CIRCUITPY.
- **The page opens but shows a sensor error.** Same meaning as before: see "When a sensor is not answering" in `CHANGES.md`.
- **A restart erases a throw that has not been downloaded**, as with the Bluetooth firmware.
- **To go back:** copy your backup `code.py` onto CIRCUITPY. The `www` folder can stay.

## For the app

- `POST /api/cmd` with the command as the body (`STATUS`, `ARM`, `CANCEL`, `DUMP`, `INFO`, `BENCH`). The reply lines are the response body, each ending CRLF.
- `GET /api/hello` returns the `INFO` line. The page uses it to check that the address is a pod.
- Nothing is pushed. A line the Bluetooth firmware sent without being asked (`READY ...`, `IDLE armed timeout`, `SENSOR_ERROR <reason>`) is the answer to the next `STATUS`, once.
- A `DUMP` counts as downloaded only when the whole response has been handed to the connection. If the connection breaks first, the throw stays protected.
- Any other `GET` serves a file from `www`.
- Firmware 2.2.0 and later: `INFO` and `/api/hello` end in `live=1`. `ARM LIVE` arms like `ARM` and has the pod answer requests while that capture records; `STATUS` then answers `RECORDING`. `GET /api/peek?from=N` answers with bytes, little-endian: a 16-byte header (format 1 as a byte; state as a byte, 0 IDLE, 1 ARMED, 2 RECORDING, 3 READY, 4 SENSOR_ERROR; capture number as 16 bits, up by one at each arm; first row sent, rows held and trigger time in microseconds since arming, 32 bits each), then at most 64 rows of 28 bytes (time in microseconds since arming as 32 bits, then acceleration in g and gyro in rad/s as six 32-bit floats). Rows are numbered from the trigger on, so none are sent while armed.
- Firmware 2.3.0: `INFO` and `/api/hello` end in `live=1 vitals=1`. `GET /api/vitals` answers one line of text, `VITALS bat_v=3.92 bat_pct=71.4 rssi=-58`: battery volts, battery percent, and how strongly the pod hears the device that asked, in dBm. A number the pod does not have is left out, so a pod with no gauge answers `VITALS rssi=-58`. While the pod is armed or recording the battery numbers are the last ones read. Not available over USB.
- Firmware 2.5.0: `INFO` and `/api/hello` end in `live=1 vitals=1 fast=1`. `ARM FAST` and `ARM LIVE FAST` arm and keep a fast recording. `GET /api/fast` answers with the fast recording of the capture the pod holds, or 404 if that capture was not armed with FAST or is not finished. Bytes, little-endian: a 56-byte header, then time marks, then the IMU's readings, then the high-g sensor's. The header: `DGF1`; format 1 as a byte; flags as a byte (1: the sensors' bus ran at 400 kHz, 2: a FIFO had to be started again part-way); capture number, 16 bits; trigger time and end time in microseconds since arming, 32 bits each; the IMU's and the high-g sensor's nominal rates, 16 bits each; readings held (IMU, high-g), 32 bits each; readings made since the start (IMU, high-g), 32 bits each; times a FIFO overflowed (IMU, high-g), 16 bits each; the number of time marks and a spare, 16 bits each; and what one count is worth as three 32-bit floats: gyro in rad/s, IMU acceleration in g, high-g acceleration in g. A time mark is four 32-bit numbers: microseconds since arming and IMU readings made by then, and the same for the high-g sensor. An IMU reading is six signed 16-bit counts (gyro x, y, z, acceleration x, y, z), a high-g reading three (x, y, z). The readings carry no times: a straight line through the marks gives each chip's true rate. Not available over USB.
- On USB the commands are lines of text on the console serial port (115200 baud, any line ending), and the replies are lines on the same port. The pod's own console messages share that port; the page ignores lines it does not know.

## Tests and tools

From the `firmware` folder, with Python 3 and nothing else installed:

    python3 tests/run_tests.py firmware_2.1.0/code.py
    python3 tests/run_tests.py firmware_2.2.0/code.py
    python3 tests/run_tests.py firmware_2.3.0/code.py
    python3 tests/run_tests.py firmware_2.4.0/code.py
    python3 tests/run_tests.py firmware_2.5.0/code.py

To build the package (`code.py`, the page files and this note) from the repository:

    python3 package_wifi.py           the newest Wi-Fi firmware, 2.4.0
    python3 package_wifi.py 2.1.0     firmware 2.1.0 with the current page

To try the page against the firmware without the board, run the firmware on your computer and open <http://localhost:8080/?link=wifi>. The sensors are simulated: the disc is "thrown" three seconds after each Arm.

    python3 tests/local_pod.py

To have it play a saved capture through the sensors instead, so the page sees a real throw as it happens:

    python3 tests/local_pod.py --throw ../tests/fixtures/field-2026-11-27/throw-5.csv

To save what a firmware file records from the field recordings, as the page's tests use for 2.4.0:

    python3 tests/replay_field.py firmware_2.4.0/code.py ../tests/fixtures/fw24-replay 4 11 14 18

To try **Find the disc**, have the stand-in radio report a signal that rises and falls, as on a walk to the disc and away again (forty seconds there and back):

    python3 tests/local_pod.py --walk

`--battery 12` sets the battery percent the stand-in gauge reports, `--gauge lc709203f` or `--gauge none` shows what a board without the MAX17048 prints, and `--rssi -70` sets a steady signal strength.
