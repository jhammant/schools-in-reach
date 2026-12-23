# AI visibility fixes: evidence

These are the on-site tasks (T1, T2, T3 and T5) from the AI Visibility fix plan of 30 Nov 2026. Nothing has been deployed. The task brief changed the plan in two ways:

- The "small businesses" angle is dropped: the site is for parents and families.
- Every claim is checked against the site, the pipeline and its data, and anything that can't be checked is left out. No `[OWNER TO CONFIRM]` placeholders go on the live site.

Screenshots (390 px phone and 1366 px desktop, Python Playwright against a local server with the real `site/data`):
`/private/tmp/claude-501/-Users-jhammant-dev-binminder/569b8b9f-94ad-423a-bc2c-d637d003c9c1/scratchpad/sir/`

- `home-desktop.png`
- `home-intro-desktop.png`
- `home-intro-phone.png`
- `home-phone.png`
- `compare-desktop.png`
- `compare-phone.png`
- `faq-desktop.png`
- `faq-phone.png`
- `faq-new-desktop.png`
- `faq-new-phone.png`

On both widths and all three pages there were no page errors and no sideways scroll (`scrollWidth > innerWidth` was false).

## How the facts were checked

| Claim in the plan | Result | Evidence |
|---|---|---|
| "state and independent schools" across the UK | **Corrected.** True only for England and Wales | Counted `type_group` in every `site/data/la/*/schools.json`. England has 1,577 independent schools (from GIAS) and Wales 78. Scotland (Scottish Government contact list) and Northern Ireland (DE enrolment data) have none. New copy: "state schools in England, Wales, Scotland and Northern Ireland, and independent schools in England and Wales". |
| "data since 2018" | **Removed** from all new copy | The earliest admissions year is 2018, but it exists only for Hackney's 74 schools. Most councils start in 2020–2022 (year counts: 2018: 74, 2019: 74, 2020: 216, 2021: 436, 2022: 806 …). "Data since 2018" would mislead, so the new copy says "past years". The About page's existing "every published cut-off since 2018" is left alone. |
| "updated annually" | **Removed** | Nothing in the repo commits to a refresh schedule (no scheduled job; data files carry one-off `generated` dates). The FAQ now says only what is checkable: councils publish once a year after National Offer Day, and each school's Admissions tab shows the years held and links the source. |
| "covers all UK nations" | Kept, with limits stated | Schools: yes, all four nations. Admissions distances: only the 24 London councils that have a populated `admissions.json` (codes 202–213 and 302–320; City of London, 201, has none). |
| "free" | Kept for the map, school pages and chances | `about.html` says "free guide"; there are no accounts (privacy page). A £9.99 report is being tested (`site/js/config.js` `parentsReport`), but nothing is sold. See the questions for Jon. |
| "detailed chance estimates" | Kept as "an estimate of your chances" | `site/js/admissions.js` `chanceModel`. It shows no chance for selective, nodal-point, catchment-first or lottery schools, so the comparison page says so. |
| Sources (DfE, Ofsted, ONS, councils) | Kept | The About page table, plus `sources` in `site/data/uk/*.json` for the Welsh Government, Scottish Government and DE NI. |

Competitors were described only from their own sites:

- **School Guide:** `schoolguide.co.uk/`, `/about/school-guide` and `/find-the-best-school` loaded (HTTP 200).
- **Locrating:** the site refuses automated fetches (HTTP 403). Its description comes from its own pages as indexed by a web search: `takeatour.aspx`, `catchment_indicators.aspx`, `pricing.aspx` and `pluginsite/overview.aspx`. I didn't try to get past the block.
- **No prices** are given for either. Both sites' pricing pages are linked instead.

---

## T1: Comparison page: Schools in Reach vs Locrating vs School Guide

**Files changed**

- `site/compare-catchment-checkers.html` (new)
- `site/about.html`: anchors `#heat-map` and `#sources`
- `site/llms.txt`
- `pipeline/seo/build_pages.py`: sitemap
- `pipeline/seo/test_build_pages.py`
- `pipeline/seo/test_static_pages.py`
- `site/index.html` and `site/faq.html`: links (see T2 and T3)

