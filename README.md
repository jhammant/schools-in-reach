# Schools in Reach

**Choosing a school means piecing together scattered information.** Your council publishes how far places
reached last year in a PDF. The DfE publishes results in one spreadsheet, Ofsted in
another, and none of it is joined to where you actually live. The sites that do join it
up charge for it.

[www.schoolsinreach.com](https://www.schoolsinreach.com) is free, needs no sign-up, and
covers schools across England, Scotland, Wales and Northern Ireland. Type a postcode and you get the schools near you, how
far places reached at each in past years, and an honest estimate of your chances.

This repository is the whole thing: the data pipelines that build it, and the static
site that serves it.

![Schools in Reach: the chance heat map around a postcode in Hackney](docs/heatmap.png)

## What it does

- **Chance heat map.** Colour shows your best chance at any oversubscribed school,
  from green (80–100%) through to yellow, worked out from published cut-off distances
  weighted towards recent years. Purple means a school nearby usually offers a place to
  everyone who applies.
- **Cut-off lines.** Each ring is one school's last distance offered, solid for every
  ability band and dashed for at least one. A school that goes by a catchment area or a
  fixed point has no ring in this view.
- **School pages.** Admissions history, results against local and national averages,
  Ofsted (including the 2025 report cards), Parent View, finance and workforce.
- **Neighbourhood.** Deprivation, census profile, crime, stations, parks and flood risk.
- **Help me.** In England, a six-step guide works out your entry year and deadlines.
  Elsewhere in the UK, choose primary or secondary, see who gives the dates
  and find nearby schools.
- **My plan.** Rank up to six schools. The English timetable stays visible unless
  every school is known to be outside England. A plan of schools that all start at
  another age, such as junior schools, says that the dates are for Reception and Year 7. Each other nation in the plan
  has its own guidance. Only English schools count towards offer-day estimates.
  Reception and Year 7 use separate figures and keep your original ranks.
  Each school shows its estimate or explains why one is unavailable. Your band
  applies to groups labelled A or Band A, and likewise for B to E.
  For catchment areas and random draws, the sibling tick counts only if the latest
  rules list sibling priority. Your browser saves school names with your choices.
  After ten seconds you can choose **Try again** to request the figures again.
  If you wait, the row still fills in when the figures arrive.

Everything is an estimate from published data, never a promise, and the wording in the
app says so.

## How the estimate works

Councils publish the furthest distance offered at each school, per ability band, per
year. `site/js/admissions.js` turns those into a chance curve:

- each band-year cut-off is one sample, weighted `0.75^(latest − year)` so recent years
  count most;
- a distance is scored against the weighted samples, so 3 of 4 recent years reaching you
  reads as roughly a 75% chance;
- years where everyone was offered a place count as unlimited reach;
- a distance over 3 miles is a real limit, unless the record says everyone was offered a
  place; the map still draws no further than 3 miles;
- a distance over 50 miles can't be a distance to a school and counts as unlimited reach;
- schools that select by test, measure from a nodal point, or use a catchment boundary
  are flagged instead of scored, because a straight-line distance would mislead.

The waiting-list estimate on a school's page shows how many places would need to
come up to reach your home. We use the number of places offered by distance and
assume the density of families beyond the cut-off is 50% to 100% of that inside it.

## Architecture

```mermaid
flowchart LR
  subgraph Sources["Open data"]
    GIAS[DfE GIAS register]
    CSP[Compare School Performance]
    OFS[Ofsted inspections + Parent View]
    ONS[ONS census, IMD, boundaries]
    PDF[Council allocation PDFs]
    OSM[OpenStreetMap / Protomaps]
  end
  subgraph Pipelines["pipeline/ (Python)"]
    DFE[dfe/build.py]
    OFSTED[ofsted/build.py]
    GEO[geo/build_national.py]
    ADM[admissions_london/build*.py]
    TILES[tiles/build.sh]
  end
  subgraph Data["site/data/ (static JSON)"]
    LA["la/&lt;code&gt;/*.json — per local authority"]
    ENG[england/*.json + boundaries]
  end
  GIAS & CSP --> DFE --> LA
  OFS --> OFSTED --> LA
  ONS --> GEO --> ENG
  PDF --> ADM --> LA
  OSM --> TILES --> PM[(uk.pmtiles)]
  LA & ENG --> APP["site/ — vanilla ES modules + Leaflet"]
  PM --> APP
  APP --> USER([Postcode in, chances out])
```

The map needs no build step or framework: it uses plain ES modules, Leaflet 1.9 and
protomaps-leaflet. Data loads per local authority as you pan or search, so a visitor
downloads a couple of megabytes, not the whole country.

## Running it

```bash
# 1. Build the data (each pipeline writes into site/data/)
python3 pipeline/dfe/build.py              # schools, results, census, finance, workforce
python3 pipeline/ofsted/build.py           # inspections, report cards, Parent View
python3 pipeline/geo/build_national.py     # LSOA deprivation, stations, LA boundaries
python3 pipeline/admissions_london/build.py  # London admissions cut-offs

# 2. Build crawlable school and council pages (local data only; stdlib Python 3.9+)
python3 pipeline/seo/build_pages.py

# 3. Serve the site
cd site && python3 -m http.server 8795
# open http://127.0.0.1:8795/
```

The generated `site/data/` (about 400 MB) and the 3 GB basemap are not in this
repository; the pipelines rebuild them. `pipeline/tiles/build.sh` builds the UK
PMTiles basemap, which the live site serves from S3 behind CloudFront.

Deployment is a container of nginx plus the static site: see `deploy/railway/`. `deploy.sh` ships the
checkout it runs in, so it first fetches `origin/main` and stops if the checkout is missing any of
it, or has uncommitted changes in `site/`, `pipeline/` or `deploy/`. `DEPLOY_ANY_CHECKOUT=1` skips
that check, for an emergency or a deliberate rollback. School Money is a second container with its own
`deploy/money/deploy.sh`, which makes the same check.

## Admissions data

The hardest part is the admissions figures. Every council publishes "how places were
allocated" as a PDF, and no two are alike: different column names, banding schemes,
footnotes and units. `pipeline/admissions_london/` parses 24 London boroughs into one
per-school shape, with hand-checked values per borough recorded in the build reports.

Councils outside London are not done yet. School and council pages give one of three answers
where a figure is missing: "Not loaded yet" (we have no record for the school), "Not in the
figures we have" (a record without that figure) or "Not published" (the record's own notes say
the council does not publish it). Where a council's table gives a distance for one group of
children only, `pipeline/seo/table_notes.json` says so in plain words, written from that table;
a new year's table needs new entries. Contributions of a parser for your council are very welcome.

