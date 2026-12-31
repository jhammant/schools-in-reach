"""Offline fixture tests. Never read or alter the real school data."""
from copy import deepcopy
from datetime import date
from html.parser import HTMLParser
import json
import os
import re
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from pipeline.seo import build_pages as seo


def table_notes():
    return json.loads(Path(seo.__file__).with_name("table_notes.json").read_text())["notes"]


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.meta, self.links, self.schemas = {}, [], []
        self.canonical = None
        self.in_json = False
        self.json_text = ""
        self.feed(Path(path).read_text())

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta":
            self.meta[a.get("name", a.get("property"))] = a.get("content")
        if tag == "link" and a.get("rel") == "canonical":
            self.canonical = a["href"]
        if tag == "a":
            self.links.append(a.get("href"))
        if tag == "script" and a.get("type") == "application/ld+json":
            self.in_json, self.json_text = True, ""

    def handle_data(self, text):
        if self.in_json:
            self.json_text += text

    def handle_endtag(self, tag):
        if tag == "script" and self.in_json:
            self.schemas.extend(json.loads(self.json_text))
            self.in_json = False


class HelpersTest(unittest.TestCase):
    def test_slug_diacritics_ampersand_and_punctuation(self):
        self.assertEqual(seo.slug("Ysgol Ŵyn & Éire / St. Mary's"), "ysgol-wyn-and-eire-st-mary-s")

    def test_slug_length_and_trim(self):
        value = seo.slug("Long & " * 40)
        self.assertLessEqual(len(value), 80)
        self.assertFalse(value.startswith("-") or value.endswith("-"))
        self.assertRegex(value, r"^[a-z0-9-]+$")

    def test_title_length_rule(self):
        self.assertEqual(seo.school_title("Oak"), "Oak admissions, catchment & Ofsted | Schools in Reach")
        self.assertEqual(seo.school_title("St Andrew's Primary School"), "St Andrew's Primary School admissions, catchment & Ofsted")
        self.assertEqual(seo.shorten("First second third", 14), "First second…")
        long = seo.school_title("The exceptionally long school name " * 8)
        self.assertLessEqual(len(long), 70)
        self.assertTrue(long.endswith("…"))
        self.assertEqual(seo.shorten("X" * 100, 70), "…")

    def test_no_empty_or_metadata_only_quality_signals(self):
        self.assertFalse(seo.has_admissions({"years": {"2026": {"notes": ["No data"]}}}))
        self.assertEqual(seo.ofsted_facts({"latest": {"kind": "graded", "overall_effectiveness": "Not judged"}})[0], "")
        self.assertFalse(seo.has_admissions({"years": {"2026": {"max_distance": None}}}))
        self.assertTrue(seo.has_admissions({"years": {"2026": {"total_offers": 0}}}))

    def test_a_capacity_counts_for_indexing_but_is_not_offer_evidence(self):
        # Arrange: each kind of figure alone, and whether it says anything about who got in.
        cases = {"pan": ({"pan": 120}, False), "applications": ({"applications": 300}, True), "offers": ({"total_offers": 0}, True),
                 "distance": ({"max_distance": 0.4}, True), "band": ({"max_distance": {"A": None, "B": 0.4}}, True),
                 "all offered": ({"all_offered": True}, True), "notes": ({"notes": ["Nothing here."]}, False)}
        for name, (year, evidence) in cases.items():
            with self.subTest(figure=name):
                record = {"years": {"2025": year, "2026": {"max_distance": None}}}
                # Act / Assert
                self.assertEqual(seo.has_offer_evidence(record), evidence)
                self.assertEqual(seo.has_admissions(record), name != "notes")

    def test_not_published_needs_a_note_that_says_so(self):
        # Arrange: notes in the shapes the council parsers write, and the answer for a missing distance.
        cases = {"No distance is published for this school: places were filled by lottery.": seo.NOT_PUBLISHED,
                 "Published as N/A (F): faith school, no furthest distance published.": seo.NOT_PUBLISHED,
                 "Faith school: the council does not publish a furthest distance for it.": seo.NOT_PUBLISHED,
                 "Distance not published; the council directs enquiries to the school.": seo.NOT_PUBLISHED,
                 "The council publishes no allocation figures for this school.": seo.NOT_PUBLISHED,
                 "No applications or distance-of-last-offer outcome data is centrally published for this school.": seo.NOT_PUBLISHED,
                 "Only the cut-off distance is published here; applications and PAN are not published here.": seo.NOT_IN_FIGURES,
                 "The final places were allocated by lottery, so no distance cut-off applies.": seo.NOT_IN_FIGURES,
                 "Siblings: not published for this school.": seo.NOT_IN_FIGURES}
        for note, answer in cases.items():
            with self.subTest(note=note):
                # Act / Assert
                self.assertEqual(seo.missing_figure({"notes": [note]}, "distance"), answer)
        self.assertEqual(seo.missing_figure({}, "distance"), seo.NOT_IN_FIGURES)
        # Each figure is judged on its own.
        nothing = {"notes": "The council publishes no allocation figures for this school."}
        self.assertEqual([seo.missing_figure(nothing, k) for k in ("distance", "pan", "applications", "total_offers")],
                         [seo.NOT_PUBLISHED, seo.NOT_IN_FIGURES, seo.NOT_PUBLISHED, seo.NOT_PUBLISHED])

    def test_what_one_page_leaves_out_is_not_proof_the_council_does_not_publish_it(self):
        # Arrange: notes about the page, table or booklet that was read.
        notes = ["Only the cut-off (last-offered) distance is published for Oakshire schools on this page; applications, PAN and admission-criteria breakdowns are not published here.",
                 "Applications and distances are not published on this page; the distance is not published here.",
                 "No furthest distance is printed for this school in this year."]
        for note in notes:
            for figure in ("distance", "pan", "applications", "total_offers"):
                with self.subTest(note=note, figure=figure):
                    # Act / Assert
                    self.assertEqual(seo.missing_figure({"notes": [note]}, figure), seo.NOT_IN_FIGURES)
        # A capacity is always set by the school, so a blank box in a booklet says nothing about it.
        blank = {"notes": ["No applications, admission-number or distance-of-last-offer figures published for this school this year."]}
        self.assertEqual(seo.missing_figure(blank, "pan"), seo.NOT_IN_FIGURES)

    def test_a_missing_newest_year_is_named_when_an_older_year_has_a_distance(self):
        # Arrange
        record = {"years": {"2025": {"max_distance": 0.4}, "2026": {"notes": ["No distance is published for this school."]}}}
        # Act / Assert
        self.assertEqual(seo.missing_distance(record), "2026: not published")
        self.assertEqual(seo.missing_distance({}), seo.NOT_LOADED)

    def test_notes_for_the_parsers_are_reworded_for_readers(self):
        # Arrange
        notes = ["Only the published admission number is recorded (see module docstring).",
                 "Priority goes to a named area: modelled here as catchment_then_distance.",
                 "Criteria counts are published but are not parsed here.",
                 "This record's max_distance is the larger distance offered.",
                 "The school had no places left, so this is not recorded as all_offered.",
                 "Published breakdown (not machine-labelled -- criteria vary by school): 30 14 -- headed: Admission Number"]
        for note in notes:
            with self.subTest(note=note):
                # Act
                shown = seo.reader_note(note)
                # Assert
                self.assertNotRegex(shown, r"docstring|parsed|machine|modelled|[a-z]_[a-z]")
                self.assertTrue(shown.endswith("."))
        # "This page" and "here" meant the council's page; on ours they would mean Schools in Reach.
        page = seo.reader_note("Only the cut-off (last-offered) distance is published for Oakshire schools on this page; applications, PAN and admission-criteria breakdowns are not published here.")
        self.assertIn("The council page we used gives only the last distance offered", page)
        self.assertNotRegex(page, r"this page|\bhere\b")
        self.assertEqual(seo.reader_note("Offered to siblings first."), "Offered to siblings first.")

    def test_a_distance_for_one_group_only_is_explained_on_the_page(self):
        # Arrange: St Michael's, where 0.26 miles was the limit for one group and every foundation applicant got a place.
        entry = next(n for n in table_notes() if n["urn"] == "101049")
        record = {"years": {"2026": {"pan": 60, "max_distance": 0.256, "notes": [entry["note"]]}}}
        council = {"name": "Wandsworth", "nation": "England"}
        # Act
        page = seo.admissions_html([("Reception", record)], council, {"primary": {"101049": record}}, {"type": "Voluntary aided school"})
        # Assert
        self.assertIn("0.26 mi", page)
        self.assertIn("foundation places (up to 40), all applicants offered a place, 32", page)
        self.assertIn("then other children living in the priority area, by distance. The 0.26 miles is for that last group only", page)
        self.assertNotIn("headed", page)

    def test_every_written_out_table_holds_all_the_published_figures(self):
        # Arrange
        entries = table_notes()
        self.assertEqual(len({n["note"] for n in entries}), 13)
        for entry in entries:
            with self.subTest(school=entry["school"]):
                row = re.search(r"\): (.*?) -- headed: ", entry["note"]).group(1)
                metres = re.findall(r"(\d+)m\b", row)
                counts = re.findall(r"<?\d+(?![\dm])", row)
                # Act
                shown = seo.reader_note(entry["note"])
                # Assert: each count as often as the row has it, and the distance in miles.
                words = shown.replace("fewer than 5", "<5")
                for count in set(counts):
                    self.assertGreaterEqual(len(re.findall(rf"(?<![<\d.]){count}(?![\d.]\d)", words)), counts.count(count), count)
                for m in metres:
                    self.assertIn(f"The {int(m) / 1609.344:.2f} miles is for that last group only", shown)
                self.assertIn(f"for {entry['entry_year']} were shared", shown)

    def test_a_table_nobody_has_written_out_keeps_its_figures_and_headings(self):
        # Arrange
        note = "Published breakdown (not machine-labelled -- faith/foundation-place criteria vary by school): 60 All offered (32) 16 412m -- headed: Foundation Places Other children living within priority area"
        # Act
        shown = seo.reader_note(note)
        # Assert
        self.assertIn("60 All offered (32) 16 412m", shown)
        self.assertIn("Foundation Places Other children living within priority area", shown)
        self.assertIn("may be for one group only", shown)

    def test_what_two_pages_leave_out_is_not_said_of_the_whole_council(self):
        # Act
        shown = seo.reader_note("The method of measuring distance is not stated on these pages.")
        # Assert
        self.assertEqual(shown, "The method of measuring distance is not stated on the council pages we used.")

    def test_council_headings_promise_only_what_the_page_holds(self):
        self.assertIn("last distances offered", seo.council_heading("Oakshire", "England", 3))
        self.assertNotIn("distances", seo.council_heading("Oakshire", "England", 0))
        for nation in ("Scotland", "Wales", "Northern Ireland"):
            with self.subTest(nation=nation):
                self.assertNotRegex(seo.council_heading("Oakshire", nation, 0), "Ofsted|distance|results")

    def test_date_uses_data_dates_not_clock(self):
        self.assertEqual(seo.data_date({"generated": "2026-09-17T12:00:00Z", "data_as_at": {"state": "2026-08-31"}}), "2026-09-17")
        self.assertEqual(seo.data_date({"data_as_at": "2026-08-31"}), "2026-08-31")

    def test_report_card_has_no_invented_overall_grade(self):
        label, day, rows = seo.ofsted_facts({"latest": {"kind": "report_card", "date": "2026-03-01", "report_card": {"inclusion": "Expected standard"}}})
        self.assertEqual((label, day, rows), ("Report card: Expected standard in its graded area", "1 March 2026", [("Inclusion", "Expected standard")]))

    def test_area_grades_are_summarised_not_labelled_published(self):
        same = seo.ofsted_facts({"latest": {"date": "2025-01-22", "judgements": {"quality_of_education": "Outstanding", "leadership_and_management": "Outstanding", "safeguarding_effective": True}}})
        self.assertEqual(same[:2], ("Outstanding in all 2 graded areas", "22 January 2025"))
        mixed = seo.ofsted_facts({"latest": {"kind": "report_card", "report_card": {"inclusion": "Strong standard", "achievement": "Needs attention", "safeguarding_standards": "Met"}}})
        self.assertEqual(mixed[0], "Report card: Strong standard in 1 area, Needs attention in 1 area")

    def test_open_band_cutoffs_read_as_all_offered(self):
        year = {"max_distance": {"A": 350.7, "B": 0.62}}
        self.assertEqual(seo.distance_text(year), ["A: All offered", "B: 0.62 mi"])
        self.assertFalse(seo.is_open_band(5.386))
        self.assertTrue(seo.is_open_band(350.7))

    def test_the_last_distance_names_its_group_once(self):
        # Arrange
        cases = {"All": "distance went", "A": "distance in band A went", "Band 3": "distance in Band 3 went", "Open": "distance in the group “Open” went"}
        for group, words in cases.items():
            with self.subTest(group=group):
                # Act
                html = seo.admissions_history({"years": {"2026": {"max_distance": {group: 0.4}}}})
                # Assert
                self.assertIn(f"the last place offered on {words} to a child living 0.40 miles away.", html)

    def test_non_http_sources_not_executable(self):
        self.assertEqual(seo.safe_url("javascript:alert(1)"), "")
        self.assertEqual(seo.safe_url("https://example.org"), "https://example.org")

    def test_money_links_drop_the_legacy_money_prefix(self):
        # Arrange: clean paths from the standalone build, and the old /money-prefixed status bundle.
        cases = {"/school/100001-oak/": "/school/100001-oak/", "/money/school/100001-oak/": "/school/100001-oak/",
                 "/money": "/", "/money/": "/", seo.BASE_MONEY + "/council/hackney/": "/council/hackney/",
                 seo.BASE_MONEY + "/money/council/hackney/": "/council/hackney/", "/moneyish/": "/moneyish/"}
        for path, clean in cases.items():
            with self.subTest(path=path):
                # Act / Assert
                self.assertEqual(seo.money_url(path), seo.BASE_MONEY + clean)

    def test_nearby_distance_and_missing_coordinates(self):
        school = {"lat": 51, "lon": 0}
        self.assertLess(seo.proximity(school, {"lat": 51.01, "lon": 0}), seo.proximity(school, {"lat": 52, "lon": 0}))
        self.assertEqual(seo.proximity(school, {}), float("inf"))


