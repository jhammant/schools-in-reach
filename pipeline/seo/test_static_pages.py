"""Checks on the hand-written pages in site/: search and share tags, the icon and what loads analytics."""
from html.parser import HTMLParser
import html
import json
from pathlib import Path
import re
import struct
import unittest

from pipeline.seo import build_pages as seo
from pipeline.seo import test_build_pages as fixtures

SITE = Path(__file__).resolve().parents[2] / "site"
BASE = "https://www.schoolsinreach.com"
PAGES = {"index.html": "/", "about.html": "/about.html", "apply.html": "/apply.html", "primary.html": "/primary.html", "faq.html": "/faq.html",
         "privacy.html": "/privacy.html", "contact/index.html": "/contact/", "agents/index.html": "/agents/",
         "compare-catchment-checkers.html": "/compare-catchment-checkers.html"}
# js/app.js starts analytics on the map; js/page-analytics.js on pages without map state.
MEASURED = {"index.html": "js/app.js", "about.html": "js/page-analytics.js", "apply.html": "js/page-analytics.js", "primary.html": "js/page-analytics.js",
            "faq.html": "js/page-analytics.js", "agents/index.html": "/js/page-analytics.js", "contact/index.html": "/js/page-analytics.js",
            "compare-catchment-checkers.html": "js/page-analytics.js"}