## Data sources and licensing

Built entirely from published open data, most of it under the
[Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/):

| Source | Used for |
| --- | --- |
| DfE Get Information About Schools | the school register, types, ages, locations |
| DfE Compare School Performance | Progress 8, Attainment 8, KS2 results, destinations |
| DfE school census, finance, workforce | pupil characteristics, funding, staffing |
| Ofsted management information and Parent View | inspection outcomes, report cards, parent responses |
| ONS census 2021, IMD 2025, boundaries, NSPL | neighbourhood profiles, deprivation, geography |
| Council admissions allocation reports | last distance offered, by band and year |
| postcodes.io | postcode lookups |
| data.police.uk | crime near a pin |
| OpenStreetMap contributors, via Protomaps | the basemap (ODbL) |

The code is MIT licensed (see `LICENSE`). The data belongs to its publishers under their
own licences, and the site credits them on every page that uses them.

## Not included

Pupil-level data is restricted, so this cannot show where a school's current pupils live
or which primaries feed which secondaries. That needs the National Pupil Database, which
requires a DfE application. Published cut-off distances are the honest substitute.

## Crawlable school and council pages

`pipeline/seo/build_pages.py` creates static HTML in `site/school/` and
`site/council/`, plus a sitemap index and child sitemaps. These generated paths are
ignored by Git; `site/robots.txt` and the generated shared `site/css/seo.css` remain
tracked. Edit the stylesheet's `CSS` constant in the generator, then rebuild.
The map's hash routes and JavaScript are unchanged; school-page calls to action
open the existing admissions tab.

