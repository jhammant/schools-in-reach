"""IndexNow key file and submission, offline: every fetch and POST is a local fake."""
from pathlib import Path
import re
import tempfile
import unittest

from pipeline.seo import indexnow

KEY = "0123456789abcdef0123456789abcdef"
ROOT = Path(__file__).resolve().parents[2]


def urlset(*locs):
    return '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + "".join(f"<url><loc>{u}</loc></url>" for u in locs) + "</urlset>"


def sitemap_index(*pairs):
    return ('<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            + "".join(f"<sitemap><loc>{u}</loc><lastmod>{d}</lastmod></sitemap>" for u, d in pairs) + "</sitemapindex>")


class FakeWeb:
    """GET answers from a dict (missing URL: an error, like a 404); POSTs are recorded."""
    def __init__(self, pages):
        self.pages, self.gets, self.posts = dict(pages), [], []

    def get(self, url):
        self.gets.append(url)
        if url not in self.pages:
            raise OSError(f"404 {url}")
        return self.pages[url]

    def send(self, payload):
        self.posts.append(payload)
        return 202


INDEX = sitemap_index(("https://www.example.org/sitemaps/pages.xml", "2026-12-10"),
                      ("https://www.example.org/sitemaps/schools-1.xml", "2026-12-09"),
                      ("https://elsewhere.example/sitemap.xml", "2026-12-10"))
LIVE = {
    "https://www.example.org/sitemap.xml": INDEX,
    f"https://www.example.org/{KEY}.txt": KEY + "\n",
    "https://www.example.org/sitemaps/pages.xml": urlset("https://www.example.org/", "https://www.example.org/apply.html"),
    "https://www.example.org/sitemaps/schools-1.xml": urlset("https://www.example.org/school/1-a/", "https://www.example.org/",
                                                             "https://elsewhere.example/school/2-b/", "http://www.example.org/insecure/"),
}


class KeyTest(unittest.TestCase):
    def test_no_key_is_none_and_a_valid_key_is_returned(self):
        # Arrange / Act / Assert
        self.assertIsNone(indexnow.key_from_env({}))
        self.assertIsNone(indexnow.key_from_env({"INDEXNOW_KEY": "  "}))
        self.assertEqual(indexnow.key_from_env({"INDEXNOW_KEY": f" {KEY}\n"}), KEY)

    def test_a_malformed_key_is_an_error_that_does_not_echo_it(self):
        for bad in ("short", "has space in it", "x" * 129, "../../etc/passwd", "key.with.dots"):
            with self.subTest(bad=bad):
                # Act / Assert
                with self.assertRaises(ValueError) as caught:
                    indexnow.key_from_env({"INDEXNOW_KEY": bad})
                self.assertNotIn(bad, str(caught.exception))

    def test_the_key_file_is_written_and_an_old_one_removed(self):
        # Arrange: an old key's file and the site's own text files.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "fedcba9876543210.txt").write_text("fedcba9876543210")
            own = {"robots.txt": "User-agent: *\n", "ads.txt": "google.com, pub-1, DIRECT\n", "llms.txt": "# Schools in Reach\n",
                   "abcdef12.txt": "not a key file"}
            for name, text in own.items():
                (root / name).write_text(text)
            # Act
            name = indexnow.write_key_file(root, {"INDEXNOW_KEY": KEY})
            # Assert
            self.assertEqual(name, f"{KEY}.txt")
            self.assertEqual((root / name).read_text(), KEY)
            self.assertFalse((root / "fedcba9876543210.txt").exists())
            self.assertEqual({n: (root / n).read_text() for n in own}, own)

    def test_without_a_key_no_file_is_written_and_a_stale_one_goes(self):
        # Arrange
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / f"{KEY}.txt").write_text(KEY)
            (root / "robots.txt").write_text("User-agent: *\n")
            # Act
            name = indexnow.write_key_file(root, {})
            # Assert
            self.assertIsNone(name)
            self.assertEqual(sorted(p.name for p in root.iterdir()), ["robots.txt"])


class SitemapTest(unittest.TestCase):
    def test_an_index_is_followed_once_and_only_same_host_https_pages_kept(self):
        # Arrange
        web = FakeWeb(LIVE)
        # Act
        urls = indexnow.collect_urls("https://www.example.org/sitemap.xml", web.get)
        # Assert
        self.assertEqual(urls, ["https://www.example.org/", "https://www.example.org/apply.html", "https://www.example.org/school/1-a/"])
        self.assertNotIn("https://elsewhere.example/sitemap.xml", web.gets)

    def test_a_plain_urlset_is_read_directly(self):
        # Arrange
        web = FakeWeb({"https://www.example.org/sitemap.xml": urlset("https://www.example.org/a/")})
        # Act / Assert
        self.assertEqual(indexnow.collect_urls("https://www.example.org/sitemap.xml", web.get), ["https://www.example.org/a/"])

    def test_something_that_is_not_a_sitemap_is_refused(self):
        with self.assertRaises(ValueError):
            indexnow.locations("<html><body>Not found</body></html>")


