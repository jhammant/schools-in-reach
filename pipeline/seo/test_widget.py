"""Widget contracts and generator integration; all builds use temporary fixtures."""
import json
from pathlib import Path
import re
import unittest
import xml.etree.ElementTree as ET

from pipeline.seo import build_pages as seo
from pipeline.seo import test_build_pages as fixtures

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "site"


class WidgetTest(unittest.TestCase):
    def test_agent_registry_schema(self):
        agents = json.loads((SITE / "agents.json").read_text())
        self.assertIsInstance(agents, list)
        self.assertTrue(agents)
        ids = set()
        hostname = r"(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*"
        for agent in agents:
            self.assertRegex(agent["id"], r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
            self.assertNotIn(agent["id"], ids)
            ids.add(agent["id"])
            self.assertIsInstance(agent["name"], str)
            self.assertTrue(agent["name"].strip())
            self.assertIn(agent["status"], ("active", "trial", "cancelled"))
            self.assertIsInstance(agent["domains"], list)
            self.assertTrue(agent["domains"])
            for domain in agent["domains"]:
                self.assertIsNotNone(re.fullmatch(hostname, domain), domain)

    def fixture(self):
        fixture = fixtures.BuildTest("test_quality_gate_and_closed_exclusion")
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        return fixture

    def test_generated_slugs_match_every_school_path_and_exclude_closed(self):
        fixture = self.fixture()
        maps = sorted((fixture.site / "embed/slugs").glob("*.json"))
        self.assertEqual([p.stem for p in maps], ["999"])  # one small map per council, not one national file
        slugs = {k: v for p in maps for k, v in json.loads(p.read_text()).items()}
        self.assertEqual(len(slugs), fixture.summary["schools"])
        self.assertFalse((fixture.site / "embed/slugs.json").exists())
        self.assertNotIn("100003", slugs)
        for urn, slug in slugs.items():
            self.assertTrue((fixture.site / f"school/{urn}-{slug}/index.html").is_file())
        self.assertEqual(slugs["100001"], "st-wyn-and-mary-s-school")

    def test_rebuild_preserves_embed_source_and_replaces_slug_map(self):
        fixture = self.fixture()
        source = fixture.site / "embed/index.html"
        source.write_text("widget source")
        fixture.write("data/la/999/schools.json", {"schools": [{**fixture.school, "name": "Renamed School"}]})
        seo.build(fixture.site)
        self.assertEqual(source.read_text(), "widget source")
        self.assertEqual(json.loads((fixture.site / "embed/slugs/999.json").read_text()), {"100001": "renamed-school"})

    def test_agents_in_sitemap_and_generated_navigation(self):
        fixture = self.fixture()
        urls = [n.text for n in ET.parse(fixture.site / "sitemaps/pages.xml").findall("{*}url/{*}loc")]
        self.assertIn(seo.BASE + "/agents/", urls)
        self.assertEqual(fixture.path(100001).read_text().count('href="/agents/"'), 2)

    def test_sales_metadata_and_valid_product_offer(self):
        path = SITE / "agents/index.html"
        page = fixtures.Page(path)
        self.assertIn("<title>School finder widget for estate agents | Schools in Reach</title>", path.read_text())
        self.assertEqual(page.canonical, seo.BASE + "/agents/")
        self.assertTrue(page.meta["description"])
        product = next(s for s in page.schemas if s["@type"] == "Product")
        offer = product["offers"]
        self.assertEqual(offer["@type"], "Offer")
        self.assertEqual(offer["price"], "29.00")
        self.assertEqual(offer["priceCurrency"], "GBP")
        self.assertEqual(offer["priceSpecification"]["unitText"], "branch per month")
        # Checkout is live, so the offer must not be marked as a pre-order.
        self.assertEqual(offer["availability"], "https://schema.org/InStock")

    def test_trial_buttons_reach_checkout_without_javascript(self):
        # Arrange
        html = (SITE / "agents/index.html").read_text()
        config = (SITE / "js/config.js").read_text()
        checkout = re.search(r'checkoutUrl: "(https://[^"]+)"', config).group(1)
        # Act
        buttons = re.findall(r'<a class="cta trial-cta" href="([^"]*)">', html)
        # Assert: the static page carries the same link config.js names, on both buttons.
        self.assertEqual(buttons, [checkout, checkout])
        self.assertNotIn("coming soon", html.lower())
        self.assertIn("https://billing.stripe.com/p/login/", html)

    def test_statement_name_is_stated(self):
        # Arrange
        path = SITE / "agents/index.html"
        # Act
        html = path.read_text()
        # Assert: buyers are told the name their bank will show.
        self.assertIn("card statement as ROLOZOLO LTD", html)
        self.assertIn("What will appear on our card statement?", html)

    def test_contact_address_shows_without_javascript_and_matches_config(self):
        # Arrange
        config = (SITE / "js/config.js").read_text()
        agents_email = re.search(r'agents: \{[^}]*contactEmail: "([^"]*)"', config).group(1)
        site_email = re.search(r'^  contactEmail: "([^"]*)"', config, re.M).group(1)
        for page, link_id, email in (("agents/index.html", "agents-contact-link", agents_email), ("privacy.html", "contact-email", site_email)):
            with self.subTest(page=page):
                # Act
                html = (SITE / page).read_text()
                # Assert: the static page carries the address config.js names, as a mail link, in view.
                self.assertRegex(email, r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
                self.assertIn(f'<a id="{link_id}" href="mailto:{email}">{email}</a>', html)
                self.assertNotIn("coming soon", html.lower())
        self.assertIn('<p id="agents-contact">', (SITE / "agents/index.html").read_text())

    def test_agents_footer_and_static_analytics_excludes_embed(self):
        html = (SITE / "agents/index.html").read_text()
        self.assertIn(seo.LABS_FOOTER, html)
        self.assertIn('<script type="module" src="/js/page-analytics.js"></script>', html)
        self.assertNotIn("nofollow", html)
        for path in ("embed/index.html", "js/embed.js"):
            text = (SITE / path).read_text()
            self.assertNotIn("analytics.js", text)
            self.assertNotIn("initAnalytics", text)

    def test_loader_size_and_safe_dom_construction(self):
        script = (SITE / "widget.js").read_bytes()
        self.assertLess(len(script), 3000)
        self.assertNotRegex(script.decode(), r"\beval\s*\(|\binnerHTML\b|document\.write")
        self.assertNotIn("innerHTML", (SITE / "js/embed.js").read_text())
        self.assertIn('event.origin !== frame.origin', script.decode())
        self.assertIn('api.frames.get(event.source)', script.decode())

    def test_embed_credit_and_no_map_or_blocking_frame_headers(self):
        html = (SITE / "embed/index.html").read_text()
        self.assertIn('School data by Schools in Reach', html)
        self.assertIn('target="_blank" rel="noopener"', html)
        self.assertNotIn("nofollow", html)
        self.assertNotIn("leaflet", html.lower())
        nginx = (ROOT / "deploy/railway/nginx.conf.template").read_text()
        directives = "\n".join(line for line in nginx.splitlines() if not line.lstrip().startswith("#"))
        self.assertNotRegex(directives.lower(), "x-frame-options|frame-ancestors|access-control-allow-origin")

    def test_widget_script_is_revalidated(self):
        # Arrange
        nginx = (ROOT / "deploy/railway/nginx.conf.template").read_text()
        # Act
        rules = re.findall(r"^  location ~\* (\S+) \{([^}]*)\}", nginx, re.M)
        script = next(body for pattern, body in rules if re.search(pattern, "/widget.js", re.I))
        # Assert
        self.assertIn('add_header Cache-Control "no-cache";', script)

    def test_registry_and_slug_maps_are_revalidated_by_browsers(self):
        # Arrange
        nginx = (ROOT / "deploy/railway/nginx.conf.template").read_text()
        for location in ("= /agents.json", "/embed/slugs/"):
            with self.subTest(location=location):
                # Act
                block = re.search(rf"^  location {re.escape(location)} \{{(.*)\}}$", nginx, re.M)
                # Assert: a browser must check for a newer copy, and a missing file is still a 404.
                self.assertIsNotNone(block)
                self.assertIn('add_header Cache-Control "no-cache";', block.group(1))
                self.assertRegex(block.group(1), r"try_files \$uri (?:\$uri/ )?=404;")


if __name__ == "__main__":
    unittest.main()