class Head(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.meta, self.links, self.scripts, self.schemas = {}, {}, [], []
        self.in_json = False
        self.feed(Path(path).read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta":
            self.meta[a.get("name", a.get("property"))] = a.get("content")
        if tag == "link":
            self.links[a.get("rel")] = a.get("href")
        if tag == "script" and a.get("type") == "application/ld+json":
            self.in_json, self.json_text = True, ""
        elif tag == "script" and a.get("src"):
            self.scripts.append(a["src"])

    def handle_data(self, text):
        if self.in_json:
            self.json_text += text

    def handle_endtag(self, tag):
        if tag == "script" and self.in_json:
            self.schemas.extend(json.loads(self.json_text))
            self.in_json = False


class StaticPagesTest(unittest.TestCase):
    def test_every_page_has_canonical_share_tags_and_icon(self):
        for name, path in PAGES.items():
            with self.subTest(page=name):
                # Arrange
                url = BASE + path
                # Act
                head = Head(SITE / name)
                # Assert
                self.assertEqual(head.links["canonical"], url)
                self.assertEqual(head.meta["og:url"], url)
                self.assertTrue(head.meta["description"])
                self.assertEqual(head.meta["og:description"], head.meta["description"])
                self.assertEqual(head.meta["twitter:description"], head.meta["description"])
                self.assertEqual(head.meta["og:title"], head.meta["twitter:title"])
                self.assertEqual(head.meta["og:image"], BASE + "/og.png")
                self.assertEqual(head.meta["twitter:image"], BASE + "/og.png")
                self.assertEqual(head.meta["twitter:card"], "summary_large_image")
                self.assertTrue((SITE / head.links["icon"].lstrip("/")).is_file())

    def test_share_image_is_a_1200_by_630_png(self):
        # Arrange
        data = (SITE / "og.png").read_bytes()
        # Act
        width, height = struct.unpack(">II", data[16:24])
        # Assert
        self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual((width, height), (1200, 630))
        self.assertEqual((Head(SITE / "index.html").meta["og:image:width"], Head(SITE / "index.html").meta["og:image:height"]), ("1200", "630"))

    def test_icon_files_exist_for_browsers_that_ask_for_them(self):
        # Arrange / Act
        svg = (SITE / "favicon.svg").read_text(encoding="utf-8")
        ico = (SITE / "favicon.ico").read_bytes()
        # Assert
        self.assertIn("<svg", svg)
        self.assertEqual(ico[:4], b"\x00\x00\x01\x00")

    def test_home_page_describes_the_site_and_its_publisher(self):
        # Arrange / Act
        head = Head(SITE / "index.html")
        by_type = {s["@type"]: s for s in head.schemas}
        # Assert
        self.assertEqual(set(by_type), {"WebSite", "Organization"})
        self.assertEqual(by_type["WebSite"]["url"], BASE + "/")
        self.assertEqual(by_type["WebSite"]["description"], head.meta["description"])
        self.assertEqual(by_type["WebSite"]["publisher"]["@id"], by_type["Organization"]["@id"])
        self.assertTrue((SITE / by_type["Organization"]["logo"].removeprefix(BASE + "/")).is_file())
        # Nothing the site cannot back up: no ratings, reviews or prices.
        self.assertFalse({"aggregateRating", "review", "offers"} & (set(by_type["WebSite"]) | set(by_type["Organization"])))

    def test_analytics_loads_on_content_pages_and_never_on_the_embed(self):
        for name, script in MEASURED.items():
            with self.subTest(page=name):
                # Arrange / Act
                scripts = Head(SITE / name).scripts
                # Assert
                self.assertEqual(scripts.count(script), 1)
        # The embed's URL carries a postcode, so it must stay unmeasured.
        embed = (SITE / "embed/index.html").read_text(encoding="utf-8")
        self.assertNotIn("page-analytics.js", embed)
        self.assertNotIn("analytics.js", (SITE / "js/embed.js").read_text(encoding="utf-8"))

    def test_privacy_page_describes_the_analytics_that_run(self):
        # Arrange
        measured = any((SITE / name).is_file() and script in Head(SITE / name).scripts
                       for name, script in MEASURED.items())
        # Act
        privacy = (SITE / "privacy.html").read_text(encoding="utf-8")
        about = (SITE / "about.html").read_text(encoding="utf-8")
        # Assert: pages are measured, so the privacy page must say so and never promise otherwise.
        self.assertTrue(measured)
        self.assertIn("counts page views with PostHog", privacy)
        self.assertIn("without cookies and without storing anything on your device", privacy)
        self.assertIn("which of a few buttons you pressed", privacy)        # agents.js sends button clicks
        self.assertNotIn("runs no analytics", privacy)
        self.assertNotIn("only if enabled", privacy)
        self.assertNotIn("only if enabled", about)

    def test_robots_allows_crawling_and_names_the_sitemap(self):
        # Arrange / Act
        robots = (SITE / "robots.txt").read_text(encoding="utf-8")
        # Assert
        self.assertIn("Allow: /", robots)
        self.assertNotIn("Disallow: /\n", robots)
        self.assertIn(f"Sitemap: {BASE}/sitemap.xml", robots)


class Body(HTMLParser):
    """Visible text, headings, links, ids and tables of a page (scripts and styles skipped)."""
    def __init__(self, path):
        super().__init__()
        self.text, self.h1, self.h2, self.links, self.ids, self.tables = [], "", [], [], set(), 0
        self._skip, self._heading, self._buf = 0, None, ""
        self.feed(Path(path).read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if a.get("id"):
            self.ids.add(a["id"])
        if tag in ("script", "style", "head"):
            self._skip += 1
        if tag in ("h1", "h2"):
            self._heading, self._buf = tag, ""
        if tag == "a" and a.get("href"):
            self.links.append(a["href"])
        if tag == "table":
            self.tables += 1

    def handle_endtag(self, tag):
        if tag in ("script", "style", "head"):
            self._skip -= 1
        if tag == self._heading:
            if tag == "h1":
                self.h1 = self._buf.strip()
            else:
                self.h2.append(self._buf.strip())
            self._heading = None

    def handle_data(self, data):
        if self._skip:
            return
        self.text.append(data)
        if self._heading:
            self._buf += data

    def plain(self):
        return " ".join(" ".join(self.text).split())


def paragraph_after(source, heading):
    """The plain text of the first <p> after an <h2> with this text."""
    m = re.search(r"<h2[^>]*>" + re.escape(heading) + r"</h2>\s*<p>(.*?)</p>", source, re.S)
    return html.unescape(re.sub(r"<[^>]+>", "", m.group(1))) if m else None


class AnswerPagesTest(unittest.TestCase):
    def test_faq_structured_data_repeats_visible_questions_and_answers(self):
        # Arrange
        head, body = Head(SITE / "faq.html"), Body(SITE / "faq.html")
        page_text = body.plain()
        # Act
        faq = [s for s in head.schemas if s["@type"] == "FAQPage"]
        # Assert
        self.assertEqual(len(faq), 1)
        questions = faq[0]["mainEntity"]
        names = [q["name"] for q in questions]
        self.assertIn("Which areas and schools are covered?", names)
        self.assertIn("How accurate are your chances, really?", names)
        for q in questions:
            with self.subTest(question=q["name"]):
                self.assertEqual(q["@type"], "Question")
                self.assertIn(q["name"], body.h2)
                self.assertIn(q["url"].split("#")[1], body.ids)
                self.assertIn(" ".join(q["acceptedAnswer"]["text"].split()), page_text)

    def test_comparison_page_compares_all_three_tools_without_prices(self):
        # Arrange
        source = (SITE / "compare-catchment-checkers.html").read_text(encoding="utf-8")
        # Act
        body = Body(SITE / "compare-catchment-checkers.html")
        # Assert
        self.assertIn("Locrating", body.h1)
        self.assertGreaterEqual(body.tables, 1)
        header = re.search(r"<thead>(.*?)</thead>", source, re.S).group(1)
        for tool in ("Schools in Reach", "Locrating", "School Guide"):
            self.assertIn(tool, header)
        self.assertTrue(any(u.startswith("https://www.locrating.com/") for u in body.links))
        self.assertTrue(any(u.startswith("https://www.schoolguide.co.uk/") for u in body.links))
        # Competitors' prices change; the page links to their pricing pages instead.
        self.assertNotIn("£", body.plain())

    def test_home_page_says_who_it_is_for_and_links_to_the_explanations(self):
        # Arrange
        source = (SITE / "index.html").read_text(encoding="utf-8")
        # Act
        links = Body(SITE / "index.html").links
        # Assert
        for heading in ("Who is Schools in Reach for?", "Why trust Schools in Reach?"):
            with self.subTest(heading=heading):
                answer = paragraph_after(source, heading)
                self.assertIsNotNone(answer)
                self.assertLess(len(answer.split()), 60)
        for page in ("about.html", "faq.html", "compare-catchment-checkers.html"):
            self.assertIn(page, links)

    def test_home_page_has_one_h1_and_static_text_under_the_map(self):
        # Arrange
        source = (SITE / "index.html").read_text(encoding="utf-8")
        body = Body(SITE / "index.html")
        # Act
        h1s = re.findall(r"<h1[\s>]", source)
        after_map = source.split('<div id="map"', 1)[1]
        about = re.search(r'<section class="home-about".*?</section>', after_map, re.S)
        # Assert: one heading in the HTML, and the welcome dialog (built by JavaScript) adds no second one.
        self.assertEqual(len(h1s), 1)
        self.assertTrue(body.h1)
        self.assertNotIn("<h1", (SITE / "js/welcome.js").read_text(encoding="utf-8"))
        self.assertIsNotNone(about)
        text = html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"<!--.*?-->", "", about.group(0), flags=re.S)))
        self.assertGreater(len(text.split()), 150)
        for page in ("/primary.html", "/apply.html", "/faq.html", "/council/"):
            self.assertIn(f'href="{page}"', about.group(0))
        self.assertGreaterEqual(about.group(0).count('href="/council/'), 4)
        self.assertNotIn("<script", about.group(0))

    def test_apply_page_leads_with_the_primary_deadline_and_says_secondary_has_closed(self):
        # Arrange
        source = (SITE / "apply.html").read_text(encoding="utf-8")
        head, body = Head(SITE / "apply.html"), Body(SITE / "apply.html")
        # Act
        now = re.search(r'<div class="now" id="now">(.*?)</div>', source, re.S).group(1)
        before_steps = source.split('<ol class="steps">', 1)[0]
        # Assert
        self.assertIn("15 January 2027", head.meta["description"])
        self.assertIn("15 January 2027", re.search(r"<title>(.*?)</title>", source).group(1))
        self.assertIn('id="now"', before_steps)
        self.assertLess(now.index("15 January 2027"), now.index("31 October"))
        self.assertIn("has passed", now)
        self.assertIn("late", now)
        self.assertIn("primary.html", body.links)
        self.assertIn("https://www.gov.uk/schools-admissions/how-to-apply", source)
        self.assertNotIn("closes on <strong>31 October", source)

    def test_primary_page_is_linked_from_the_home_page_and_the_apply_page(self):
        # Arrange / Act
        home, apply_links = Body(SITE / "index.html").links, Body(SITE / "apply.html").links
        primary = Body(SITE / "primary.html")
        # Assert
        self.assertIn("/primary.html", home)
        self.assertIn("primary.html", apply_links)
        self.assertIn("15 January 2027", primary.h1)

    def test_no_hand_written_page_or_script_promises_an_early_december_date(self):
        for path in [*SITE.glob("*.html"), *SITE.glob("js/*.js"), *SITE.glob("js/*.mjs"), SITE / "llms.txt"]:
            with self.subTest(file=path.name):
                # Arrange / Act
                text = " ".join(path.read_text(encoding="utf-8").replace("//", " ").split())
                # Assert
                self.assertNotIn("early " + "December", text)

    def test_comparison_page_is_linked_from_the_faq_and_llms_txt(self):
        # Arrange / Act
        faq_links = Body(SITE / "faq.html").links
        llms = (SITE / "llms.txt").read_text(encoding="utf-8")
        # Assert
        self.assertIn("compare-catchment-checkers.html", faq_links)
        self.assertIn(BASE + "/compare-catchment-checkers.html", llms)

    def test_internal_links_and_anchors_on_answer_pages_resolve(self):
        for name in ("index.html", "faq.html", "about.html", "compare-catchment-checkers.html", "apply.html", "primary.html", "privacy.html", "contact/index.html"):
            for href in Body(SITE / name).links:
                if href.startswith(("http", "mailto:", "/council/", "/agents/")) or href in ("./", "/"):
                    continue
                with self.subTest(page=name, href=href):
                    # Arrange
                    path, _, anchor = href.partition("#")
                    target = SITE / (path.lstrip("/") or name)
                    if path.endswith("/"):
                        target /= "index.html"
                    # Act / Assert
                    self.assertTrue(target.is_file())
                    if anchor:
                        self.assertIn(anchor, Body(target).ids)