class SubmitTest(unittest.TestCase):
    def test_batches_hold_at_most_10000_urls_with_the_key_location(self):
        # Arrange
        web = FakeWeb({})
        urls = [f"https://www.example.org/school/{i}/" for i in range(10_001)]
        # Act
        statuses = indexnow.submit("www.example.org", KEY, urls, web.send)
        # Assert
        self.assertEqual(statuses, [202, 202])
        self.assertEqual([len(p["urlList"]) for p in web.posts], [10_000, 1])
        self.assertEqual(web.posts[0]["keyLocation"], f"https://www.example.org/{KEY}.txt")
        self.assertEqual({p["host"] for p in web.posts}, {"www.example.org"})
        self.assertEqual(web.posts[1]["urlList"], [urls[-1]])

    def test_without_a_key_nothing_is_fetched_or_sent(self):
        # Arrange
        web, said = FakeWeb(LIVE), []
        # Act
        code = indexnow.run("https://www.example.org/sitemap.xml", env={}, get=web.get, send=web.send, out=said.append)
        # Assert
        self.assertEqual(code, 0)
        self.assertEqual((web.gets, web.posts), ([], []))
        self.assertIn("not set", said[0])

    def test_a_live_site_gets_every_page_submitted(self):
        # Arrange
        web, said = FakeWeb(LIVE), []
        # Act
        code = indexnow.run("https://www.example.org/sitemap.xml", env={"INDEXNOW_KEY": KEY}, get=web.get, send=web.send, out=said.append)
        # Assert
        self.assertEqual(code, 0)
        self.assertEqual(len(web.posts), 1)
        self.assertEqual(len(web.posts[0]["urlList"]), 3)
        self.assertNotIn(KEY, said[0])

    def test_a_dry_run_sends_nothing(self):
        # Arrange
        web, said = FakeWeb(LIVE), []
        # Act
        code = indexnow.run("https://www.example.org/sitemap.xml", env={"INDEXNOW_KEY": KEY}, dry_run=True, get=web.get, send=web.send, out=said.append)
        # Assert
        self.assertEqual(code, 0)
        self.assertEqual(web.posts, [])
        self.assertIn("3 URLs", said[0])

    def test_it_waits_for_the_new_deploy_then_gives_up_without_sending(self):
        # Arrange: the live site still serves yesterday's sitemap index.
        with tempfile.TemporaryDirectory() as directory:
            built = Path(directory) / "sitemap.xml"
            built.write_text(sitemap_index(("https://www.example.org/sitemaps/pages.xml", "2026-12-11")))
            web, said, slept = FakeWeb(LIVE), [], []

            def sleep(seconds):  # a fake clock: sleeping moves it on
                slept.append(seconds)

            # Act
            code = indexnow.run("https://www.example.org/sitemap.xml", env={"INDEXNOW_KEY": KEY}, expect_sitemap=built, wait=90,
                                get=web.get, send=web.send, sleep=sleep, clock=lambda: sum(slept), out=said.append)
        # Assert
        self.assertEqual(code, 1)
        self.assertEqual(web.posts, [])
        self.assertGreaterEqual(len(slept), 2)
        self.assertIn("not serving", said[0])

    def test_it_submits_once_the_live_index_matches_the_build(self):
        # Arrange
        with tempfile.TemporaryDirectory() as directory:
            built = Path(directory) / "sitemap.xml"
            built.write_text(INDEX)
            web = FakeWeb(LIVE)
            # Act
            code = indexnow.run("https://www.example.org/sitemap.xml", env={"INDEXNOW_KEY": KEY}, expect_sitemap=built,
                                get=web.get, send=web.send, out=lambda _: None)
        # Assert
        self.assertEqual(code, 0)
        self.assertEqual(len(web.posts), 1)

    def test_a_missing_key_file_on_the_live_site_stops_submission(self):
        # Arrange
        pages = {k: v for k, v in LIVE.items() if not k.endswith(".txt")}
        web = FakeWeb(pages)
        # Act
        code = indexnow.run("https://www.example.org/sitemap.xml", env={"INDEXNOW_KEY": KEY}, get=web.get, send=web.send, out=lambda _: None)
        # Assert
        self.assertEqual(code, 1)
        self.assertEqual(web.posts, [])

    def test_a_rejected_batch_is_a_failure(self):
        # Arrange
        web = FakeWeb(LIVE)
        # Act
        code = indexnow.run("https://www.example.org/sitemap.xml", env={"INDEXNOW_KEY": KEY}, get=web.get, send=lambda p: 403, out=lambda _: None)
        # Assert
        self.assertEqual(code, 1)


class DeployScriptTest(unittest.TestCase):
    """Both deploy scripts submit only after `railway up`, only with a key, and never fail the deploy over it."""
    def test_the_post_deploy_step_is_optional_and_last(self):
        for script, host in (("deploy/railway/deploy.sh", "www.schoolsinreach.com"), ("deploy/money/deploy.sh", "money.schoolsinreach.com")):
            with self.subTest(script=script):
                # Arrange
                text = (ROOT / script).read_text(encoding="utf-8")
                # Act
                step = re.search(r'if \[ -n "\$\{INDEXNOW_KEY:-\}" \]; then\n(.*?)\nfi\n', text, re.S)
                # Assert
                self.assertIsNotNone(step)
                self.assertGreater(step.start(), text.index("railway up"))
                self.assertIn(f"indexnow.py\" submit https://{host}/sitemap.xml", step.group(1))
                self.assertIn("--expect-sitemap", step.group(1))
                self.assertIn("|| echo", step.group(1))
                self.assertEqual(text.count("indexnow.py"), 1)


if __name__ == "__main__":
    unittest.main()
