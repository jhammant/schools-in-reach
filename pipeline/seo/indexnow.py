#!/usr/bin/env python3
"""Tell IndexNow engines (Bing, Yahoo, DuckDuckGo's Bing results, Ecosia, Yandex) about published pages.

Two parts, both stdlib only and both a no-op without INDEXNOW_KEY:

- write_key_file(root): the builds (pipeline/seo/build_pages.py for www, pipeline/money/build_money.py for
  money) write <key>.txt holding the key into the built site root, as https://www.indexnow.org/documentation
  requires. The key comes from the environment at build time and is never committed (.gitignore covers
  site/*.txt apart from the tracked ones; site_money/ is ignored whole).
- submit: after a deploy, read the host's live sitemap (following an index one level), wait until the live
  site serves the key file (and, with --expect-sitemap, the sitemap index just built), then POST the page
  URLs to https://api.indexnow.org/indexnow in batches of up to 10,000.

    INDEXNOW_KEY=... python3 pipeline/seo/indexnow.py submit https://www.schoolsinreach.com/sitemap.xml

Acceptance (200/202) means the engines were told, not that pages are indexed. Response bodies are never
printed: an error may echo the key.
"""
import argparse
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen
import xml.etree.ElementTree as ET

ENDPOINT = "https://api.indexnow.org/indexnow"
BATCH = 10_000
KEY_PATTERN = re.compile(r"[A-Za-z0-9-]{8,128}")
USER_AGENT = "schools-in-reach-indexnow/1.0"


def key_from_env(env=None):
    """The configured key, or None when unset. A malformed key is an error, never silently skipped."""
    key = (os.environ if env is None else env).get("INDEXNOW_KEY", "").strip()
    if not key:
        return None
    if not KEY_PATTERN.fullmatch(key):
        raise ValueError("INDEXNOW_KEY must be 8 to 128 characters of a-z, A-Z, 0-9 or '-'")
    return key


def is_key_file(path):
    """An IndexNow key file: <key>.txt whose whole content is its own name."""
    if path.suffix != ".txt" or not KEY_PATTERN.fullmatch(path.stem) or not path.is_file():
        return False
    try:
        return path.read_text(encoding="utf-8").strip() == path.stem
    except (OSError, UnicodeDecodeError):
        return False


def write_key_file(root, env=None):
    """Leave exactly the configured key file in the site root; returns its name, or None without a key.

    An old key's file is removed (a rotated key must stop verifying), but only files that are key files
    by content, so robots.txt, ads.txt and llms.txt can never match.
    """
    key = key_from_env(env)
    root = Path(root)
    for path in root.glob("*.txt"):
        if is_key_file(path) and path.stem != key:
            path.unlink()
    if key is None:
        return None
    (root / f"{key}.txt").write_text(key, encoding="utf-8")
    return f"{key}.txt"


class NoRedirect(HTTPRedirectHandler):
    """A redirect is an error: a same-host sitemap must not send the fetch to another host."""
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url, timeout=60):
    """GET a URL as text, refusing redirects."""
    with build_opener(NoRedirect).open(Request(url, headers={"User-Agent": USER_AGENT}), timeout=timeout) as response:
        return response.read().decode("utf-8")


def locations(xml_text):
    """('urlset' | 'sitemapindex', [loc, ...]) from a sitemap document."""
    root = ET.fromstring(xml_text)
    namespace = root.tag[:root.tag.index("}") + 1] if root.tag.startswith("{") else ""
    kind = root.tag.removeprefix(namespace)
    if kind not in ("urlset", "sitemapindex"):
        raise ValueError("Expected a sitemap urlset or sitemapindex")
    entry = "url" if kind == "urlset" else "sitemap"
    return kind, [n.text.strip() for n in root.findall(f"{namespace}{entry}/{namespace}loc") if n.text and n.text.strip()]


def index_entries(xml_text):
    """The (loc, lastmod) pairs of a sitemap index, to tell whether the live one is the one just built."""
    root = ET.fromstring(xml_text)
    return sorted((n.findtext("{*}loc", "").strip(), n.findtext("{*}lastmod", "").strip()) for n in root.findall("{*}sitemap"))


def same_host(url, host):
    parsed = urlsplit(url)
    return parsed.scheme == "https" and parsed.netloc.lower() == host.lower()


