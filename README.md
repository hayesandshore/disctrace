# DiscTrace bench

A web page for the DGT-1 disc pod. It connects over Bluetooth, Wi-Fi or a USB cable, arms the pod, downloads the capture after a throw, saves it on the device, and shows spin and acceleration charts. Over Bluetooth it works with firmware 1.0 (both the handoff ZIP version and the Drive version) and firmware 1.1. Over Wi-Fi and USB it works with firmware 2.1.0, which serves this page from the pod itself, and with firmware 2.2.0, which adds numbers on the page while the disc is still in the air.

**Status.** The links were tested against a simulated pod: the Bluetooth and USB code against stand-ins for the browser's Bluetooth and serial APIs, and the Wi-Fi code against the Wi-Fi firmware running on a computer. The throw numbers (spin, type, distance) are tested against 14 real captures from the pod, from the field tests of 27 and 29 Nov 2026. Live numbers were tested by playing five of those captures through firmware 2.2.0 on a computer, and the 2.4.0 trigger by playing all 14 through that firmware. The fast recording of firmware 2.5.0 was tested by having that firmware record made-up throws with known angles in its simulator, and reading them back with the page's own code. Firmware 2.4.0 and 2.5.0 have not run on the board.

## What you need

- **Chrome or Edge on a computer, or Chrome on Android.** Safari, Firefox and any iPhone browser cannot use Bluetooth from a web page.
- **An HTTPS address or localhost.** Browsers refuse Bluetooth on a plain `http://` site or a file opened from disk.
- The simulated pod and saved throws work in any modern browser.

## Run it on your own computer

In a terminal, from this folder:

    python3 -m http.server 8000

On Windows use `py -m http.server 8000`. Then open <http://localhost:8000> in Chrome. Press **Use simulated pod** to try every screen without the disc. The simulated pod stands in for the Wi-Fi firmware 2.5: live numbers, battery, finder and the fast recording that angles need. Another can be picked under **Pod tools**.

## Put it online

Anything that serves static files over HTTPS works. With GitHub Pages:

1. Create a new **public** repository on GitHub.
2. Upload everything in this folder to it (**Add file → Upload files**, then drag the contents in and commit).
3. In the repository, open **Settings → Pages**. Under **Build and deployment**, set **Source** to **Deploy from a branch**, choose the `main` branch and `/ (root)`, and press **Save**.
4. After a minute or two the site is at `https://YOUR-USERNAME.github.io/REPOSITORY-NAME/`.

There is no build step. To update the site, upload the changed files again.

## First test with the real pod

1. Power the pod and keep it close. Close Bluefruit Connect or any other app connected to it.
2. Open the site and press **Connect to DGT-1**. Pick DGT-1 in the browser's list.
3. The panel should read **Idle**. Press **Arm**, wait for **Armed. Ready to throw**, and leave the disc still for a second.
4. Spin the disc by hand. After the recording window the panel reads **Throw captured**.
5. Press **Download and save**. The throw opens with its charts and appears under **Saved throws**.
6. Repeat with the pod carried out of range after arming. The page should reconnect on its own when the pod is back, without arming again.
7. Reload the page with Bluetooth off. The saved throws should still open.

If something goes wrong, the **Diagnostics console** on the right shows every step, with a suggested next step in blue. Press **Copy all** or **Download log** and send the text along with what you saw.

- **Run checks** repeats the browser and Bluetooth checks.
- **Scan for all Bluetooth devices** lists every device nearby, not only DGT-1. An empty list means this browser or computer is not scanning. Other devices but no DGT-1 means the pod is not broadcasting.
- The box at the bottom sends any command to a connected pod and shows the raw reply.

## A pod on Wi-Fi

Firmware 2.1.0 makes the pod its own Wi-Fi network, **DGT-1**, and the pod serves this page itself. Join that network and open the pod's address, `http://192.168.4.1` (or `http://192.168.4.1:8080`, see the firmware notes). The page connects by itself. No Bluetooth is involved, so any browser works, including on an iPhone.

The copy of this page on GitHub Pages cannot reach a pod on Wi-Fi: browsers stop a secure site from talking to a device on the local network. It keeps working over Bluetooth, and it is the way in over USB.

**USB as a backup.** With firmware 2.1.0 the pod takes the same commands on its USB serial port. Plug it into a computer, open this page over https or localhost in Chrome or Edge, and press **Connect over USB**. Close any serial terminal first: only one program can use the port.

**The pod has its own copy of the page.** It is the `www` folder on the board, copied there with the firmware. A change to this website does not reach it. To bring the pod's page up to date, build the package again and copy its `www` folder onto the board.

