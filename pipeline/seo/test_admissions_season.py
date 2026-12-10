"""The admissions season's dates: the committed data file, the date windows and which pages qualify."""
from datetime import date
import json
from pathlib import Path
import tempfile
import unittest

from pipeline.seo import admissions_season as season_mod
from pipeline.seo import build_pages as seo

SEASON = season_mod.load()
WILLIAM_PATTEN = {"urn": 130932, "name": "William Patten Primary School", "phase": "Primary", "type": "Community school",
                  "type_group": "Local authority maintained schools", "age_low": 3, "age_high": 11}
ACADEMY_SECONDARY = {"phase": "Secondary", "type": "Academy converter", "type_group": "Academies", "age_low": 11, "age_high": 18}


def keys(today, phases=("Primary", "Secondary")):
    return [e["key"] for e in season_mod.active(SEASON, today, phases)]


class DataFileTest(unittest.TestCase):
    def test_the_committed_dates_are_the_checked_september_2027_dates(self):
        # Arrange / Act
        dates = {e["key"]: e["date"] for e in SEASON["events"]}
        # Assert: each checked against GOV.UK, the DfE 2027 collection guide and two councils' 2027 timetables.
        self.assertEqual(SEASON["nation"], "England")
        self.assertEqual(SEASON["entry_year"], 2027)
        self.assertEqual(dates, {"secondary_deadline": date(2026, 10, 31), "primary_deadline": date(2027, 1, 15),
                                 "secondary_offers": date(2027, 3, 1), "primary_offers": date(2027, 4, 16)})

    def test_every_event_cites_an_official_source_that_quotes_its_day(self):
        # Arrange
        raw = json.loads(season_mod.DATA_PATH.read_text(encoding="utf-8"))
        official = ("https://www.gov.uk/", "https://assets.publishing.service.gov.uk/", "https://newcastle.gov.uk/", "https://education.hackney.gov.uk/")
        for event in raw["events"]:
            with self.subTest(event=event["key"]):
                day = date.fromisoformat(event["date"])
                # Act
                quotes = [s["quote"] for s in event["sources"] if s["url"].startswith(official)]
                # Assert: a source with the full dated day, and one stating the national rule.
                self.assertTrue(any(f"{day.day} {day.strftime('%B %Y')}" in q for q in quotes), quotes)
                self.assertTrue(any(s["url"].startswith("https://www.gov.uk/") for s in event["sources"]))

    def test_a_file_with_an_unsourced_or_inverted_event_is_refused(self):
        # Arrange
        good = {"key": "primary_offers", "phase": "Primary", "from": "2027-01-16", "date": "2027-04-16",
                "sources": [{"url": "https://www.gov.uk/x", "quote": "16 April"}]}
        cases = {"no source": dict(good, sources=[]), "inverted": dict(good, **{"from": "2027-05-01"}), "unknown key": dict(good, key="results_day")}
        for label, event in cases.items():
            with self.subTest(label), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "season.json"
                path.write_text(json.dumps({"nation": "England", "entry_year": 2027, "events": [event]}))
                # Act / Assert
                with self.assertRaises(ValueError):
                    season_mod.load(path)


class WindowTest(unittest.TestCase):
    def test_each_date_shows_until_its_day_and_never_after(self):
        cases = {
            date(2026, 8, 31): [],
            date(2026, 9, 1): ["secondary_deadline", "primary_deadline"],
            date(2026, 10, 31): ["secondary_deadline", "primary_deadline"],
            date(2026, 12, 10): ["primary_deadline", "secondary_offers"],
            date(2027, 1, 15): ["primary_deadline", "secondary_offers"],
            date(2027, 1, 16): ["secondary_offers", "primary_offers"],
            date(2027, 3, 1): ["secondary_offers", "primary_offers"],
            date(2027, 3, 2): ["primary_offers"],
            date(2027, 4, 16): ["primary_offers"],
            date(2027, 4, 17): [],
        }
        for today, expected in cases.items():
            with self.subTest(today=today):
                # Act / Assert
                self.assertEqual(keys(today), expected)

    def test_a_phase_only_sees_its_own_dates(self):
        # Act / Assert
        self.assertEqual(keys(date(2026, 12, 10), ("Primary",)), ["primary_deadline"])
        self.assertEqual(keys(date(2026, 12, 10), ("Secondary",)), ["secondary_offers"])


