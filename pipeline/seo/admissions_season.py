"""The admissions season's dates for page titles and descriptions; Python stdlib only.

Parents search for what is due next: the primary closing date, then the offer days. This module
reads England's national dates for the current intake from admissions_season.json (each with the
official sources it was checked against) and says, for a build date, which of them a page may
mention. Wording is switched by date, never by hand: an event shows from its "from" date until
its own date, inclusive, and is silent once it has passed.

A date only appears where it is true for that page:
- England only. Scotland, Wales and Northern Ireland run different processes (see the data file).
- State-funded schools in the national round: council-maintained schools, academies and free
  schools. Independent schools set their own dates; special schools, alternative provision,
  nurseries, sixth forms, UTCs and studio schools admit outside it.
- Primary dates only on primary schools that admit at Reception, not junior schools (the sources
  checked do not state Year 3 dates). The register gives a Reception class's lowest age as 4 or as
  5 (the statutory school age), so 5 or under counts as admitting at Reception. Secondary dates only on
  secondary schools that admit at Year 7 (lowest age 11), not middle, upper or 14-19 schools.
- Council pages cover every school in an English council, so they carry both phases' dates.
"""
from datetime import date, timedelta
import json
from pathlib import Path
import re

DATA_PATH = Path(__file__).with_name("admissions_season.json")
STATE_GROUPS = {"Local authority maintained schools", "Academies", "Free Schools"}
# Register types for records without a type group (older bundles and the test fixtures).
STATE_TYPES = re.compile(r"^(academy\b|free schools?\b|community school|foundation school|voluntary (aided|controlled) school|local authority (primary|secondary) school)", re.I)
OUTSIDE_ROUND = re.compile(r"special|alternative provision|pupil referral|nursery|16|technical|studio|independent|secure", re.I)
# Short form for descriptions (several share one line), and a full sentence for the page body.
WORDING = {
    "primary_deadline": ("Reception applications close {date}", "Reception applications close on {date}."),
    "primary_offers": ("primary offers on {date}", "Councils send primary school offers on {date}."),
    "secondary_deadline": ("secondary applications close {date}", "Secondary applications close on {date}."),
    "secondary_offers": ("secondary offers on {date}", "Councils send secondary school offers on {date}."),
}


def uk_date(day):
    return f"{day.day} {day.strftime('%B %Y')}"


def load(path=DATA_PATH):
    """The season file, checked: every event needs a known key, a phase, dates in order and a source."""
    doc = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(doc.get("entry_year"), int) or not doc.get("nation"):
        raise ValueError("Admissions season file needs an entry_year and a nation")
    events = []
    for event in doc.get("events", []):
        key = event.get("key")
        if key not in WORDING or event.get("phase") not in ("Primary", "Secondary"):
            raise ValueError(f"Unknown admissions season event: {key!r}")
        start, day = date.fromisoformat(event["from"]), date.fromisoformat(event["date"])
        if start > day:
            raise ValueError(f"Admissions season event {key} starts after its date")
        if not any(str(s.get("url", "")).startswith("https://") and s.get("quote") for s in event.get("sources", [])):
            raise ValueError(f"Admissions season event {key} has no source")
        events.append({"key": key, "phase": event["phase"], "from": start, "date": day})
    in_pages_from = date.fromisoformat(str(doc.get("in_pages_from")))  # ValueError when missing or malformed
    return {"nation": doc["nation"], "entry_year": doc["entry_year"], "in_pages_from": in_pages_from, "events": sorted(events, key=lambda e: e["date"])}


def active(season, today, phases=("Primary", "Secondary")):
    """The events a page for these phases may mention on this date, soonest first."""
    if not season:
        return []
    return [e for e in season["events"] if e["phase"] in phases and e["from"] <= today <= e["date"]]


def wording_date(season, today, phases=("Primary", "Secondary")):
    """The ISO day the wording these phases' pages show on this date last changed; "" when they show none.
    An event's wording arrives on its "from" date and goes the day after its own date."""
    if not active(season, today, phases):
        return ""
    changes = [day for e in season["events"] if e["phase"] in phases for day in (e["from"], e["date"] + timedelta(days=1)) if day <= today]
    return max(season["in_pages_from"], *changes).isoformat()


def school_phase(school, phase_label, nation, season):
    """'Primary' or 'Secondary' when the national dates apply to this school, else None."""
    if not season or nation != season["nation"]:
        return None
    group, kind = str(school.get("type_group") or ""), str(school.get("type") or "")
    state = group in STATE_GROUPS if group else bool(STATE_TYPES.match(kind))
    if not state or OUTSIDE_ROUND.search(group + " " + kind):
        return None
    low, high = school.get("age_low"), school.get("age_high")
    if not isinstance(low, int) or isinstance(low, bool):
        return None
    if phase_label == "Primary" and low <= 5 and (not isinstance(high, int) or high >= 6):
        return "Primary"
    if phase_label == "Secondary" and low == 11:
        return "Secondary"
    return None


def intake(season):
    return f"September {season['entry_year']} entry"


def summary(season, events):
    """'September 2027 entry: Reception applications close 15 January 2027; secondary offers on 1 March 2027.'"""
    if not events:
        return ""
    return f"{intake(season)}: " + "; ".join(WORDING[e["key"]][0].format(date=uk_date(e["date"])) for e in events) + "."


def body(season, events, how_to_apply=True):
    """The same dates as full sentences for the page itself, so the description matches the page.
    how_to_apply=False leaves out the apply line and link, for pages that already carry them."""
    if not events:
        return ""
    sentences = " ".join(WORDING[e["key"]][1].format(date=uk_date(e["date"])) for e in events)
    if not how_to_apply:
        return f'<p class="season"><strong>{intake(season)}:</strong> {sentences}</p>'
    if any(e["key"].endswith("_deadline") for e in events):
        sentences += " Apply through the council where you live, even for a school in another council area."
    return f'<p class="season"><strong>{intake(season)}:</strong> {sentences} <a href="/apply.html">How to apply</a></p>'