`firmware/WIFI.md` has the install steps and what to expect. `python3 firmware/package_wifi.py` collects the files that go on the board (`python3 firmware/package_wifi.py 2.1.0` for that firmware with the current page), and `python3 firmware/tests/local_pod.py` runs the Wi-Fi firmware on your computer so the page can be tried without the board.

## Live numbers during the throw (a test)

With firmware 2.2.0 or later the page can show a throw while the disc is still in the air. It is a switch in the pod panel, **Live numbers during the throw**, off by default and shown only when the pod says it can do it.

With the switch on:

- **Arm** sends `ARM LIVE`. The pod records exactly as before, and while it records it also answers the page's requests for the rows so far, about five a second.
- The page runs its usual throw calculation on those rows. A live card under the pod panel fills in as it can: throw type and spin half a second after release, speed at 0.8 s, then time in air and distance so far, and the final time and distance at the landing.
- Under the numbers, two charts draw the estimated speed and spin through the flight as the rows arrive, against seconds since the release. The frame is set from the release figures and the time axis only widens a whole second at a time, so the lines grow from left to right instead of being rescaled. The speed line stops at its last reading, which needs 0.6 s of rows around it, so it runs 0.3 to 0.5 s behind the spin line until the landing.
- On a phone the page scrolls once, as the charts appear, so the whole card is on the screen.
- When the recording ends, the page downloads and saves the throw without being asked and opens it as usual. The saved throw is the normal download, not the live rows.
- The diagnostics console gets one line per throw, for example `Live: 40 answers, 0 missed. Type and spin showed 0.6 s after release, speed 0.8 s after.`

With the switch off, or with any other firmware, nothing changes.

What was checked, and what was not:

- The five field throws were played through the unmodified 2.2.0 firmware file on a computer, with this page in Chrome. On every one, type and spin showed 0.5 to 0.6 s after release and speed 0.7 to 0.9 s after, and the live card ended on the same numbers as the saved throw. On the charts, a point once drawn moved by less than a pixel, the spin scale never changed, the speed scale changed at most once (when the first reading replaced the placeholder scale), and the time axis widened once on the two flights longer than 2.75 s.
- Not checked: the real board. Answering the page while recording could stretch the gaps between samples. Compare **Longest gap** on a live throw with one armed with the switch off. The field throws of 27 November had longest gaps of 11 to 17 ms.
- Not checked: whether Wi-Fi reaches a spinning disc in flight. If requests go unanswered the card stays empty, the console line counts them as missed, and the throw is still recorded and saved.
- The distance so far can move by about a foot as rows arrive. The speed is as unverified live as it is on the throw page.
- The live spin line is read over 0.2 s around each row, so it is smoother than the row-by-row estimate on the saved throw's Spin chart. The live speed line is the saved throw's speed chart.

**Use simulated pod** shows the live card without the disc: turn the switch on, arm, and press **Simulate a throw**.

## Battery level and Find the disc (a test)

With firmware 2.3.0 the page asks the pod for two more things: its battery level, and how strongly the pod hears this phone.

- **Battery** shows next to Disconnect as a small battery icon and a percent, for example `71%`. Under 15% the percent turns bold and the icon's fill turns red. Hovering over it shows the volts. The page asks every 30 seconds, and not while the pod is armed or recording.
- **Find the disc** opens a signal meter for a disc that is lost nearby. The closeness number goes from 0 to 100 and a tick and buzz speed up as the signal gets stronger. It is a signal strength: it is not a distance and it cannot tell which way the disc is. It keeps asking while the link is down, says **Out of reach**, and starts again by itself when the phone is back on the pod's Wi-Fi.
- Closing the finder leaves one line in the diagnostics console, for example `Finder: 141 answers, 3 missed. Signal from -86 dBm to -39 dBm.`

Both show only for a pod that says it can report them, so nothing changes with older firmware.

What was checked, and what was not:

- The unmodified 2.3.0 firmware file was run on a computer with a stand-in battery gauge and radio, and this page in Chrome: the battery line, the meter following a signal that rose and fell, Out of reach and recovery when the pod went away and came back, and a live throw afterwards with no vitals requests while the pod was armed or recording.
- Not checked: the real board. Which battery gauge it carries, and whether its CircuitPython reports signal strength, show on the first power-up. See `firmware/WIFI.md`.
- Not known: how signal strength falls with distance for a disc lying on grass. That decides whether the meter is any use, and the walk test in `firmware/WIFI.md` is how to find out. The closeness scale (-90 dBm is 0, -30 dBm is 100) is a first guess.

**Use simulated pod** has the battery line and the finder, with a **Simulated distance to the disc** slider in Pod tools.

## Angles: hyzer, nose and launch (a test)

The angle maths needs a fast recording that reaches back to a moment when the disc was held still. Firmware 2.5.0 makes one, over Wi-Fi. It has not run on the board, so on a real pod all of this is untried. See "Angles: the fast recording" in `firmware/WIFI.md`.