class BuildTest(unittest.TestCase):
    def write(self, relative, value):
        path = self.site / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.site = Path(self.temp.name)
        self.crosslinks_path = self.site / "crosslinks.json"
        patcher = patch.object(seo, "CROSSLINKS_PATH", self.crosslinks_path)
        patcher.start()
        self.addCleanup(patcher.stop)
        # The committed house-offers snapshot only, never a deploy's cached copy.
        self.offers_snapshot = Path(seo.__file__).with_name("house_offers.json")
        offers = patch.object(seo, "HOUSE_OFFERS_PATHS", (self.offers_snapshot,))
        offers.start()
        self.addCleanup(offers.stop)
        # The admissions season switches by build date: pin it (10 December 2026: Reception applications open,
        # secondary offers due), and build without an IndexNow key unless a test sets one.
        clock = patch.object(seo, "build_date", return_value=date(2026, 12, 10))
        clock.start()
        self.addCleanup(clock.stop)
        no_key = patch.dict(os.environ)
        no_key.start()
        self.addCleanup(no_key.stop)
        os.environ.pop("INDEXNOW_KEY", None)
        self.write("crosslinks.json", {"termminder": {
            "base": "https://www.termminder.com",
            "schools": {"100001": "/uk/schools/test-school/", "100005": "/uk/schools/metadata-only/"},
            "councils": {"999": "/uk/term-dates/test-vale/"}}})
        (self.site / "index.html").write_text('<meta name="google-adsense-account" content="ca-pub-test"><meta property="og:image" content="/og.png">')
        self.source = {"title": "Register & census", "url": "https://example.org/data?a=1&b=2", "licence": "Open Government Licence v3.0"}
        self.base = {"generated": "2026-09-17", "sources": [self.source]}
        self.school = {"urn": 100001, "name": "St Ŵyn & Mary's <School>", "phase": "Secondary", "type": "Academy converter", "age_low": 11, "age_high": 18, "lat": 51.5, "lon": -0.1, "town": "Test Town", "postcode": "TE1 1ST"}
        schools = [self.school,
                   {"urn": 100002, "name": "Only Census Primary", "phase": "Primary", "pupils": 42},
                   {"urn": 100003, "name": "Closed School", "status": "Closed"},
                   {"urn": 100004, "name": "Admissions And Results", "phase": "Secondary"},
                   {"urn": 100005, "name": "Metadata Only", "phase": "Middle deemed secondary"}]
        self.write("data/england/las.json", {**self.base, "las": [{"la_code": "999", "name": "Test & Vale", "region": "London"}]})
        self.write("data/la/999/schools.json", {**self.base, "schools": schools})
        self.write("data/la/999/admissions.json", {**self.base, "secondary": {
            "100001": {"years": {"2026": {"max_distance": {"A": 0.84, "B": 1.26}, "groups": ["A", "B"], "pan": 100, "applications": 230, "total_offers": 100}}},
            "100004": {"years": {"2026": {"max_distance": 0.5, "pan": 120}}},
            "100005": {"years": {"2026": {"notes": ["Nothing published"]}}}}})
        self.write("data/la/999/ofsted.json", {**self.base, "schools": {"100001": {"latest": {"kind": "graded", "date": "2025-01-01", "judgements": {"overall_effectiveness": "Good"}}}, "100005": {"latest": {"kind": "graded", "overall_effectiveness": "Not judged"}}}})
        self.write("data/la/999/league_tables.json", {**self.base, "rows": [{"urn": 100004, "ks4_p8": 0.25, "ks4_p8_year": "2023/24", "ks4_year": "2024/25", "ks4_a8": 51.2}, {"urn": 100005, "ks4_year": "2024/25", "ks4_cohort": 20}]})
        self.summary = seo.build(self.site, sitemap_limit=1)

    def path(self, urn):
        return next((self.site / "school").glob(f"{urn}-*/index.html"))

    def test_contextual_school_links_and_placement(self):
        text = self.path(100001).read_text()
        page = Page(self.path(100001))
        self.assertIn("https://www.termminder.com/uk/schools/test-school/", page.links)
        self.assertLess(text.index("<h2>Ofsted"), text.index('id="term-dates"'))
        self.assertLess(text.index('id="term-dates"'), text.index("<h2>Nearby schools"))
        self.assertNotIn('id="term-dates"', self.path(100002).read_text())
        self.assertNotIn("nofollow", text)
        # An editorial link must not make metadata-only records indexable.
        self.assertIn("https://www.termminder.com/uk/schools/metadata-only/", Page(self.path(100005)).links)
        self.assertEqual(Page(self.path(100005)).meta["robots"], "noindex,follow")

    def test_contextual_council_link_after_intro(self):
        path = self.site / "council/test-and-vale/index.html"
        self.assertIn("https://www.termminder.com/uk/term-dates/test-vale/", Page(path).links)
        text = path.read_text()
        self.assertIn("School term dates in Test &amp; Vale:", text)
        self.assertLess(text.index('class="lead"'), text.index("School term dates in"))
        self.assertLess(text.index("School term dates in"), text.index("Secondary applications"))

    def test_generated_footer_and_analytics(self):
        paths = [*self.site.glob("school/*/index.html"), *self.site.glob("council/*/index.html"),
                 self.site / "council/index.html"]
        for path in paths:
            with self.subTest(path=path):
                text = path.read_text()
                self.assertIn(seo.LABS_FOOTER, text)
                self.assertIn('<script type="module" src="/js/page-analytics.js"></script>', text)
                for url in ("https://www.termminder.com/", "https://www.binminder.co.uk/", "https://hammantlabs.com/"):
                    self.assertIn(url, Page(path).links)
                self.assertNotIn("nofollow", text)

    def test_school_pages_with_offer_figures_carry_two_ad_placeholders(self):
        # Arrange
        after_admissions = seo.ad_slot("schoolAfterAdmissions")
        footer = seo.ad_slot("schoolFooter")
        # Act
        text = self.path(100001).read_text()
        # Assert
        self.assertEqual(text.count('class="ad-host"'), 2)
        self.assertIn(" hidden></div>", after_admissions)
        self.assertLess(text.index("Published admissions history"), text.index(after_admissions))
        self.assertLess(text.index(after_admissions), text.index("<h2>Ofsted"))
        self.assertLess(text.index("<h2>Nearby schools"), text.index(footer))
        self.assertLess(text.index(footer), text.index("<footer>"))
        self.assertEqual(text.count('<script type="module" src="/js/ads.js"></script>'), 1)
        # The page itself never loads Google: ads.js decides, and only once a publisher ID is set.
        self.assertNotIn("googlesyndication", text)
        self.assertNotIn("adsbygoogle", text)

    def test_pages_without_offer_figures_and_council_pages_have_no_ad_placeholders(self):
        # Arrange
        paths = [self.path(100002), self.path(100005), self.site / "council/test-and-vale/index.html",
                 self.site / "council/index.html"]
        for path in paths:
            with self.subTest(path=path):
                # Act
                text = path.read_text()
                # Assert
                self.assertNotIn("data-ad-slot", text)
                self.assertNotIn("/js/ads.js", text)

    def add_council(self, schools, admissions=None, nation="England", name="Oakshire", code="888", ofsted=None):
        """One more council with invented schools; returns its page after a build."""
        entry = {"la_code": code, "name": name, "nation": nation}
        if nation == "England":
            self.write("data/england/las.json", {**self.base, "las": [{"la_code": "999", "name": "Test & Vale", "region": "London"}, entry]})
        else:
            self.write("data/uk/other_las.json", {**self.base, "las": [entry]})
        self.write(f"data/la/{code}/schools.json", {**self.base, "schools": schools})
        if admissions:
            self.write(f"data/la/{code}/admissions.json", {**self.base, **admissions})
        if ofsted:
            self.write(f"data/la/{code}/ofsted.json", {**self.base, "schools": {str(u): {"latest": {"kind": "graded", "date": "2025-01-01", "judgements": {"overall_effectiveness": "Good"}}} for u in ofsted}})
        self.summary = seo.build(self.site)
        return (self.site / f"council/{seo.slug(name)}/index.html").read_text()

    def sitemap_urls(self):
        return "".join(p.read_text() for p in (self.site / "sitemaps").glob("*.xml"))

    def test_a_council_with_no_records_says_not_loaded_once_and_has_no_distance_column(self):
        # Arrange / Act
        text = self.add_council([{"urn": 200001, "name": "Elm Primary", "phase": "Primary", "pupils": 90},
                                 {"urn": 200002, "name": "Ash High", "phase": "Secondary"}], ofsted=[200001])
        school = self.path(200001).read_text()
        # Assert
        self.assertNotIn("Not published", text)
        self.assertNotIn("Last distance offered", text)
        self.assertEqual(text.count("We have not loaded Oakshire’s admissions figures yet. The council may publish them: ask its admissions team."), 1)
        self.assertIn("<h1>Oakshire school admissions: how to apply, Ofsted and pupil numbers</h1>", text)
        self.assertIn("We have not loaded Oakshire’s admissions figures yet.", school)
        # Indexed and in the sitemap on its Ofsted and pupils, without adverts or a chances form.
        self.assertNotIn("robots", Page(self.path(200001)).meta)
        self.assertIn("/school/200001-elm-primary/", self.sitemap_urls())
        for absent in ("data-ad-slot", "/js/ads.js", "chance-form"):
            self.assertNotIn(absent, school)

    def test_a_school_with_only_a_capacity_is_indexed_as_before_without_adverts_or_form(self):
        # Arrange
        note = "No applications, banding-test or distance-of-last-offer outcome data is centrally published for this school; only the published admission number is recorded (see module docstring)."
        # Act
        council = self.add_council([{"urn": 200002, "name": "Ash High", "phase": "Secondary", "pupils": 700}],
                                   {"secondary": {"200002": {"years": {"2026": {"pan": 120, "max_distance": None, "notes": [note]}}}}})
        text = self.path(200002).read_text()
        # Assert: a capacity and the pupils make two signals, by the same rule as before.
        self.assertNotIn("robots", Page(self.path(200002)).meta)
        self.assertIn("/school/200002-ash-high/", self.sitemap_urls())
        for absent in ("data-ad-slot", "/js/ads.js", "chance-form", "Check your chances", "docstring"):
            self.assertNotIn(absent, text)
        self.assertIn("The table shows the number of places, not who was offered them.</p>", text)
        self.assertIn('data-label="Last distance offered"><div>Not published</div>', text)
        self.assertIn("only the published admission number is recorded.", text)
        self.assertNotIn('data-label="Last distance offered"', council)
        self.assertIn("Last distances offered at these schools are not published by the council.", council)

    def test_a_page_does_not_deny_the_offers_its_own_notes_give(self):
        # Arrange: one school with a figure for each site, and a grammar school that offers by rank.
        sites = "Two sites admitted separately: North site: PAN 60, {} on-time applications, last distance offered {} miles."
        two_sites = {"years": {"2026": {"pan": 120, "notes": [sites.format(330, 0.252)]}, "2025": {"pan": 120, "notes": [sites.format(310, 0.398)]}}}
        grammar = {"years": {"2026": {"pan": 192, "notes": ["The school offered places to children ranked up to number 293 in the first round of offers."]}}}
        schools = [{"urn": u, "name": n, "phase": "Primary"} for u, n in ((200001, "Elm Primary"), (200002, "Ash Grammar"))]
        # Act
        council = self.add_council(schools, {"primary": {"200001": two_sites, "200002": grammar}})
        elm, ash = self.path(200001).read_text(), self.path(200002).read_text()
        # Assert
        for page in (elm, ash):
            self.assertNotIn("We have the number of places", page)
            self.assertIn("The table shows the number of places, not who was offered them. The notes below say more about the offers.", page)
        for figure in ("Last distance offered", "Applications"):
            self.assertEqual(elm.count(f'data-label="{figure}"><div>See the notes below</div>'), 2)
        # Every year whose cells point to the notes has its note, with its year.
        self.assertIn("2026: Two sites admitted separately: North site: PAN 60, 330 on-time applications, last distance offered 0.252 miles.", elm)
        self.assertIn("2025: Two sites admitted separately: North site: PAN 60, 310 on-time applications, last distance offered 0.398 miles.", elm)
        self.assertIn("Last distances offered at some of these schools are in the notes on their own pages.", council)

    def test_a_council_table_sends_readers_to_the_page_whose_notes_hold_the_distance(self):
        # Arrange
        schools = [{"urn": u, "name": n, "phase": "Primary"} for u, n in ((200001, "Elm Primary"), (200002, "Ash Primary"))]
        noted = {"years": {"2026": {"total_offers": 59, "notes": ["Furthest distance offered by criterion (converted from metres): In Parish: 0.31 mi; Sibling: 2.6 mi."]}}}
        # Act
        council = self.add_council(schools, {"primary": {"200001": noted, "200002": {"years": {"2026": {"max_distance": 0.4}}}}})
        # Assert
        self.assertIn('data-label="Last distance offered"><div>In the notes on its page</div>', council)
        self.assertIn('data-label="Last distance offered"><div>See the notes below</div>', self.path(200001).read_text())

    def test_belleville_wix_teaches_in_french_in_old_bundles_and_new_ones(self):
        # Arrange: the note as bundles built before 23 December 2026 have it, and the parser that writes new ones.
        old = "Belleville Wix Academy runs two parallel admission classes each year (Bilingual German-English immersion, and English)."
        parser = (Path(seo.__file__).parents[1] / "admissions_london/b3_wandsworth.py").read_text(encoding="utf-8")
        # Act / Assert
        self.assertIn("Bilingual French-English immersion", seo.reader_note(old))
        self.assertNotIn("German", parser)

    def test_a_council_table_keeps_the_three_answers_apart(self):
        # Arrange: a distance, a record without one, a record that says why, no record, an independent school.
        names = {200001: "Elm Primary", 200002: "Ash Primary", 200003: "Fir Primary", 200004: "Bay Primary"}
        schools = [{"urn": u, "name": n, "phase": "Primary"} for u, n in names.items()]
        schools.append({"urn": 200005, "name": "Yew Prep", "phase": "Primary", "type": "Other independent school", "type_group": "Independent schools"})
        # Act
        text = self.add_council(schools, {"primary": {"200001": {"years": {"2026": {"max_distance": 0.4}}},
                                                      "200002": {"years": {"2026": {"applications": 80}}},
                                                      "200003": {"years": {"2026": {"pan": 30, "notes": ["No distance is published for this school."]}}}}})
        cells = dict(seo.re.findall(r'>([A-Z][a-z]+ (?:Primary|Prep))</a></div></td><td data-label="Ofsted"><div>[^<]*</div></td><td data-label="Last distance offered"><div>([^<]*)</div>', text))
        # Assert
        self.assertEqual(cells, {"Elm Primary": "2026: 0.40 mi", "Ash Primary": "Not in the figures we have", "Fir Primary": "Not published",
                                 "Bay Primary": "Not loaded yet", "Yew Prep": "Sets its own admissions"})

    def test_an_all_through_school_missing_both_distances_says_why_for_each_intake(self):
        # Arrange: no Reception record, and a Year 7 one that says why it has no distance.
        through = {"urn": 200008, "name": "Both Ages", "phase": "All-through"}
        year_seven = {"200008": {"years": {"2026": {"pan": 180, "notes": ["No distance is published for this school."]}}}}
        other = {"urn": 200009, "name": "Elm Through", "phase": "All-through"}
        # Act: alone, the table has no distance column; beside a school with a distance, it has a cell.
        alone = self.add_council([through], {"secondary": year_seven})
        beside = self.add_council([through, other], {"secondary": {**year_seven, "200009": {"years": {"2026": {"max_distance": 0.4}}}}})
        # Assert
        self.assertNotIn("not published by the council", alone)
        self.assertIn("We have no last distances offered to show for these schools. Each school’s page says why.", alone)
        self.assertIn('<span class="distance">Reception: not loaded yet</span><span class="distance">Year 7: not published</span>', beside)

    def test_a_table_is_not_called_unpublished_when_one_of_its_schools_is_not_loaded(self):
        # Arrange
        schools = [{"urn": 200002, "name": "Ash High", "phase": "Secondary"}, {"urn": 200003, "name": "Fir High", "phase": "Secondary"}]
        note = {"years": {"2026": {"pan": 120, "notes": ["No distance is published for this school."]}}}
        # Act
        text = self.add_council(schools, {"secondary": {"200002": note}})
        # Assert
        self.assertNotIn("not published by the council", text)
        self.assertIn("Each school’s page says why.", text)

    def test_a_council_we_searched_without_success_is_only_said_to_lack_offers_and_distances(self):
        # Arrange / Act: the search was for who got in. Places are in the admissions policy, which councils do publish.
        text = self.add_council([{"urn": 200001, "name": "Elm Primary", "phase": "Primary"}],
                                {"primary": {}, "secondary": {}, "coverage": {"primary_years": [], "missing": "Searched; none published."}})
        # Assert
        for page in (text, self.path(200001).read_text()):
            self.assertIn("We looked for past offers and last distances offered in Oakshire and found none published.", page)
            self.assertIn("We have not loaded the number of places. The school or the council may publish it", page)
            self.assertNotIn("admissions figures and found none", page)

    def test_an_old_policy_from_a_search_without_figures_is_a_source_and_not_the_admissions_link(self):
        # Arrange: what the search read was one school's policy, two years old.
        old = "https://council.example/admissions-policy-2023-24.pdf"
        searched = {"primary": {}, "secondary": {}, "coverage": {"missing": "Searched; none published."},
                    "sources": [{"title": "Oakshire Council: Elm Primary admissions policy", "url": old}]}
        schools = [{"urn": 200001, "name": "Elm Primary", "phase": "Primary"}]
        # Act
        council = self.add_council(schools, searched)
        school = self.path(200001).read_text()
        own_page = self.add_council(schools, {**searched, "admissions_url": "https://council.example/admissions"})
        with_figures = self.add_council(schools, {**searched, "primary": {"200001": {"years": {"2026": {"max_distance": 0.4}}}}})
        # Assert
        self.assertNotIn(old, council.split("<footer>")[0])
        self.assertIn(old, council.split("<footer>")[1])
        self.assertNotIn(old, school)
        for page in (council, school):
            self.assertNotIn("Oakshire admissions information", page)
        self.assertIn('<a href="https://council.example/admissions">Oakshire admissions information</a>', own_page)
        self.assertNotIn("Oakshire admissions information", with_figures)
        self.assertIn(f'<a href="{old}">Oakshire admissions information and published allocations</a>', self.path(200001).read_text())

    def test_adverts_stand_beside_each_kind_of_figure_the_privacy_page_names(self):
        # Arrange: one kind of figure each; a number of places alone brings no advert.
        years = {200001: {"applications": 60}, 200002: {"total_offers": 30}, 200003: {"max_distance": 0.4}, 200004: {"pan": 30}}
        schools = [{"urn": urn, "name": f"School {urn}", "phase": "Primary"} for urn in years]
        privacy = (Path(seo.__file__).parents[2] / "site/privacy.html").read_text(encoding="utf-8")
        # Act
        self.add_council(schools, {"primary": {str(urn): {"years": {"2026": y}} for urn, y in years.items()}})
        # Assert
        self.assertEqual([urn for urn in years if "/js/ads.js" in self.path(urn).read_text()], [200001, 200002, 200003])
        self.assertEqual(privacy.count("that shows applications, offers or last distances") + privacy.count("that show applications, offers or last distances"), 2)

    def test_a_welsh_council_heading_has_neither_ofsted_nor_distances(self):
        # Act
        text = self.add_council([{"urn": 6600001, "name": "Ysgol Derw", "phase": "Primary", "pupils": 60}], nation="Wales", name="Dyffryn", code="W1")
        # Assert
        self.assertIn("<h1>Dyffryn schools: pupil numbers and how admissions work</h1>", text)
        self.assertNotRegex(Page(self.site / "council/dyffryn/index.html").meta["description"], "Ofsted|inspection|results")
        self.assertEqual(text.count("We have not loaded Dyffryn’s admissions figures yet."), 1)

    def test_special_schools_in_england_explain_ehc_plans_instead_of_council_figures(self):
        # Act
        self.add_council([{"urn": 200006, "name": "Oak Lodge", "phase": "Not applicable", "type": "Community special school", "type_group": "Special schools"},
                          {"urn": 200007, "name": "The Bridge", "phase": "Not applicable", "type": "Pupil referral unit", "type_group": "Local authority maintained schools"}])
        # Assert
        special, unit = self.path(200006).read_text(), self.path(200007).read_text()
        self.assertIn("education, health and care (EHC) plan, not through how near you live", special)
        self.assertIn("https://www.gov.uk/children-with-special-educational-needs/extra-SEN-help", special)
        self.assertNotIn("We have not loaded", special)
        self.assertNotIn("(EHC) plan, not", unit)

    def test_11_plus_and_house_offers_go_only_where_they_fit(self):
        # Arrange: indexable schools of each kind, several of each so that every tied offer would turn up.
        kinds = {"nursery": {"phase": "Nursery"}, "special": {"phase": "Not applicable", "type": "Community special school", "selective": True},
                 "unit": {"phase": "Not applicable", "type": "Pupil referral unit"}, "primary": {"phase": "Primary"},
                 "comprehensive": {"phase": "Secondary"}, "grammar": {"phase": "Secondary", "selective": True}, "through": {"phase": "All-through", "selective": True}}
        schools = [{"urn": 300000 + 100 * k + n, "name": f"{kind} {n}", "pupils": 90, **facts} for k, (kind, facts) in enumerate(kinds.items()) for n in range(12)]
        # Act
        with patch.object(seo, "PROMO_MIN_COUNCIL_SCHOOLS", 1):
            council = self.add_council(schools, ofsted=[s["urn"] for s in schools])
        offers = {kind: "".join(p.read_text().replace(seo.LABS_FOOTER, "") for p in (self.site / "school").glob(f"*-{kind}-*/index.html")) for kind in kinds}
        # Assert
        for kind in ("nursery", "special", "unit"):
            self.assertNotIn("house-promo", offers[kind], kind)
        for kind in ("comprehensive", "through"):
            self.assertIn("house-promo", offers[kind], kind)
        for kind, text in offers.items():
            self.assertEqual("my11plustutor" in text, kind in ("primary", "grammar"), kind)
        self.assertIn(seo.ELEVEN_PLUS_PRACTICE, offers["grammar"])
        self.assertNotIn("my11plustutor", council.replace(seo.LABS_FOOTER, ""))

    def test_table_captions_take_the_full_width_on_phones(self):
        # Narrow screens turn tables into blocks; a caption left as a table caption shrinks to one letter a line.
        phone = seo.CSS[seo.CSS.index("@media(max-width:600px)"):]
        self.assertRegex(phone, r"table\.responsive caption[^{]*\{display:block;width:100%\}")
        self.assertEqual((Path(seo.__file__).resolve().parents[2] / "site/css/seo.css").read_text(encoding="utf-8"), seo.CSS)

    def test_the_build_counts_pages_with_adverts(self):
        # Assert: 100001 and 100004 have distances; the other two have none.
        self.assertEqual((self.summary["schools"], self.summary["with_adverts"]), (4, 2))

    def test_ad_placeholder_names_match_the_configured_slots(self):
        # Arrange
        config = (Path(seo.__file__).resolve().parents[2] / "site/js/config.js").read_text(encoding="utf-8")
        text = self.path(100001).read_text()
        # Act
        names = set(seo.re.findall(r'data-ad-slot="([^"]+)"', text))
        # Assert
        self.assertEqual(names, {"schoolAfterAdmissions", "schoolFooter"})
        for name in names:
            with self.subTest(slot=name):
                self.assertRegex(config, rf'\b{name}: "')

    def build_all_through(self, reception, year_seven, phase="All-through"):
        """Rebuild with school 100002 taking Reception and Year 7; either record can be None."""
        schools = json.loads((self.site / "data/la/999/schools.json").read_text())
        for school in schools["schools"]:
            if school["urn"] == 100002:
                school.update(name="Both Intakes Academy", phase=phase)
        self.write("data/la/999/schools.json", schools)
        admissions = json.loads((self.site / "data/la/999/admissions.json").read_text())
        for key, year in (("primary", reception), ("secondary", year_seven)):
            if year:
                admissions.setdefault(key, {})["100002"] = {"years": {"2026": year}}
        self.write("data/la/999/admissions.json", admissions)
        seo.build(self.site, sitemap_limit=1)
        return self.path(100002).read_text(), (self.site / "council/test-and-vale/index.html").read_text()

    def test_all_through_school_page_shows_both_intakes_labelled(self):
        # Act
        page, council = self.build_all_through({"max_distance": 0.304, "pan": 60, "notes": ["Nursery children apply too."]}, {"max_distance": {"All": 0.887}, "pan": 180})

        # Assert: two labelled tables, each with its own figures, Reception first.
        self.assertEqual(page.count('<table class="responsive admissions">'), 2)
        reception, year_seven = page.index("<h3>Reception places</h3>"), page.index("<h3>Year 7 places</h3>")
        self.assertLess(reception, year_seven)
        first, second = page[reception:year_seven], page[year_seven:page.index("Distances are in miles")]
        for part, label, shown, hidden in ((first, "Reception places", ("0.30 mi", "60"), "0.89"),
                                           (second, "Year 7 places", ("0.89 mi", "180"), "0.30")):
            with self.subTest(label=label):
                self.assertTrue(part.startswith(f'<h3>{label}</h3><table class="responsive admissions">'))
                self.assertNotIn(hidden, part)
                for text in shown:
                    self.assertIn(text, part)
        self.assertIn("Reception: Nursery children apply too.", page)
        self.assertIn("Last offers: Reception 2026: 0.30 mi; Year 7 2026: 0.89 mi.", Page(self.path(100002)).meta["description"])
        # The council page's one cell names each intake.
        self.assertIn('<span class="distance">Reception 2026: 0.30 mi</span><span class="distance">Year 7 2026: 0.89 mi</span>', council)

    def test_all_through_school_page_asks_which_chances_to_check(self):
        # The register lists one such school as Secondary. The map reads the first phase it is sent, so a hidden
        # "secondary" ahead of the buttons would open the Year 7 list for a Reception family.
        for phase in ("All-through", "Secondary"):
            with self.subTest(phase=phase):
                # Act
                page, _ = self.build_all_through({"max_distance": 0.304}, {"max_distance": 0.887}, phase)
                form = page[page.index('<form class="chance-form"'):page.index("</form>")]

                # Assert
                self.assertIn('name="phase" value="primary">Reception chances</button>', form)
                self.assertIn('name="phase" value="secondary">Year 7 chances</button>', form)
                self.assertEqual(form.count('name="phase"'), 2)
                self.assertNotIn("Check my chances", form)

    def test_an_intake_with_no_cut_off_says_so_rather_than_showing_the_other(self):
        # Act
        page, council = self.build_all_through({"max_distance": 0.295, "pan": 60}, {"max_distance": {"All": None}})

        # Assert
        self.assertIn("<h3>Year 7 places</h3><p>There are no places, offers or distances for this intake in the figures we have.", page)
        self.assertIn('<span class="distance">Reception 2026: 0.29 mi</span><span class="distance">Year 7: not in the figures we have</span>', council)

    def test_an_all_through_school_with_one_record_says_which_intake_it_is(self):
        # Act
        page, council = self.build_all_through(None, {"max_distance": {"All": 0.501}})

        # Assert: a Reception family can't take the Year 7 figures for theirs.
        self.assertIn("<h3>Reception places</h3><p>We have not loaded the figures for this intake yet.", page)
        self.assertIn('<h3>Year 7 places</h3><table class="responsive admissions">', page)
        self.assertEqual(page.count('<table class="responsive admissions">'), 1)
        self.assertIn('<span class="distance">Reception: not loaded yet</span><span class="distance">Year 7 2026: 0.50 mi</span>', council)

    def test_an_all_through_school_with_no_records_is_unchanged(self):
        # Act
        page, council = self.build_all_through(None, None)

        # Assert
        self.assertNotIn("Reception places", page)
        self.assertNotIn("chance-form", page)
        self.assertNotIn("Reception:", council)

    def test_a_school_with_one_record_is_not_labelled_by_intake(self):
        # Act
        page = self.path(100004).read_text()
        council = (self.site / "council/test-and-vale/index.html").read_text()

        # Assert
        self.assertIn("<h2>Admissions</h2><table class=\"responsive admissions\"><caption>Published admissions history</caption>", page)
        self.assertNotIn("Year 7 places", page)
        self.assertIn("<div>2026: 0.50 mi</div>", council)

    def promo(self, text):
        start = text.index('<aside class="house-promo"')
        return text[start:text.index("</aside>", start) + len("</aside>")]

    def test_indexable_school_pages_carry_one_house_offer_after_the_school_facts(self):
        # Arrange: 100001 links its TermMinder page already, so it is offered BinMinder.
        text = self.path(100001).read_text()
        page_path = "/" + self.path(100001).parent.relative_to(self.site).as_posix() + "/"
        expected = seo.house_promo.pick(seo.load_house_offers(), "schoolsinreach", seo.PROMO_TAGS, page_path, ["termminder", seo.ELEVEN_PLUS_PRODUCT])["id"]

        # Act
        block = self.promo(text)

        # Assert
        self.assertEqual(text.count('class="house-promo"'), 1)
        self.assertEqual(expected, "binminder-reminders")
        self.assertIn(f'data-offer="{expected}"', block)
        self.assertIn("Also from the maker of Schools in Reach", block)
        self.assertIn(f"?utm_source=schoolsinreach&amp;utm_medium=house-promo&amp;utm_campaign={expected}&amp;utm_content=school-page", block)
        self.assertLess(text.index('id="term-dates"'), text.index(block))
        self.assertLess(text.index(block), text.index("<h2>Nearby schools"))
        self.assertLess(text.index(seo.ad_slot("schoolAfterAdmissions")), text.index(block))
        self.assertLess(text.index(block), text.index(seo.ad_slot("schoolFooter")))

    def test_selective_school_pages_in_england_point_to_free_11_plus_practice(self):
        # Arrange: 100004 becomes a grammar school; 100001 stays non-selective.
        data = json.loads((self.site / "data/la/999/schools.json").read_text())
        for school in data["schools"]:
            if school["urn"] == 100004:
                school["selective"] = True
        self.write("data/la/999/schools.json", data)

        # Act
        seo.build(self.site, sitemap_limit=1)

        # Assert
        self.assertIn(seo.ELEVEN_PLUS_PRACTICE, self.path(100004).read_text())
        self.assertNotIn("my11plustutor.co.uk/practice/", self.path(100001).read_text())

    def test_a_school_page_without_a_termminder_link_can_be_offered_termminder(self):
        # Arrange
        page_path = "/" + self.path(100004).parent.relative_to(self.site).as_posix() + "/"
        feed = seo.load_house_offers()

        # Act
        block = self.promo(self.path(100004).read_text())

        # Assert: TermMinder and BinMinder tie on a school that is not selective, and the page path settles it the same way every build.
        expected = seo.house_promo.pick(feed, "schoolsinreach", seo.PROMO_TAGS, page_path, [seo.ELEVEN_PLUS_PRODUCT])["id"]
        self.assertIn(expected, ("termminder-term-dates", "binminder-reminders"))
        self.assertIn(f'data-offer="{expected}"', block)
        self.assertIn("utm_source=schoolsinreach", block)

    def test_the_house_offer_is_not_an_advert_and_runs_nothing(self):
        # Act
        block = self.promo(self.path(100001).read_text()).lower()

        # Assert
        for word in ("advert", "sponsored", "data-ad-slot", "ad-host", "<script", "<img", "<iframe", "hammantlabs.com"):
            self.assertNotIn(word, block)
        self.assertEqual(block.count("<a "), 1)

    def test_thin_pages_get_no_house_offer(self):
        # Arrange: two noindex school pages, a four-school council page and the council index.
        paths = [self.path(100002), self.path(100005), self.site / "council/test-and-vale/index.html",
                 self.site / "council/index.html"]
        for path in paths:
            with self.subTest(path=path):
                # Act / Assert
                self.assertNotIn("house-promo", path.read_text())

    def test_a_council_page_with_enough_schools_carries_one_after_its_tables(self):
        # Arrange
        with patch.object(seo, "PROMO_MIN_COUNCIL_SCHOOLS", 4):
            seo.build(self.site, sitemap_limit=1)

        # Act
        text = (self.site / "council/test-and-vale/index.html").read_text()
        block = self.promo(text)

        # Assert: the council page links its TermMinder page already, so BinMinder.
        self.assertIn('data-offer="binminder-reminders"', block)
        self.assertIn("utm_content=council-page", block)
        self.assertLess(text.rindex("</table>"), text.index(block))
        self.assertLess(text.index(block), text.index('<a href="/council/">Browse all councils</a>'))

    def test_missing_or_bad_house_offers_never_block_the_build(self):
        for content in (None, "invalid json", "[]", '{"version": 1}', self.offers_snapshot.read_text().replace("https://www.binminder.co.uk/?", "javascript:alert(1)?")):
            with self.subTest(content=content and content[:20]):
                # Arrange
                bad = self.site / "bad_offers.json"
                if content is None:
                    bad.unlink(missing_ok=True)
                else:
                    bad.write_text(content)

                # Act
                summary = seo.build(self.site, house_offers_paths=(bad,))

                # Assert
                self.assertEqual(summary["pages"], self.summary["pages"])
                self.assertNotIn("house-promo", self.path(100001).read_text())

    def test_missing_crosslinks_degrades_gracefully(self):
        self.crosslinks_path.unlink()
        summary = seo.build(self.site)
        self.assertEqual(summary["pages"], self.summary["pages"])
        self.assertNotIn('id="term-dates"', self.path(100001).read_text())
        self.assertNotIn("School term dates in", (self.site / "council/test-and-vale/index.html").read_text())
        self.assertIn(seo.LABS_FOOTER, self.path(100001).read_text())

    def test_invalid_crosslinks_degrades_gracefully(self):
        for content in ("invalid json", "null", "[]", '{"termminder":[]}',
                        '{"termminder":{"base":"javascript:alert(1)","schools":{},"councils":{}}}',
                        '{"termminder":{"base":"https://www.termminder.com","schools":{"100001":"//evil.example/"},"councils":{}}}'):
            with self.subTest(content=content):
                self.crosslinks_path.write_text(content)
                summary = seo.build(self.site)
                self.assertEqual(summary["pages"], self.summary["pages"])
                self.assertNotIn('id="term-dates"', self.path(100001).read_text())

    def test_crosslinks_loaded_once_per_build(self):
        with patch.object(seo, "load_crosslinks", wraps=seo.load_crosslinks) as load:
            seo.build(self.site)
        load.assert_called_once_with(self.crosslinks_path)

    def test_quality_gate_and_closed_exclusion(self):
        self.assertEqual((self.summary["schools"], self.summary["indexable"], self.summary["noindexed"], self.summary["closed_skipped"]), (4, 2, 2, 1))
        self.assertNotIn("robots", Page(self.path(100001)).meta)
        self.assertEqual(Page(self.path(100002)).meta["robots"], "noindex,follow")
        self.assertEqual(Page(self.path(100005)).meta["robots"], "noindex,follow")
        self.assertFalse(list((self.site / "school").glob("100003-*")))

    def test_html_escaping_and_canonical(self):
        text = self.path(100001).read_text()
        self.assertIn("St Ŵyn &amp; Mary&#x27;s &lt;School&gt;", text)
        self.assertNotIn("<School>", text)
        page = Page(self.path(100001))
        self.assertEqual(page.canonical, seo.BASE + "/school/100001-st-wyn-and-mary-s-school/")
        self.assertIn("/#school=100001&la=999&tab=admissions", page.links)
        self.assertEqual(page.meta["google-adsense-account"], "ca-pub-test")
        self.assertNotIn("run by Test", text)

    def test_share_image_and_favicon_on_every_generated_page(self):
        # Arrange
        paths = [self.path(100001), self.path(100002), self.site / "council/test-and-vale/index.html", self.site / "council/index.html"]
        for path in paths:
            with self.subTest(path=path):
                # Act
                page = Page(path)
                # Assert
                self.assertEqual(page.meta["og:image"], seo.BASE + "/og.png")
                self.assertEqual(page.meta["twitter:image"], seo.BASE + "/og.png")
                self.assertEqual(page.meta["twitter:card"], "summary_large_image")
                self.assertEqual(page.meta["og:url"], page.canonical)
                self.assertIn('<link rel="icon" href="/favicon.svg" type="image/svg+xml">', path.read_text())

    def test_no_share_image_keeps_the_small_card(self):
        # Arrange
        (self.site / "index.html").write_text('<meta name="google-adsense-account" content="ca-pub-test">')
        # Act
        seo.build(self.site)
        page = Page(self.path(100001))
        # Assert
        self.assertNotIn("og:image", page.meta)
        self.assertNotIn("twitter:image", page.meta)
        self.assertEqual(page.meta["twitter:card"], "summary")

    def test_json_ld_parses_and_types_match(self):
        page = Page(self.path(100001))
        self.assertEqual([s["@type"] for s in page.schemas], ["BreadcrumbList", "HighSchool"])
        self.assertEqual(page.schemas[1]["name"], self.school["name"])
        self.assertEqual(page.schemas[1]["address"]["@type"], "PostalAddress")
        self.assertEqual(page.schemas[1]["geo"]["latitude"], 51.5)
        self.assertEqual(Page(self.path(100002)).schemas[1]["@type"], "ElementarySchool")
        self.assertEqual(Page(self.path(100005)).schemas[1]["@type"], "MiddleSchool")

    def test_descriptions_140_to_160_and_unique(self):
        descriptions = [Page(p).meta["description"] for p in (self.site / "school").glob("*/index.html")]
        self.assertEqual(len(descriptions), len(set(descriptions)))
        self.assertTrue(all(140 <= len(d) <= 160 for d in descriptions), descriptions)

    def test_sitemap_index_splitting_dates_and_quality(self):
        index = ET.parse(self.site / "sitemap.xml").getroot()
        self.assertEqual(index.tag, f"{{{seo.NS}}}sitemapindex")
        self.assertEqual(len(index), 3)
        urls = []
        for entry in index:
            url = entry.find("{*}loc").text
            root = ET.parse(self.site / url.removeprefix(seo.BASE + "/")).getroot()
            self.assertEqual(root.tag, f"{{{seo.NS}}}urlset")
            urls += [n.text for n in root.findall("{*}url/{*}loc")]
            if "schools-" in url:
                self.assertEqual(len(root), 1)
        self.assertEqual(len(urls), 12)
        for page in ("/", "/about.html", "/apply.html", "/primary.html", "/faq.html", "/compare-catchment-checkers.html", "/privacy.html", "/council/", "/agents/"):
            self.assertIn(seo.BASE + page, urls)
        self.assertTrue(any("100001-" in u for u in urls))
        self.assertFalse(any("100002-" in u or "100005-" in u for u in urls))

    def lastmods(self):
        """{path: lastmod} for every page in the child sitemaps, and for every child in the index."""
        def entries(name):
            return {n.findtext("{*}loc").removeprefix(seo.BASE): n.findtext("{*}lastmod") for n in ET.parse(self.site / name).getroot()}
        index = entries("sitemap.xml")
        return {path: day for child in index for path, day in entries(child.lstrip("/")).items()}, index

    def lastmod(self, urn):
        return self.lastmods()[0][f"/school/{self.path(urn).parent.name}/"]

    def test_pages_with_season_wording_are_dated_when_it_changed_and_others_keep_the_data_date(self):
        # Arrange / Act: built on 10 December 2026, the day the season wording first went on pages.
        pages, index = self.lastmods()
        # Assert: the wording is on the secondary, the English council and the three deadline pages...
        for path in (f"/school/{self.path(100001).parent.name}/", "/council/test-and-vale/", "/", "/apply.html", "/primary.html"):
            self.assertEqual(pages.pop(path), "2026-12-10", path)
        # ...and on nothing else, including a school the national dates do not apply to.
        self.assertIn(f"/school/{self.path(100004).parent.name}/", pages)
        self.assertEqual(set(pages.values()), {"2026-09-17"})
        # A child sitemap is as new as its newest page.
        self.assertEqual(index, {"/sitemaps/pages.xml": "2026-12-10", "/sitemaps/schools-1.xml": "2026-12-10", "/sitemaps/schools-2.xml": "2026-09-17"})

    def test_season_lastmod_follows_the_wording_not_the_build_day(self):
        # Arrange
        self.add_primary_council()
        secondary, primary, council = 100001, 130932, "/council/test-and-vale/"
        # Built on: secondary school, primary school, council page (both phases).
        cases = {date(2027, 1, 15): ("2026-12-10", "2026-12-10", "2026-12-10"),
                 date(2027, 1, 20): ("2026-12-10", "2027-01-16", "2027-01-16"),   # offer day replaced the deadline
                 date(2027, 3, 5): ("2026-09-17", "2027-01-16", "2027-03-02"),    # secondary offers went
                 date(2027, 4, 17): ("2026-09-17", "2026-09-17", "2026-09-17")}   # no wording left
        for today, expected in cases.items():
            with self.subTest(today=today), patch.object(seo, "build_date", return_value=today):
                # Act
                seo.build(self.site)
                # Assert
                self.assertEqual((self.lastmod(secondary), self.lastmod(primary), self.lastmods()[0][council]), expected)

    def test_newer_data_wins_over_the_season_date(self):
        # Arrange
        register = json.loads((self.site / "data/la/999/schools.json").read_text())
        self.write("data/la/999/schools.json", {**register, "generated": "2026-12-20"})
        with patch.object(seo, "build_date", return_value=date(2026, 12, 21)):
            # Act
            seo.build(self.site)
        # Assert
        self.assertEqual(self.lastmod(100001), "2026-12-20")

    def test_the_season_date_is_not_passed_off_as_a_data_date(self):
        # Arrange / Act
        pages = [self.path(100001), self.site / "council/test-and-vale/index.html", self.site / "council/index.html"]
        # Assert: the footers still say how old the data is.
        for path in pages:
            text = path.read_text()
            self.assertIn("Data updated: 2026-09-17.", text)
            self.assertNotIn("2026-12-10", text)

    def test_two_builds_on_one_day_give_identical_sitemaps(self):
        # Arrange
        def sitemaps():
            return {p.name: p.read_bytes() for p in [self.site / "sitemap.xml", *(self.site / "sitemaps").iterdir()]}
        first = sitemaps()
        # Act
        seo.build(self.site, sitemap_limit=1)
        # Assert
        self.assertEqual(sitemaps(), first)

    def test_council_links_all_open_schools(self):
        page = Page(self.site / "council/test-and-vale/index.html")
        for urn in (100001, 100002, 100004, 100005):
            self.assertIn("/" + str(self.path(urn).relative_to(self.site).parent) + "/", page.links)
        self.assertIn("/council/", page.links)
        text = (self.site / "council/test-and-vale/index.html").read_text()
        self.assertIn("31 October", text)
        self.assertIn("15 January", text)

    def test_admissions_bands_units_and_results_vintage(self):
        text = self.path(100001).read_text()
        self.assertIn("A: 0.84 mi", text)
        self.assertIn("B: 1.26 mi", text)
        self.assertIn("0.84 to 1.26 miles", text)
        # Schools with cut-offs take the visitor's postcode straight to the map's results.
        self.assertIn('<form class="chance-form" action="/" method="get"', text)
        self.assertIn('name="postcode"', text)
        self.assertIn("A guide, not a promise.", text)
        # It also says which list to open (this fixture school is a secondary).
        self.assertIn('<input type="hidden" name="phase" value="secondary">', text)
        results = self.path(100004).read_text()
        self.assertIn("2023/24", results)
        self.assertIn("2024/25", results)
        self.assertNotIn(">null<", results)

    def test_scotland_wording_and_no_english_deadlines(self):
        self.write("data/uk/scotland_las.json", {**self.base, "las": [{"la_code": "S12000041", "name": "Angus", "nation": "Scotland"}]})
        self.write("data/la/S12000041/schools.json", {**self.base, "schools": [{"urn": 25300126, "name": "Angus Primary", "phase": "Primary", "pupils": 10}]})
        seo.build(self.site)
        school = self.path(25300126).read_text()
        council = (self.site / "council/angus/index.html").read_text()
        self.assertIn("catchment areas", school)
        self.assertIn("Education Scotland", school)
        self.assertNotIn("31 October", council)
        self.assertNotIn('class="season"', council + school)
        self.assertNotIn("2027", council + school)
        self.assertIn("See this school on the map", school)

    def add_primary_council(self):
        """A second English council with one state primary admitting at Reception (William Patten's record)."""
        self.write("data/england/las.json", {**self.base, "las": [{"la_code": "999", "name": "Test & Vale", "region": "London"},
                                                                 {"la_code": "204", "name": "Hackney", "region": "London"}]})
        self.write("data/la/204/schools.json", {**self.base, "schools": [{"urn": 130932, "name": "William Patten Primary School", "phase": "Primary",
                                                                          "type": "Community school", "type_group": "Local authority maintained schools",
                                                                          "age_low": 3, "age_high": 11, "town": "London", "postcode": "N16 6UN", "pupils": 400}]})
        self.write("data/la/204/admissions.json", {**self.base, "primary": {"130932": {"years": {"2025": {"max_distance": 0.52, "pan": 60}}}}})

    def test_in_season_a_state_secondary_names_offer_day_in_title_description_and_page(self):
        # Arrange: 10 December 2026, the fixture's academy secondary admits at 11.
        page, text = Page(self.path(100001)), self.path(100001).read_text()
        # Act
        title = text[text.index("<title>") + 7:text.index("</title>")]
        # Assert
        self.assertIn("admissions 2027, catchment &amp; Ofsted", title)
        self.assertIn("September 2027 entry: secondary offers on 1 March 2027.", page.meta["description"])
        self.assertIn("Councils send secondary school offers on 1 March 2027.", text)
        self.assertNotIn("15 January 2027", text)

    def test_in_season_a_reception_primary_names_the_closing_date(self):
        # Arrange
        self.add_primary_council()
        # Act
        seo.build(self.site)
        text = self.path(130932).read_text()
        page = Page(self.path(130932))
        # Assert
        self.assertIn("<title>William Patten Primary School admissions 2027, catchment &amp; Ofsted</title>", text)
        self.assertTrue(page.meta["description"].startswith("William Patten Primary School in Hackney (N16 6UN). September 2027 entry: Reception applications close 15 January 2027."), page.meta["description"])
        self.assertLessEqual(len(page.meta["description"]), 160)
        self.assertIn("Reception applications close on 15 January 2027.", text)
        self.assertNotIn("1 March 2027", text)
        # The chance form still opens the primary list, where the report offer shows.
        self.assertIn('<input type="hidden" name="phase" value="primary">', text)

    def test_schools_outside_the_national_round_get_no_dates(self):
        # Arrange / Act: no register type (cannot be shown to be state-funded), and a middle school.
        for urn in (100002, 100005):
            text = self.path(urn).read_text()
            # Assert
            with self.subTest(urn=urn):
                self.assertNotIn("2027", text)
                self.assertNotIn('class="season"', text)

    def test_english_council_pages_carry_both_phases_dates(self):
        # Arrange
        path = self.site / "council/test-and-vale/index.html"
        # Act
        page, text = Page(path), path.read_text()
        # Assert
        self.assertIn("<title>Test &amp; Vale school admissions 2027 &amp; catchments | Schools in Reach</title>", text)
        self.assertTrue(page.meta["description"].startswith("September 2027 entry: Reception applications close 15 January 2027; secondary offers on 1 March 2027."))
        self.assertIn('<p class="season"><strong>September 2027 entry:</strong> Reception applications close on 15 January 2027. Councils send secondary school offers on 1 March 2027.</p>', text)
        self.assertEqual(text.count('href="/apply.html"'), 2)  # the existing paragraph's link and the top bar's

    def test_after_primary_offer_day_the_season_wording_is_gone(self):
        # Arrange
        self.add_primary_council()
        with patch.object(seo, "build_date", return_value=date(2027, 4, 17)):
            # Act
            seo.build(self.site)
        # Assert
        for path in [self.path(100001), self.path(130932), self.site / "council/test-and-vale/index.html"]:
            with self.subTest(path=path.parent.name):
                text = path.read_text()
                self.assertNotIn("2027", text)
                self.assertNotIn('class="season"', text)

    def test_between_deadline_and_offer_days_the_primary_shows_its_offer_day(self):
        # Arrange
        self.add_primary_council()
        with patch.object(seo, "build_date", return_value=date(2027, 3, 2)):
            # Act
            seo.build(self.site)
        # Assert
        self.assertIn("September 2027 entry: primary offers on 16 April 2027.", Page(self.path(130932)).meta["description"])
        self.assertNotIn("2027", self.path(100001).read_text())
        self.assertTrue(Page(self.site / "council/test-and-vale/index.html").meta["description"].startswith("September 2027 entry: primary offers on 16 April 2027."))

    def test_without_a_season_file_pages_are_as_before(self):
        # Act
        seo.build(self.site, season_path=self.site / "no-season.json")
        # Assert
        self.assertNotIn("2027", self.path(100001).read_text())
        self.assertIn("<title>Test &amp; Vale school admissions &amp; catchments | Schools in Reach</title>", (self.site / "council/test-and-vale/index.html").read_text())

    def test_indexnow_key_file_follows_the_environment(self):
        # Arrange
        key = "0123456789abcdef0123456789abcdef"
        with patch.dict(os.environ, {"INDEXNOW_KEY": key}):
            # Act
            summary = seo.build(self.site)
        # Assert
        self.assertEqual(summary["indexnow_key_file"], f"{key}.txt")
        self.assertEqual((self.site / f"{key}.txt").read_text(), key)
        # Act: built again without the key, the old key file goes.
        self.assertIsNone(seo.build(self.site)["indexnow_key_file"])
        self.assertFalse((self.site / f"{key}.txt").exists())

    def test_a_malformed_indexnow_key_fails_before_pages_are_replaced(self):
        # Arrange
        before = self.path(100001).read_bytes()
        # Act / Assert
        with patch.dict(os.environ, {"INDEXNOW_KEY": "bad key!"}), self.assertRaises(ValueError):
            seo.build(self.site)
        self.assertEqual(self.path(100001).read_bytes(), before)

    def test_rerun_removes_stale_pages_and_keeps_data_unchanged(self):
        files = {p: p.read_bytes() for p in (self.site / "data").rglob("*.json")}
        stale = self.site / "school/stale/index.html"
        stale.parent.mkdir()
        stale.write_text("old")
        seo.build(self.site)
        self.assertFalse(stale.exists())
        self.assertTrue(all(p.read_bytes() == content for p, content in files.items()))

    def test_failure_keeps_previous_generated_pages(self):
        before = self.path(100001).read_bytes()
        (self.site / "data/la/999/schools.json").write_text("invalid json")
        with self.assertRaises(ValueError):
            seo.build(self.site)
        self.assertEqual(self.path(100001).read_bytes(), before)

    def test_script_closing_name_safe_inside_json_ld(self):
        school = deepcopy(self.school)
        school["name"] = '</script><script>alert("test")</script>'
        self.write("data/la/999/schools.json", {**self.base, "schools": [school]})
        seo.build(self.site)
        page = Page(self.path(100001))
        self.assertEqual(page.schemas[1]["name"], school["name"])
        self.assertNotIn('<script>alert', self.path(100001).read_text())


