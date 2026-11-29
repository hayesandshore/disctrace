"""Collect what goes on the board for a Wi-Fi firmware: code.py and the page.

    python3 firmware/package_wifi.py            the newest Wi-Fi firmware
    python3 firmware/package_wifi.py 2.1.0      that version, with today's page

Writes firmware/build/DGT-1_wifi_<version>/ and a zip of it. Inside, the
CIRCUITPY folder holds exactly what to copy onto the board, and INSTALL.md
says how. The page is always the one in this repository, so packaging an
older firmware again is how its copy of the page is brought up to date.
"""
import re
import shutil
import sys
from pathlib import Path

FIRMWARE = Path(__file__).resolve().parent
REPO = FIRMWARE.parent


def wifi_sources():
    """{version: code.py} for every Wi-Fi firmware in this folder."""
    found = {}
    for source in FIRMWARE.glob("firmware_*/code.py"):
        text = source.read_text()
        if "import wifi" in text:
            found[re.search(r'^VERSION = "([^"]+)"', text, re.M).group(1)] = source
    return found


def main(asked=None):
    sources = wifi_sources()
    version = asked or max(sources, key=lambda name: tuple(int(part) for part in name.split(".")))
    if version not in sources:
        sys.exit("No Wi-Fi firmware %s here. There is: %s" % (version, ", ".join(sorted(sources))))
    SOURCE = sources[version]
    out = FIRMWARE / "build" / ("DGT-1_wifi_" + version)
    if out.exists():
        shutil.rmtree(out)                      # only ever the folder this script made
    drive = out / "CIRCUITPY"
    (drive / "www" / "js").mkdir(parents=True)
    shutil.copy(SOURCE, drive / "code.py")
    for name in ("index.html", "style.css"):
        shutil.copy(REPO / name, drive / "www" / name)
    for script in sorted((REPO / "js").glob("*.js")):
        shutil.copy(script, drive / "www" / "js" / script.name)
    shutil.copy(FIRMWARE / "WIFI.md", out / "INSTALL.md")
    archive = shutil.make_archive(str(out), "zip", out.parent, out.name)
    size = sum(item.stat().st_size for item in drive.rglob("*") if item.is_file())
    print("Wrote %s" % out)
    print("Wrote %s" % archive)
    print("The CIRCUITPY folder holds %d files, %d kB." % (
        sum(1 for item in drive.rglob("*") if item.is_file()), round(size / 1000)))


if __name__ == "__main__":
    main(*sys.argv[1:2])