- **The switch.** "Angles: hyzer, nose and launch (test)" sits under the live switch, off by default. It only shows for a pod whose `INFO` ends in `fast=1`: firmware 2.5.0 over Wi-Fi, or the simulated pod.
- **Arming.** With the switch on, Arm sends `ARM FAST` (`ARM LIVE FAST` with live numbers on too). The panel then says to hold the disc still for a moment and throw within about five seconds.
- **After the throw.** The page downloads the capture as usual, then asks the pod for the fast recording and saves it with the throw. If that fails the throw is still saved, and the throw page says why there are no angles.
- **On the throw page.** "Angles at release (test)": hyzer, nose and launch angle and a measured speed. They are worked out from the saved fast recording each time the throw opens, so a change to the maths or to the sensor distance shows on old throws too. A missing number gets a plain reason: no still moment, no throw, or a recording that ended too soon. A real pod's recording also says how long it is, the rates the two sensors really ran at, and whether the pod lost any readings.
- **The simulated pod** throws four made-up throws in turn (12° hyzer, flat, 8° anhyzer, 20° hyzer, each with its own nose and launch angle), with the real sensors' faults switched on. After each, the diagnostics console says what the throw was made with. The page's numbers have read within a degree of that.

Checked off the board: firmware 2.5.0 recorded three made-up throws with known angles in its simulator, and the page read them back within 0.9° and 0.4 m/s (`tests/fixtures/fw25-fast/`, made by `firmware/tests/replay_fast.py`). The same firmware file, run on a computer in real time with this page in Chrome, showed 12.1° hyzer, 2.0° nose down and 7.7° upward for a throw made with 12°, 2° and 8°.

What this does not show: how accurate a real pod will be, or whether the real sensor chips behave as the firmware expects. The made-up throw has no real hand or release in it. Slow-motion video of real throws is the only check, and nothing about angles goes on disctrace.ca until that exists.

Not built: a calibration step for the sensors' offsets, an export of the fast recording (it is saved in the browser only, and is not in the exported CSV), and fast recording over USB or Bluetooth.

## The spin estimate

Above about 317 RPM the gyro cannot read spin, so the page estimates it from the high-g accelerometer: a sensor at distance r from the spin axis feels an inward pull of spin² × r. The estimate holds in flight and in a steady spin. It reads high during the throw itself and at landing.

Two numbers go into it, both measured on the Prototype 1 pod in the field test of 27 Nov 2026:

- **The sensor's distance from the centre.** A setting on the throw page. It defaults to 26.8 mm, where the gyro and the accelerometer agree in flight. The holder CAD puts the board centre at 29.1 mm. When a capture lets the page check the distance, from a flight the gyro could still read or from a slow hand spin, it offers the value as a button.
- **The sensor's zero offset.** The chip reads about (0.43, 0.59, 0.13) g with nothing acting on it. A capture with a still stretch before the trigger measures its own offset. A real throw has none, so the measured one is removed. Both values are in `js/metrics.js` and belong to this one board.

## Throw type and distance

When a capture holds a throw, the throw page shows five more numbers above the charts, and a chart of speed through the flight. All of them are estimates. The pod records a throw and sends it afterwards, so they appear when the throw is downloaded, not while the disc is in the air.

- **Throw type.** An overhead throw flies upside down, so the air pushes on the opposite face of the disc and the z reading changes sign. Otherwise backhand and forehand spin in opposite directions. A left-handed thrower is mirrored: set **Thrower** on the throw page.
- **Putt.** A full throw is a push of 5 g or more that leaves the disc spinning for half a second. A putt pushes less than that, so it has its own rule: a push of 2.5 to 5 g, then a spin of 60 RPM or more that the gyro reads as steady until a knock. The release is where the spin stops rising, and the time in the air runs to the first knock, which for a putt that goes in is the chains. Spin is the gyro's own reading. A putt has no distance or speed: at its pace the air-drag method read about half (10 ft against 18 ft measured). Set from two putts of 29 Nov 2026, from 13 and 18 ft, so treat the limits as a first guess. A spin that fades with no knock, as when the disc is spun in the hand or caught, is not counted.
- **Estimated distance.** In flight the pod feels air drag as a small push that stays fixed in space while the sensor turns with the disc. The page reads its size, takes airspeed as a constant times the square root of that push, and adds it up from release to landing. The constant in `js/flight.js` was fitted to five throws of one disc measured by phone GPS (60 to 127 ft), and matched each within 12 ft. Three more throws on 29 Nov (37, 82 and 141 ft) each read 9 to 11 ft short. Another disc needs its own constant. The number is travel through the air: wind and a curved flight change it, and roll after landing is not counted.
- **Speed at release.** The same drag reading, about 0.4 seconds after the disc leaves the hand, with the same constant. It has not been checked against a radar gun. Late in a high, floating throw the drag in the disc's plane fades and the speed reads low.
- **Spin at release.** From the accelerometer, a moment after the disc leaves the hand. The gyro stops at 317 RPM; this reading does not. The sensor's own ceiling of 200 g is reached at about 2,580 RPM.
- **Time in air.** Release to the first hard knock.
- **Wobble at release.** How far the disc is tilted off its spin axis just after it leaves the hand, in degrees, from the off-axis turning the gyro reads. The steady part of that reading is only the board sitting about 3° off the axis, and is taken out. Beside it is how long the wobble took to settle. The angle assumes a flat, even disc, so read it as a guide.
- **Landing.** The hardest knock in the first tenth of a second, how long the disc kept moving, and which way up it stopped.