class DeploymentTest(unittest.TestCase):
    """Run the actual deploy script with local stubs; never invoke Railway or rsync."""
    def test_failed_generator_prevents_staging(self):
        self.check_deploy(generator_exit=1, sitemap=False)

    def test_small_payload_prevents_staging_even_with_sitemap(self):
        self.check_deploy(generator_exit=0, sitemap=True)

    def test_missing_sitemap_prevents_staging(self):
        self.check_deploy(generator_exit=0, sitemap=False, school_count=10_000)

    def check_deploy(self, generator_exit, sitemap, school_count=1):
        source = Path(__file__).resolve().parents[2] / "deploy/railway/deploy.sh"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "deploy/railway/deploy.sh"
            target.parent.mkdir(parents=True)
            target.write_text(source.read_text())
            site = root / "site"
            for i in range(school_count):
                school = site / "school" / str(i)
                school.mkdir(parents=True)
                (school / "index.html").write_text("example")
            if sitemap:
                (site / "sitemaps").mkdir()
                seo.write_sitemap(site / "sitemaps/pages.xml", [("/", "2026-09-17")])
                seo.write_sitemap(site / "sitemap.xml", [("/sitemaps/pages.xml", "2026-09-17")], index=True)
            binaries = root / "bin"
            binaries.mkdir()
            marker = root / "staged"
            python = binaries / "python3"
            python.write_text('#!/bin/sh\ncase "$1" in */build_pages.py) exit ' + str(generator_exit) + ';; esac\nexec "' + sys.executable + '" "$@"\n')
            python.chmod(0o755)
            for name in ("rsync", "railway"):
                stub = binaries / name
                stub.write_text('#!/bin/sh\ntouch "' + str(marker) + '"\nexit 0\n')
                stub.chmod(0o755)
            environment = dict(os.environ, DEPLOY_ANY_CHECKOUT="1", PATH=str(binaries) + os.pathsep + os.environ["PATH"])
            result = subprocess.run(["bash", str(target)], env=environment, text=True, capture_output=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Deploy aborted", result.stderr)
            self.assertFalse(marker.exists(), "Staging or deployment ran despite invalid SEO output")


if __name__ == "__main__":
    unittest.main()