def collect_urls(sitemap_url, get=fetch):
    """Every page URL on the sitemap's host, following one sitemap index level, in order, without repeats."""
    host = urlsplit(sitemap_url).netloc
    kind, locs = locations(get(sitemap_url))
    if kind == "sitemapindex":
        pages = []
        for child in dict.fromkeys(locs):
            if same_host(child, host):
                child_kind, child_locs = locations(get(child))
                if child_kind == "urlset":
                    pages += child_locs
        locs = pages
    return list(dict.fromkeys(u for u in locs if same_host(u, host)))


def post(payload, timeout=60):
    """POST one IndexNow batch; returns the HTTP status (4xx/5xx included, the body is never read)."""
    request = Request(ENDPOINT, data=json.dumps(payload).encode("utf-8"), method="POST",
                      headers={"Content-Type": "application/json; charset=utf-8", "User-Agent": USER_AGENT})
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status
    except HTTPError as error:
        return error.code


def submit(host, key, urls, send=post):
    """One POST per 10,000 URLs; the statuses in order."""
    statuses = []
    for start in range(0, len(urls), BATCH):
        statuses.append(send({"host": host, "key": key, "keyLocation": f"https://{host}/{key}.txt", "urlList": urls[start:start + BATCH]}))
    return statuses


def wait_until_live(host, key, expect_index=None, wait=0, interval=30, get=fetch, sleep=time.sleep, clock=time.monotonic):
    """True once https://host/<key>.txt serves the key (and the live sitemap index matches expect_index);
    False if that has not happened within `wait` seconds. A detached deploy takes minutes to go live."""
    deadline = clock() + wait
    while True:
        try:
            ready = get(f"https://{host}/{key}.txt").strip() == key
            if ready and expect_index is not None:
                ready = index_entries(get(f"https://{host}/sitemap.xml")) == expect_index
        except (HTTPError, URLError, OSError, ValueError, ET.ParseError):
            ready = False
        if ready:
            return True
        if clock() + interval > deadline:
            return False
        sleep(interval)


def run(sitemap_url, env=None, expect_sitemap=None, wait=0, dry_run=False, get=fetch, send=post, sleep=time.sleep, clock=time.monotonic, out=print):
    """The submit command; returns the exit code. No key: nothing is fetched or sent, and 0."""
    key = key_from_env(env)
    if key is None:
        out("IndexNow: INDEXNOW_KEY is not set; nothing submitted.")
        return 0
    host = urlsplit(sitemap_url).netloc
    if urlsplit(sitemap_url).scheme != "https" or not host:
        raise ValueError(f"Sitemap must be an https URL: {sitemap_url}")
    expect = index_entries(Path(expect_sitemap).read_text(encoding="utf-8")) if expect_sitemap else None
    if not wait_until_live(host, key, expect, wait, get=get, sleep=sleep, clock=clock):
        out(f"IndexNow: https://{host}/ is not serving the key file{' and the new sitemap' if expect else ''} after {wait}s; nothing submitted.")
        return 1
    urls = collect_urls(sitemap_url, get)
    if not urls:
        out(f"IndexNow: {sitemap_url} lists no pages on {host}; nothing submitted.")
        return 1
    if dry_run:
        out(f"IndexNow: {len(urls):,} URLs on {host} ready; dry run, nothing sent.")
        return 0
    statuses = submit(host, key, urls, send)
    ok = all(s in (200, 202) for s in statuses)
    out(f"IndexNow: {len(urls):,} URLs on {host} in {len(statuses)} batch(es); status {', '.join(map(str, statuses))}" + ("" if ok else " (not accepted)") + ".")
    return 0 if ok else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    key_file = commands.add_parser("write-key", help="write <key>.txt into a built site root (no-op without INDEXNOW_KEY)")
    key_file.add_argument("root", type=Path)
    send = commands.add_parser("submit", help="submit every page in a live sitemap (no-op without INDEXNOW_KEY)")
    send.add_argument("sitemap", help="the live sitemap URL, e.g. https://www.schoolsinreach.com/sitemap.xml")
    send.add_argument("--expect-sitemap", type=Path, help="the sitemap.xml just built: wait until the live index matches it")
    send.add_argument("--wait", type=int, default=0, help="seconds to wait for the deploy to go live (default 0)")
    send.add_argument("--dry-run", action="store_true", help="fetch and count, but send nothing")
    args = parser.parse_args(argv)
    try:
        if args.command == "write-key":
            name = write_key_file(args.root)
            print(f"IndexNow: wrote {args.root / name}" if name else "IndexNow: INDEXNOW_KEY is not set; no key file written.")
            return 0
        return run(args.sitemap, expect_sitemap=args.expect_sitemap, wait=args.wait, dry_run=args.dry_run)
    except (OSError, ValueError, URLError, ET.ParseError) as error:
        print(f"IndexNow failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