A school is indexable only with at least two of admissions figures, substantive
Ofsted judgements (including report-card areas), headline results, or census pupil
numbers. A capacity (PAN) on its own counts as an admissions figure here. Other open
schools still have pages and council links but use `noindex,follow` and are excluded
from sitemaps. Current Scottish, Welsh and Northern Irish bundles do not meet that two-dataset threshold. Pages distinguish
catchments and national admissions systems, and retain individual result years.

The generator reads `site/data/` without changing it. It validates and renders into
a temporary tree before replacing its generated directories, removing obsolete
URLs on rebuild. Dates in sitemaps come from dataset timestamps, or from the day the
page's admissions-season wording last changed if that is later (see below), not from the
day of the build. Run it again whenever data changes. Optional missing datasets are allowed;
a missing council register or malformed input fails the build. A school page above
26,000 bytes also fails rather than silently growing beyond the size budget.

Generated school and council pages optionally link to TermMinder using
`pipeline/seo/crosslinks.json`. The map is read once per build; missing or invalid
exports omit contextual links without affecting the school quality gate.
Every page ends with the same About · Contact · Privacy line (`TRUST_LINKS` in `build_pages.py`, copied
into the hand-written pages). Generated pages and `/agents/` share a small Hammant Labs footer and, like the
about, contact, apply, primary-applications, FAQ and catchment-checker comparison pages, initialise
cookieless pageview analytics through
`site/js/page-analytics.js`. The agents page
also records trial CTA and copy-button clicks without snippet or postcode data.
The map homepage keeps its existing layout, with one static `<h1>` over the intro and a block of
plain HTML under the map (what the site does, the September 2027 deadlines, a few council pages
and the data sources) that reads without JavaScript; embeds never initialise analytics
because their URLs carry postcodes.

Every indexable page carries Open Graph and Twitter tags that point at one share image,
`site/og.png` (1200×630). The generator copies the `og:image` it finds in
`site/index.html` onto school and council pages, so changing it there changes it
everywhere. `site/favicon.svg` and `site/favicon.ico` are the icons. The home page
also describes the site as schema.org `WebSite` and `Organization`.

Adverts are a separate decision from indexing. A school page carries two empty, hidden ad
placeholders (after the admissions section and above the sources footer) and loads
`site/js/ads.js` only when it shows offer evidence: a last distance, "all offered",
applications or offers, for at least one year (`has_offer_evidence()`). A capacity alone is
not enough, and such a page has no "Check your chances" form either. Nothing is requested
from Google and nothing is shown until `CONFIG.adsense.client` and the matching slot
IDs (`schoolAfterAdmissions`, `schoolFooter`) are set in `site/js/config.js`; setting
them needs no rebuild of the pages. Council pages carry none. The build prints how many
school pages carry the placeholders and how many do not.

