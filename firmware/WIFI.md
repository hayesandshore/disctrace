# DGT-1 Wi-Fi firmware: 2.1.0, and 2.2.0 with live numbers

| Version | What it is | When |
| --- | --- | --- |
| `firmware_2.1.0/code.py` | Wi-Fi, with USB as a backup. | The one to use. |
| `firmware_2.2.0/code.py` | 2.1.0 plus live numbers during the throw. A test. | To try live numbers. See "Live numbers" below. |

**Firmware 2.2.0 has not run on the board yet.** Both versions were tested off-device: in the simulator (90 checks for 2.1.0, 112 for 2.2.0), and with the real page driving the firmware on a computer over real network connections. The USB link was tested against stand-ins only, on both sides.

## What it does

The pod makes its own Wi-Fi network, **DGT-1**, and serves the DiscTrace page on it. Join that network and open the pod's address in any browser. Bluetooth is not used, so iPhones, Safari and Firefox work too.

The same commands also work over a USB cable, as a backup: see "If Wi-Fi does not work: USB" below.

The trigger, the capture and the CSV are the same as 1.0.2: nine columns, five seconds past the trigger. Wiring and libraries are unchanged.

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
- **The pod is silent while it records**, for five seconds. The page shows Recording and picks up the result when the pod answers again. The exception is a throw armed with live numbers on, on firmware 2.2.0.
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
- Firmware 2.2.0 only: `INFO` and `/api/hello` end in `live=1`. `ARM LIVE` arms like `ARM` and has the pod answer requests while that capture records; `STATUS` then answers `RECORDING`. `GET /api/peek?from=N` answers with bytes, little-endian: a 16-byte header (format 1 as a byte; state as a byte, 0 IDLE, 1 ARMED, 2 RECORDING, 3 READY, 4 SENSOR_ERROR; capture number as 16 bits, up by one at each arm; first row sent, rows held and trigger time in microseconds since arming, 32 bits each), then at most 64 rows of 28 bytes (time in microseconds since arming as 32 bits, then acceleration in g and gyro in rad/s as six 32-bit floats). Rows are numbered from the trigger on, so none are sent while armed.
- On USB the commands are lines of text on the console serial port (115200 baud, any line ending), and the replies are lines on the same port. The pod's own console messages share that port; the page ignores lines it does not know.

## Tests and tools

From the `firmware` folder, with Python 3 and nothing else installed:

    python3 tests/run_tests.py firmware_2.1.0/code.py
    python3 tests/run_tests.py firmware_2.2.0/code.py

To build the package (`code.py`, the page files and this note) from the repository:

    python3 package_wifi.py           the newest Wi-Fi firmware, 2.2.0
    python3 package_wifi.py 2.1.0     firmware 2.1.0 with the current page

To try the page against the firmware without the board, run the firmware on your computer and open <http://localhost:8080/?link=wifi>. The sensors are simulated: the disc is "thrown" three seconds after each Arm.

    python3 tests/local_pod.py

To have it play a saved capture through the sensors instead, so the page sees a real throw as it happens:

    python3 tests/local_pod.py --throw ../tests/fixtures/field-2026-11-27/throw-5.csv