class EligibilityTest(unittest.TestCase):
    def phase_for(self, school, nation="England"):
        return season_mod.school_phase(school, seo.phase(school), nation, SEASON)

    def test_state_primaries_admitting_at_reception_and_year_7_secondaries_qualify(self):
        # Act / Assert
        self.assertEqual(self.phase_for(WILLIAM_PATTEN), "Primary")
        self.assertEqual(self.phase_for(dict(WILLIAM_PATTEN, age_low=4, age_high=7, type="Academy converter", type_group="Academies")), "Primary")
        self.assertEqual(self.phase_for(dict(WILLIAM_PATTEN, age_low=5)), "Primary")  # the register's statutory age for Reception
        self.assertEqual(self.phase_for(ACADEMY_SECONDARY), "Secondary")
        self.assertEqual(self.phase_for(dict(ACADEMY_SECONDARY, type="Free schools", type_group="Free Schools", age_high=16)), "Secondary")
        self.assertEqual(self.phase_for({"phase": "Secondary", "type": "Voluntary aided school", "age_low": 11, "age_high": 16}), "Secondary")

    def test_pages_where_the_national_dates_are_not_true_are_left_out(self):
        cases = {
            "Wales": (WILLIAM_PATTEN, "Wales"),
            "Scotland": (WILLIAM_PATTEN, "Scotland"),
            "Northern Ireland": (ACADEMY_SECONDARY, "Northern Ireland"),
            "independent": (dict(WILLIAM_PATTEN, type="Other independent school", type_group="Independent schools"), "England"),
            "special academy": (dict(ACADEMY_SECONDARY, type="Academy special converter", age_low=11), "England"),
            "alternative provision": (dict(ACADEMY_SECONDARY, type="Academy alternative provision converter"), "England"),
            "nursery": ({"phase": "Nursery", "type": "Local authority nursery school", "type_group": "Local authority maintained schools", "age_low": 2, "age_high": 5}, "England"),
            "junior (Year 3 entry)": (dict(WILLIAM_PATTEN, age_low=7, age_high=11), "England"),
            "UTC (Year 10 entry)": (dict(ACADEMY_SECONDARY, type="University technical college", type_group="Free Schools", age_low=14), "England"),
            "upper school (Year 9 entry)": (dict(ACADEMY_SECONDARY, age_low=13), "England"),
            "16-19": (dict(ACADEMY_SECONDARY, type="Academy 16-19 converter", age_low=16), "England"),
            "middle": ({"phase": "Middle deemed secondary", "type": "Academy converter", "type_group": "Academies", "age_low": 9, "age_high": 13}, "England"),
            "all-through": (dict(ACADEMY_SECONDARY, phase="All-through", age_low=4), "England"),
            "no age range": ({"phase": "Primary", "type": "Community school", "type_group": "Local authority maintained schools"}, "England"),
            "no type": ({"phase": "Primary", "age_low": 4, "age_high": 11}, "England"),
        }
        for label, (school, nation) in cases.items():
            with self.subTest(label):
                # Act / Assert
                self.assertIsNone(self.phase_for(school, nation))

    def test_no_season_file_means_no_season(self):
        # Act / Assert
        self.assertIsNone(season_mod.school_phase(WILLIAM_PATTEN, "Primary", "England", None))
        self.assertEqual(season_mod.active(None, date(2026, 12, 10)), [])


class WordingTest(unittest.TestCase):
    def test_summary_and_body_name_the_intake_and_the_dated_days(self):
        # Arrange
        events = season_mod.active(SEASON, date(2026, 12, 10))
        # Act
        summary, body = season_mod.summary(SEASON, events), season_mod.body(SEASON, events)
        # Assert
        self.assertEqual(summary, "September 2027 entry: Reception applications close 15 January 2027; secondary offers on 1 March 2027.")
        self.assertIn("Reception applications close on 15 January 2027.", body)
        self.assertIn("Councils send secondary school offers on 1 March 2027.", body)
        self.assertEqual(body.count("Apply through the council where you live"), 1)
        self.assertEqual((season_mod.summary(SEASON, []), season_mod.body(SEASON, [])), ("", ""))

    def test_offer_season_wording_has_no_apply_line(self):
        # Arrange
        events = season_mod.active(SEASON, date(2027, 3, 2))
        # Act
        body = season_mod.body(SEASON, events)
        # Assert
        self.assertIn("Councils send primary school offers on 16 April 2027.", body)
        self.assertNotIn("Apply through", body)

    def test_school_title_carries_the_year_only_when_the_whole_name_fits(self):
        # Act / Assert
        self.assertEqual(seo.school_title("Oak", 2027), "Oak admissions 2027, catchment & Ofsted | Schools in Reach")
        self.assertEqual(seo.school_title("William Patten Primary School", 2027), "William Patten Primary School admissions 2027, catchment & Ofsted")
        long_name = "The Very Long Named Church of England Voluntary Aided Primary School"
        self.assertEqual(seo.school_title(long_name, 2027), seo.school_title(long_name))
        self.assertEqual(seo.school_title("Oak", None), "Oak admissions, catchment & Ofsted | Schools in Reach")


if __name__ == "__main__":
    unittest.main()