Indexable school pages, and council pages listing at least 10 schools, also carry one
house offer for another product by the same maker (TermMinder's term dates, BinMinder's
bin-day reminders or My 11+ Tutor's practice), except nursery, special and
alternative-provision pages. My 11+ Tutor appears only on primary pages and on selective
secondary pages in England. The offer comes after the page's own facts and before the
nearby-school links. It is plain static HTML: no script, no cookie, nothing sent anywhere,
and it says who it is from rather than looking like an advert. A page that already links to
TermMinder gets a different offer. The offers come from the shared feed at
`https://hammantlabs.com/promo/offers.json` (jhammant/hammantlabs-sites, `promo/`):
`deploy/railway/deploy.sh` saves the live feed to `pipeline/.cache/house_offers.json` with
`pipeline/seo/refresh_house_offers.py`, and the build falls back to the committed
`pipeline/seo/house_offers.json` when the refresh fails. `pipeline/seo/house_promo.py` is
an unchanged copy of the feed's own picker. Clicks are counted by the links' UTM tags
(`utm_source=schoolsinreach`) on the site the visitor arrives at.

```bash
python3 -m unittest pipeline/seo/test_build_pages.py -v
python3 -m unittest pipeline/seo/test_house_promo.py -v
node site/js/ads.test.mjs
python3 -m unittest pipeline/seo/test_static_pages.py -v   # the hand-written pages in site/
python3 pipeline/seo/build_pages.py
```

The fixture tests create their own temporary data. For another local data tree,
use `--site-dir /path/to/site` (requires `index.html` and `data/england/las.json`).
`deploy/railway/deploy.sh` builds these pages before staging with rsync and refuses
to deploy fewer than 10,000 school pages or an absent/incomplete sitemap. HTML is
served with the existing no-cache policy; sitemap XML is cached for one hour.

### Admissions season in titles and descriptions

Parents search for the date that is due next, so school and council pages name it while it
is current. `pipeline/seo/admissions_season.json` holds England's national dates for one
intake (September 2027: secondary applications close 31 October 2026, Reception applications
15 January 2027, secondary offers 1 March 2027, primary offers 16 April 2027), each with the
official sources and quotes it was checked against. `pipeline/seo/admissions_season.py`
switches the wording on and off by the build date: each date shows from its `from` date until
the day itself, then disappears.

Where it appears: English council pages (both phases), state primary schools that admit at
Reception, and state secondary schools that admit at Year 7. The title gains the intake year
(`… admissions 2027, catchment & Ofsted`, only when the whole school name still fits), the
description opens with the date (`September 2027 entry: Reception applications close
15 January 2027.`), and the page body says the same. Scotland, Wales and Northern Ireland,
independent, special, alternative provision, nursery, junior, middle, upper, all-through,
UTC, studio and 16-19 schools get no dates, because the national dates are not theirs.

The pages are static, so the wording changes only when they are rebuilt: rebuild and deploy
on 16 January, 2 March and 17 April 2027 to move to the next date. For the following intake,
replace the file's dates with newly checked ones and their sources; never roll them forward
by arithmetic. Without the file, pages carry no season wording.

While a page carries the wording, its sitemap `lastmod` is the later of its data date and the
day that wording last changed: the day an event started showing, or the day after one ended,
and never before the file's `in_pages_from` (the day the wording first went live). The home,
apply and primary pages follow the same rule. Set `in_pages_from` when you replace the dates.
Pages without the wording keep their data date, and the “Data updated” line in page footers is
always the data's own date.

The hand-written pages (`index.html`, `primary.html`, `apply.html`) carry the wording for both
sides of the Reception deadline, and `site/js/deadlines.js` shows the right one from the
visitor's date: `data-before-close="2027-01-15"` up to the end of that day, `data-after-close`
from the next. Their titles and descriptions, and the line in `llms.txt`, are static: change
them in the 16 January deploy. The My plan timeline (`site/js/timeline.js`) works its dates out
from today's and moves to the next intake on 1 September.

### IndexNow (Bing, Yahoo, DuckDuckGo, Ecosia)

`pipeline/seo/indexnow.py` notifies IndexNow engines about both sites' pages. Set
`INDEXNOW_KEY` (8–128 characters of letters, digits or `-`; for example
`python3 -c "import secrets; print(secrets.token_hex(16))"`) in the environment of the
deploy. Then:

- `build_pages.py` writes `site/<key>.txt` and `build_money.py` writes `site_money/<key>.txt`,
  each holding the key, and remove an old key's file. Git ignores both. A malformed key fails
  the build before any page is replaced.
- After `railway up`, both deploy scripts run `indexnow.py submit <live sitemap>`. It waits up
  to `INDEXNOW_WAIT` seconds (default 1200) until the live site serves the key file and the
  sitemap index that was just built, reads the live sitemap, and posts every page URL to
  `api.indexnow.org` in batches of 10,000. A failed submission never fails the deploy.
- School Money submits only when a page's HTML has changed since the last accepted submission. Its
  sitemap dates are those of its newest data, not of the build, so its deploy also waits for the live
  site to serve the new build's `data/pages.sha256` (`deploy/money/fingerprint.py`).
- Without `INDEXNOW_KEY` no key file is written, and nothing is fetched or sent.

```bash
INDEXNOW_KEY=… python3 pipeline/seo/indexnow.py submit https://money.schoolsinreach.com/sitemap.xml --dry-run
python3 -m unittest pipeline/seo/test_indexnow.py pipeline/seo/test_admissions_season.py -v
```

A 200 or 202 means the engines were told, not that the pages are indexed. Adding the sites in
Bing Webmaster Tools shows what IndexNow received.

## Estate-agent widget

`/agents/` describes the £29 per branch/month widget, the 30-day free trial and the founding offer (code FOUNDING: £19 per branch for 12 months, first 20 agencies).
Set `CONFIG.agents.checkoutUrl` in `site/js/config.js` to your HTTPS checkout URL
when ready. The same URL is written into the two trial buttons in
`site/agents/index.html`, so checkout works without JavaScript;
`pipeline/seo/test_widget.py` fails if the two drift apart. Emptying `checkoutUrl`
makes the script show “Coming soon” instead.
`CONFIG.agents.contactEmail` is the address in “Questions before you start? Email …” under
the pricing button. It is written into `site/agents/index.html` too, so it shows without
JavaScript; emptying the setting makes the script hide the line. The site-wide
`CONFIG.contactEmail` is the address on `site/privacy.html`, `site/about.html` and
`site/contact/index.html`. `pipeline/seo/test_widget.py` and `pipeline/seo/test_static_pages.py`
fail if a page and its setting differ, so change them together. The agents page also tells buyers
that their card statement will read ROLOZOLO LTD (the Stripe account's statement name);
change that wording if the statement name changes.
After checkout, email the branch its ID and snippet within one working day.

For the side-projects tracker, `site/js/agents.js` also sends the funnel event names shared
by all Hammant Labs sites: each trial button click sends `checkout` (as well as the older
`agents_cta_click`), and the contact link sends `cta_click` with
`offer: "agents-contact"`. They carry fixed values only (`product`, `page_type`, `plan`,
`offer`), never the address or anything typed; `node site/js/page-analytics.test.mjs`
checks this. A payment itself is not counted here: the Stripe payment link has no success
page on this site.

To enable a branch, add an entry to `site/agents.json`: a unique lowercase slug
`id`, a `name`, bare hostnames in `domains` (no scheme, port or path), and `status`
`trial` or `active`. Then deploy through the normal pipeline. Subdomains of listed
hosts are allowed. Use `cancelled` to return a branch to preview. The `demo` entry
allows the live sales-page demo and localhost testing.

```html
<div data-schools-in-reach data-postcode="E8 1DY" data-agent="your-agent-id"></div>
<script src="https://www.schoolsinreach.com/widget.js" async></script>
```

Use each property's postcode; optionally set `data-phase="primary"` or
`data-phase="secondary"` (default: both). Active/trial IDs on approved referring
hosts get up to five schools per phase, with admissions lines where available.
Other visitors get three schools total, Ofsted information and a trial link.
Absent referrers fail to preview. If `agents.json` can't be fetched, the widget tries
once more; if that fails too, a snippet with an agent ID shows the three schools without
the trial link. Browsers check for a newer `agents.json` on every load, so a branch
switches on as soon as the deploy is live. This is a client-side presentation gate over
public data, not authentication or a tamper-proof paywall. School links and the
Schools in Reach footer credit must remain visible. The iframe requires JavaScript.

The SEO generator also creates ignored `site/embed/slugs/<council>.json` maps, matching the
actual school URLs without changing `site/data/`. Run it before serving/deploying.
The widget loads council bundles and shared admissions logic without map libraries.
It skips analytics: the main initializer captures pageviews, which would include
the postcode URL. Cancellation is handled by replying to the welcome email; the
operator updates the billing subscription and registry status.

```bash
python3 -m unittest discover -s pipeline/seo -p 'test_*.py'
node site/js/embed-core.test.mjs
node site/js/embed.integration.test.mjs
node site/js/state.test.mjs   # Reception and Year 7 figures at all-through schools
```

## The "Your chances" report: demand test

Before building a paid report, the map measures whether parents want one. After a postcode
search, when the Primary switch (or all phases) is on and the home's council has published
Reception cut-offs (23 London councils today), the results list shows "Get the full report,
£9.99" under its summary. The button opens a short panel: the report is still being built,
nothing is charged, and an email box asks to be told when it is ready. The offer
switches itself off on 15 January 2027, the Reception closing date. Settings are
`CONFIG.parentsReport` in `site/js/config.js`; the code is `site/js/report-offer.js`.

**Switched off since 10 December 2026** (shown 53 times, clicked once in 30 days):
`CONFIG.parentsReport.enabled` is `false`, so the panel never appears and no report event is
sent. The endpoint, the privacy wording and the code are unchanged, and the deploy check skips
the endpoint while the offer is off. To bring the panel back, set `enabled: true` in
`site/js/config.js` (and flip the two "switched off" assertions in
`site/js/report-offer.test.mjs` and `pipeline/seo/test_report_offer.py`), then deploy.

Three PostHog events, through the site's existing cookieless setup, carry only `council_code`
(the DfE council code) and `phase` (`primary` or `all`): `report_cta_shown` (once per council
and phase per page load, the denominator), `report_cta_clicked` and `report_email_signup`.
`report_email_signup_failed` adds a `reason`. No event carries a postcode, coordinates, the
email address or anything about a child.

Email addresses go to a small endpoint in `deploy/report-signups/`, hosted with
hammantlabs-sites as its own Lambda and DynamoDB table in eu-west-2 (London). It stores the
address and the time, nothing else; each row expires (DynamoDB TTL) on 20 January 2027 so all
are gone by the end of January, as `site/privacy.html` says. It only accepts posts from the
site's origin, limits each connection to five sign-ups in ten minutes, ignores bots that fill a
hidden field and closes after 15 January 2027. `deploy/railway/deploy.sh` refuses to ship the
site while `notifyUrl` is set and the endpoint isn't answering; empty `notifyUrl` to show the
offer without the email box.

```bash
# Deploy (or update) the endpoint, then check it
hlsite deploy deploy/report-signups --slug sir-report --kind pages
python3 pipeline/seo/report_offer.py
# Count and read the sign-ups (admin AWS profile)
aws dynamodb query --region eu-west-2 --table-name hl-pages-sir-report \
  --key-condition-expression "pk = :p" --expression-attribute-values '{":p":{"S":"chances-report"}}' --select COUNT
aws dynamodb query --region eu-west-2 --table-name hl-pages-sir-report \
  --key-condition-expression "pk = :p" --expression-attribute-values '{":p":{"S":"chances-report"}}' \
  --projection-expression sk --output text
# Tests
node site/js/report-offer.test.mjs
npm test --prefix deploy/report-signups
python3 -m unittest pipeline/seo/test_report_offer.py -v
```

When the test is over, `hlsite rm sir-report --kind pages` deletes the endpoint and its table.