class WhoRunsItTest(unittest.TestCase):
    """Who runs the site, how to reach them, and what is said about cookies and adverts."""
    TRUST_LINKS = ("/about.html", "/contact/", "/privacy.html")

    def read(self, name):
        return (SITE / name).read_text(encoding="utf-8")

    def test_every_hand_written_page_ends_with_about_contact_and_privacy(self):
        for name in PAGES:
            with self.subTest(page=name):
                # Arrange / Act
                footers = re.findall(r"<footer\b.*?</footer>", self.read(name), re.S)
                # Assert: one footer, carrying the same line as the generated pages.
                self.assertEqual(len(footers), 1)
                self.assertIn(seo.TRUST_LINKS, footers[0])

    def test_generated_pages_end_with_about_contact_and_privacy(self):
        # Arrange
        fixture = fixtures.BuildTest("test_quality_gate_and_closed_exclusion")
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        pages = {"school": fixture.path(100001), "thin school": fixture.path(100002),
                 "council": fixture.site / "council/test-and-vale/index.html", "council list": fixture.site / "council/index.html"}
        for kind, path in pages.items():
            with self.subTest(page=kind):
                # Act
                footer = re.search(r"<footer>.*?</footer>", path.read_text(encoding="utf-8"), re.S).group(0)
                # Assert
                for href in self.TRUST_LINKS:
                    self.assertIn(f'<a href="{href}">', footer)

    def test_about_contact_and_privacy_name_the_company_and_carry_the_address_without_javascript(self):
        # Arrange
        email = re.search(r'^  contactEmail: "([^"]+)"', self.read("js/config.js"), re.M).group(1)
        for name in ("about.html", "contact/index.html", "privacy.html"):
            with self.subTest(page=name):
                # Act
                source, text = self.read(name), Body(SITE / name).plain()
                # Assert
                self.assertIn(f'href="mailto:{email}">{email}</a>', source)
                self.assertIn("ROLOZOLO LTD", text)
                self.assertIn("Hammant Labs", text)
                self.assertNotIn("coming soon", text.lower())

    def test_contact_page_says_what_to_write_about_and_what_we_cannot_do(self):
        # Arrange / Act
        text = Body(SITE / "contact/index.html").plain()
        # Assert
        for words in ("distance", "missing", "privacy", "working days", "can't advise on your child's application"):
            with self.subTest(words=words):
                self.assertIn(words, text)

    def test_contact_page_sends_each_nation_and_each_appeal_to_the_right_place(self):
        # Arrange / Act
        body = Body(SITE / "contact/index.html")
        text = body.plain()
        # Assert: Northern Ireland's councils have no part in admissions, and no council decides an appeal.
        self.assertIn("In England, Scotland and Wales , ask your council's admissions team", text)
        self.assertIn("In Northern Ireland , ask the Education Authority, not your council", text)
        self.assertIn("https://www.eani.org.uk/parents/admissions", body.links)
        self.assertIn("In England and Wales an independent panel decides, and in Northern Ireland an independent tribunal", text)
        self.assertNotIn("the one that counts", text)

    def test_contact_answers_with_and_without_the_slash_and_is_never_cached(self):
        # Arrange
        nginx = (SITE.parent / "deploy/railway/nginx.conf.template").read_text(encoding="utf-8")
        # Act
        block = re.search(r"^  location = /contact \{(.*)\}$", nginx, re.M)
        # Assert: /contact/ is the folder's own index.html; /contact is served the same file.
        self.assertTrue((SITE / "contact/index.html").is_file())
        self.assertIsNotNone(block)
        self.assertIn("try_files /contact/index.html =404;", block.group(1))
        self.assertIn('add_header Cache-Control "no-cache, must-revalidate";', block.group(1))
        # Served from two addresses, so nothing on the page may be relative to either.
        self.assertEqual(re.findall(r'(?:href|src)="(?!/|https://|mailto:)[^"]*"', self.read("contact/index.html")), [])

    def test_no_page_says_the_site_has_no_cookies_or_keeps_nothing(self):
        for name in PAGES:
            with self.subTest(page=name):
                # Arrange / Act
                text = Body(SITE / name).plain().lower()
                # Assert: Google's adverts use cookies, and a web server keeps logs.
                self.assertNotIn("no cookies", text)
                self.assertNotIn("nothing is stored on our servers", text)

    def test_privacy_page_tells_the_truth_about_adverts(self):
        # Arrange
        body = Body(SITE / "privacy.html")
        # Act
        text = body.plain()
        # Assert: what Google requires a page with its adverts to say, and how to opt out.
        self.assertIn("Third parties, including Google, use cookies to serve adverts", text)
        self.assertIn("still use cookies or similar storage", text)
        self.assertIn("https://adssettings.google.com", body.links)
        self.assertIn("https://policies.google.com/technologies/partner-sites", body.links)
        # ads.js fetches Google's script as the page opens, so nothing may promise that it waits.
        for promise in ("only after that choice", "first see Google's consent message", "only if you agree"):
            self.assertNotIn(promise, text)
        # build_pages.py gives advert places only to school pages with one of these figures, which are a minority.
        self.assertNotIn("most school pages", text)
        self.assertIn("school pages that show applications, offers or last distances", text)
        self.assertNotIn("offer figures", text)

    def test_privacy_page_names_every_outside_service_the_pages_fetch_from(self):
        # Arrange: every address in the site's own code, and in the script that writes the Area tab's
        # map layers (their addresses reach the browser in site/data, which is not in the repository).
        named = {"api.postcodes.io": "postcodes.io", "ipwho.is": "ipwho.is", "data.police.uk": "data.police.uk",
                 "cdnjs.cloudflare.com": "cdnjs", "cdn.jsdelivr.net": "jsDelivr", "pagead2.googlesyndication.com": "Google AdSense",
                 "eu.i.posthog.com": "PostHog", "tiles.schoolsinreach.com": "Our own tile server",
                 "pages.hammantlabs.com": "our own database on Amazon Web Services", "buy.stripe.com": "Stripe",
                 "environment.data.gov.uk": "Environment Agency", "ukair.maps.rcdo.co.uk": "Ricardo"}
        # Links a visitor may follow, the site itself, names in markup, and what only the build reads.
        not_fetched = {"www.schoolsinreach.com", "schema.org", "www.gov.uk", "www.gov.wales", "www.mygov.scot", "education.hackney.gov.uk", "www.eadmissions.org.uk",
                       "my11plustutor.co.uk", "protomaps.com", "www.openstreetmap.org",
                       "www.opengis.net", "www.w3.org", "uk-air.defra.gov.uk"}
        sources = [SITE / "index.html", SITE / "embed/index.html", SITE / "widget.js", *SITE.glob("js/*.js"),
                   SITE.parent / "pipeline/geo/env_layers.py"]
        # Act
        hosts = {h for path in sources for h in re.findall(r"https?://([a-z0-9-]+(?:\.[a-z0-9-]+)+)", path.read_text(encoding="utf-8"))}
        text = Body(SITE / "privacy.html").plain()
        # Assert: a new address must be put in one list or the other, and what is fetched must be on the page.
        self.assertEqual(hosts - not_fetched, set(named))
        for host, words in named.items():
            with self.subTest(host=host):
                self.assertIn(words, text)

    def test_privacy_page_names_every_place_that_puts_a_postcode_in_the_server_log(self):
        # Arrange: the agents page and the widget both send the postcode as part of an address, and so does
        # the home page's search when it is used before app.js is ready (takePostcodeFromAddress).
        agents, widget, home = [(SITE / name).read_text(encoding="utf-8") for name in ("js/agents.js", "widget.js", "index.html")]
        self.assertRegex(home, r'<form id="search"(?![^>]*method="post")[^>]*>\s*<label[^>]*>Postcode</label>\s*<input id="postcode" name="postcode"')
        self.assertIn('src.searchParams.set("postcode", postcode)', agents)
        self.assertIn('["postcode", "agent", "phase"]', widget)
        # Act
        section = Body(SITE / "privacy.html").plain().split("What our server records")[1].split("Which third parties")[0]
        # Assert
        for place in ("school's own page", "on the home page before the page has finished loading", "our page for estate agents", "our widget on an estate agent's site"):
            self.assertIn(place, section)

    def test_privacy_page_says_what_use_my_location_does(self):
        # Arrange
        scripts = "".join(p.read_text(encoding="utf-8") for p in (SITE / "js").glob("*.js"))

        # Act
        sentence = re.search(r'<p id="use-my-location">(.*?)</p>', self.read("privacy.html"))

        # Assert: true of the scripts (a press asks once, and the position is never saved), and said only once.
        self.assertIsNotNone(sentence)
        self.assertIn("once", sentence.group(1))
        self.assertIn("we don't save it", sentence.group(1))
        self.assertEqual(scripts.count(".getCurrentPosition("), 1)
        self.assertNotIn("watchPosition", scripts)
        self.assertNotIn("decline precise location", self.read("privacy.html"))

    def test_privacy_page_says_map_layers_show_others_where_you_look(self):
        # Arrange / Act
        text = Body(SITE / "privacy.html").plain()
        layers = re.search(r"<tr><td>Turn on a flood, noise or air quality layer.*?</tr>", self.read("privacy.html"))
        # Assert: only the base map is ours; the layers' owners are sent the area on screen.
        self.assertNotIn("no third-party map company sees", text)
        self.assertIsNotNone(layers)
        self.assertIn("The part of the map on your screen", layers.group(0))


if __name__ == "__main__":
    unittest.main()