If the throw came more than a second after the recording started, a line under the numbers says so: something other than the throw set the pod off. Firmware 2.4.0's trigger is there to stop that: see "The trigger" in `firmware/WIFI.md`. The saved-throws list shows each throw's type, distance and speed.

**Measured distance.** Each throw has a box for the distance measured by tape or GPS, in feet. It is saved with the throw and the page says how far off its estimate was. Once three throws have one, the page stops using the built-in constant and tunes its own: each measured throw gives a constant, and the middle one is used, so a mistyped number does little harm. Speed uses the same constant. All measured throws are treated as one disc, so start again after moving the pod to a different disc by clearing the old boxes.

A recording that ends before the landing shows "At least" and "Over". A recording with no throw in it says so. The rule for throw type has seen one overhead throw and one thrower, so treat it as a first version.

## Files

| File | What it holds |
| --- | --- |
| `index.html`, `style.css` | The page and its styles. |
| `js/protocol.js` | The pod's text protocol: splitting lines, reading replies, validating a download. |
| `js/client.js` | Connect, STATUS, ARM (or ARM LIVE, ARM FAST), CANCEL, DUMP, INFO, BENCH, reconnecting. Never sends ARM on its own. |
| `js/transport-ble.js` | Web Bluetooth link (Nordic UART Service). |
| `js/transport-wifi.js` | Wi-Fi link to a pod that serves this page (firmware 2.1.0 and later). |
| `js/live.js` | Live numbers: reads the rows a 2.2.0 pod sends while it records, joins them, keeps asking. |
| `js/attitude.js`, `js/rotation.js` | The angle maths: hyzer, nose and launch angle and speed at release, from a fast recording. |
| `js/fast-sim.js` | Made-up throws with known angles, as the two sensors would record them. The maths is tested against them and the simulated pod uses them. |
| `js/fast-wire.js` | Reads the fast recording as firmware 2.5.0 sends it, and puts both sensors' readings on the pod's clock. |
| `js/find.js` | Battery and finder: reads the vitals a 2.3.0 pod reports, turns signal strength into closeness, keeps asking. |
| `js/transport-serial.js` | USB link to the same firmware, through the browser's Web Serial API. |
| `js/transport-sim.js` | The simulated pod. |
| `js/metrics.js` | Spin estimate, sensor distance check, capture numbers. |
| `js/flight.js` | The throw inside a capture: release, landing, spin, throw type, estimated distance. |
| `js/view.js` | Which message and buttons the pod panel shows in each state, and the wording of the flight numbers. |
| `js/diagnostics.js` | The diagnostics console's checks and wording. |
| `js/chart.js`, `js/store.js`, `js/app.js` | Charts, saved throws (IndexedDB), page wiring. |
| `tests/` | Tests for the logic above. Run `npm test` (needs Node 22 or later, nothing to install). `tests/fixtures/field-2026-11-27/` and `field-2026-11-29/` hold 14 real captures from the pod. `fw24-replay/` holds four of those throws as firmware 2.4.0 records them, made by `firmware/tests/replay_field.py`. `fw25-fast/` holds three made-up throws as firmware 2.5.0's fast recording, with their true angles, made by `firmware/tests/replay_fast.py`. |
| `firmware/` | The pod's CircuitPython firmware (1.0.2 and 1.1.2 for Bluetooth, 2.1.0 for Wi-Fi and USB, 2.2.0 for the same with live numbers, 2.3.0 adding battery level and the finder, 2.4.0 with a trigger that needs spin instead of one knock, 2.5.0 adding the fast recording for angles), its simulator tests and install notes. Start with `firmware/CHANGES.md`, or `firmware/WIFI.md` for Wi-Fi. |

`protocol.js`, `client.js`, `live.js`, `find.js`, `metrics.js`, `flight.js` and `view.js` use no browser features, so a native iPhone app could reuse their rules.