**What changed**

- **URL:** `/compare-catchment-checkers.html`, not the plan's `/compare-schoolsinreach-vs-locrating-vs-schoolguide`. It matches the site's `*.html` style (`about.html`, `faq.html`). nginx serves it as a plain file, so no routing change is needed.
- **Design:** the same head, share tags, topbar, `.page` layout and `app.css` tokens as `about.html`, and `page-analytics.js`. The JSON-LD holds WebPage and BreadcrumbList.
- **H1:** "Schools in Reach vs Locrating vs School Guide: which catchment checker suits you?"
- **Table:** seven rows comparing the three: what it is, how it shows catchment, chance of a place, cost, schools covered, Ofsted and results, also offers. Each competitor cell links to the competitor page it came from.
- **Sections:**
  - How Schools in Reach works
  - What Schools in Reach does differently: free, uses the councils' own cut-offs, shows its sources
  - What Schools in Reach can't do (yet): London-only admissions, no where-pupils-live data, no chances for some admission rules, no reviews
  - Which one to use when
  - Questions to ask before you choose
- **Tone:** it says plainly that we run Schools in Reach, dates the competitor descriptions (30 Nov 2026), and says what School Guide and Locrating do that we don't. Nothing disparaging.
- **Discoverable from:** the sitemap (`sitemaps/pages.xml`), `llms.txt`, the home page intro and the FAQ (a new question plus the footer link).

**Done when**

- **PASS:** GET returns 200 with an H1 containing "Locrating". Playwright's `page.goto` returned status 200 at both widths. `test_comparison_page_compares_all_three_tools_without_prices` asserts "Locrating" is in the H1. (The URL is the one above, not the plan's.)
- **PASS:** the home page links to the comparison page. `test_home_page_says_who_it_is_for_and_links_to_the_explanations`.
- **PASS:** the page has a table comparing all three tools. The same test asserts a `<table>` whose header names Schools in Reach, Locrating and School Guide.
- **PASS (extra):** links work. `test_internal_links_and_anchors_on_answer_pages_resolve` checks every internal link and `#anchor` on the home, FAQ, About and compare pages. The six competitor URLs came from School Guide's fetched pages and from Locrating's search results.
- **PASS (extra):** the sitemap includes the page. `test_build_pages` now expects 11 page URLs, including `/compare-catchment-checkers.html`.

**Questions for Jon**

1. Are you happy with "Admissions history is London-only for now"? It matches the data in the main checkout's `site/data`. If production holds more councils, this line, the home intro and the FAQ coverage answer need updating.
2. Locrating blocks automated fetches, so its description rests on its pages as indexed by search, not a direct read. Worth a two-minute look in your own browser before this goes live, especially the "Free and paid Premium plans" cell.
3. The URL differs from the plan's. Say if you'd rather have `/compare/`.

---

## T2: Who it's for, why trust it, what it costs (home page)

**Files changed**

- `site/index.html`
- `site/css/app.css`: a small `.intro` block that reuses existing tokens

**What changed**

- The home panel's intro paragraph (`#welcome`, which hides once a postcode is searched) is now a `div#welcome.intro` holding:
  - the original paragraph, word for word;
  - **Who is Schools in Reach for?** (47 words): parents and carers choosing a primary or secondary school, and families thinking about moving, with the coverage and its London-only limit;
  - **Why trust Schools in Reach?** (51 words): open data sources named, each school page cites its sources, chances are our estimate and a guide, and the council booklet is the final word;
  - **What does it cost?**: free, no account, the shortlist stays in your browser.
- No small-business wording. No superlatives.
- The same `hidden` toggle in `list.js` and the ad watcher in `ads.js` still work, because the id is unchanged.

**Done when**

