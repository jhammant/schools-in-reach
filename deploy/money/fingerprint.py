"""One hash of every built School Money page, so that deploy.sh can tell IndexNow only when a page changed, and only once
the new pages are live. (The sitemap's dates are those of the data, so they do not show that a new build has replaced the
old one.) Python stdlib only.

  python3 deploy/money/fingerprint.py write site_money                 before the upload: write data/pages.sha256
  python3 deploy/money/fingerprint.py wait site_money --seconds 1200   after it: exit 0 once the live site serves that hash
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from pipeline.seo import indexnow  # noqa: E402

LIVE = "https://money.schoolsinreach.com/data/pages.sha256"
ASSET_VERSION = re.compile(rb"\?v=[0-9a-f]{10}")  # added to every page's script and style links by build_money.versioned


def fingerprint(site: Path) -> str:
    """The hash of every page's path and HTML. A new version of a script or stylesheet alone does not change it."""
    pages = hashlib.sha256()
    for path in sorted(site.rglob("*.html")):
        pages.update(f"{path.relative_to(site).as_posix()}\0".encode())
        pages.update(hashlib.sha256(ASSET_VERSION.sub(b"", path.read_bytes())).digest())
    return pages.hexdigest()


def wait_until_live(expected: str, seconds: int, interval=30, fetch=indexnow.fetch, sleep=time.sleep, clock=time.monotonic) -> bool:
    """True once the live site serves this hash; False if it has not within `seconds`."""
    deadline = clock() + seconds
    while True:
        try:
            if fetch(LIVE).strip() == expected:
                return True
        except (OSError, ValueError):  # not there yet, or the network is down
            pass
        if clock() + interval > deadline:
            return False
        sleep(interval)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("write", "wait"))
    parser.add_argument("site", type=Path)
    parser.add_argument("--seconds", type=int, default=0, help="how long to wait for the deploy to go live (default 0)")
    args = parser.parse_args(argv)
    stamp = args.site / "data/pages.sha256"
    if args.command == "write":
        stamp.write_text(fingerprint(args.site) + "\n", encoding="utf-8")
        return 0
    if wait_until_live(stamp.read_text(encoding="utf-8").strip(), args.seconds):
        return 0
    print(f"The new pages were not live after {args.seconds}s.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