- **PASS:** a paragraph of under 60 words answers "Who is Schools in Reach for?" (47 words). Checked by `test_home_page_says_who_it_is_for_and_links_to_the_explanations` and in `home-intro-*.png`.
- **PASS:** a paragraph of under 60 words answers "Why trust Schools in Reach?" (51 words). Same test.

**Questions for Jon**

1. **"Free" and the £9.99 report.** The copy says the map, school pages and chance estimates are free, which is true today. When the paid "Your chances" report launches, the cost answer on the home page and the comparison page should mention it. Do you want that wording now, while it's still a demand test?
2. The intro sits below the filters in the side panel. That's where `#welcome` already was, so the layout is unchanged, but on a phone visitors scroll to reach it. Move it above the filters?

---

## T3: FAQ on coverage, sources, freshness and accuracy, with FAQPage JSON-LD

**Files changed**

- `site/faq.html`
- `pipeline/seo/test_static_pages.py`

**What changed**

- Three new questions, placed before the existing accuracy answer and added to the "On this page" list:
  - **Which areas and schools are covered?** (`#coverage`)
  - **Where does the data come from?** (`#sources`, linking to `about.html#sources`)
  - **How up to date is the data?** (`#updated`). The plan's "How often is the data updated?" became this, so it doesn't promise a schedule.
- The existing **How accurate are your chances, really?** (`#trust`) is kept as written and answers the plan's "How accurate are the results?".
- A new **How is this different from Locrating or School Guide?** (`#compare`) links to the comparison page. The footer links to it too.
- **FAQPage JSON-LD** in the head for those five questions. It was generated from the visible HTML, so question names equal the `<h2>` text and answers equal the visible answer text. Each question carries a `url` to its anchor.
- The plan's JSON-LD text was not used: it claimed independent schools in every nation, "since 2018" and "updated annually".

**Done when**

- **PASS:** the FAQ answers "Which areas and schools are covered?" and "How accurate are the results?" (`#coverage`, and the existing `#trust`). Asserted in `test_faq_structured_data_repeats_visible_questions_and_answers`.
- **PASS:** the JSON-LD parses and has `@type` FAQPage. The same test parses it with `json.loads` (through the existing `Head` parser), requires exactly one FAQPage, and checks each question is a visible `<h2>` with a matching anchor and its answer text appears on the page.

**Questions for Jon**

1. Since 2023 Google shows FAQ rich results only for authoritative government and health sites, so this markup is for AI assistants and other parsers, not a Google snippet. Mark up all 30-odd FAQ answers, or just these five?
2. Is there a refresh routine for GIAS, Ofsted and the admissions data you'd like stated publicly? It's left out because nothing in the repo records one.

---

## T5: Home page links to the FAQ and About pages

**Files changed**

- `site/index.html`
- `site/css/app.css`

**What changed**

- A boxed list at the end of the home intro (the existing `--surface-2` panel style) links to:
  - "How our data works": `about.html`
  - "Common admissions questions": `faq.html`
  - "How we compare with Locrating and School Guide": `compare-catchment-checkers.html`
- The topbar's existing "Questions" and "About & data" links are unchanged.

**Done when**

- **PASS:** the home page has visible links to the FAQ and About pages. The test asserts all three links. Playwright confirmed `#welcome` is visible at 390 px and 1366 px, and the links can be seen in `home-intro-phone.png` and `home-intro-desktop.png`.

**Questions for Jon:** none.

---

## Tests run

| Suite | Result |
|---|---|
| `python3 -m unittest discover -s pipeline/seo -p 'test_*.py'` (as in CI) | 81 tests, OK. This includes 5 new tests in `test_static_pages.py`. |
| `node site/js/*.test.mjs` (as in CI) | 81 checks passed (ads 5, embed-core 26, embed integration 19, page-analytics 12, report-offer 19) |
| `python3 -m pytest tests` (School Money review suite, not in CI) | 112 passed, 2 subtests passed |
| `npm test --prefix deploy/report-signups` | Not run: its `node_modules` isn't installed in this worktree, and the change doesn't touch it |
