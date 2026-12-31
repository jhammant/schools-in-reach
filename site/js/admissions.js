import { $, $$, esc, fmt, cssVar, SERIES } from "./util.js";
import { state, isFaithSchool, isSelectiveSchool, hasAdmissionsData, laName } from "./state.js";
import { elevenPlusNote } from "./eleven_plus.js";
import { offerDay } from "./deadlines.js";

const localDates = {
  Scotland: { text: "Scotland works differently. Children usually get a place at their catchment school, and parents make a placing request for another one. The council gives the dates.", finder: "https://www.mygov.scot/contact-local-council" },
  Wales: { text: "Wales has its own dates. The council gives them.", finder: "https://www.gov.wales/find-your-local-authority" },
  "Northern Ireland": { text: "Northern Ireland has its own dates and its own transfer from primary school. The Education Authority gives them." },
};

/** One paragraph per nation, shared by My plan and Help me. `council` is the family's own, where we know it. */
export function datesAdvice(nation, council = "") {
  if (!Object.hasOwn(localDates, nation)) return "";
  const { text, finder } = localDates[nation];
  const link = finder ? ` ${council ? `Yours is ${esc(council)}: ` : ""}<a href="${finder}" target="_blank" rel="noopener">${council ? "find its website" : "Find the council's website"}</a>.` : "";
  return `<p>${text}${link}</p>`;
}

const years = (rec) => Object.keys(rec?.years || {}).map(Number).sort((a, b) => a - b);
export const latestYear = (rec) => years(rec).at(-1);

export function groupsOf(y) {
  if (Array.isArray(y.groups) && y.groups.length) return y.groups;
  if (y.max_distance && typeof y.max_distance === "object") return Object.keys(y.max_distance);
  return ["All"];
}

/** Normalise primary (single number) and secondary (per group) year records to { group: miles|null }. */
export function distances(y) {
  if (y.max_distance == null || typeof y.max_distance === "number") return { All: y.max_distance ?? null };
  return y.max_distance;
}

export function allOffered(y) {
  if (Array.isArray(y.all_offered)) return y.all_offered;
  return y.all_offered ? groupsOf(y) : [];
}

// Some councils call the places given on distance "Any Other Applicant".
const OTHERS = /^((any|all) )?other (applicants?|children)$|\(other applicants\)$/i;

function distanceOffers(y, group) {
  const rows = y.criteria || [];
  const row = rows.find((c) => /distance/i.test(c.label) && !/maximum/i.test(c.label)) || rows.find((c) => OTHERS.test(c.label));
  if (!row) return null;
  if (group === "All") return row.total ?? null;
  return row.counts?.[group] ?? null;
}

/** How far each group's places reached in a year: miles, Infinity where everyone got a place, null with no figure. */
export function limits(y) {
  const open = allOffered(y);
  const miles = distances(y);
  return Object.fromEntries(groupsOf(y).map((g) =>
    [g, y.non_preference_offers > 0 || open.includes(g) || miles[g] > ABSURD_MILES ? Infinity : miles[g] ?? null]));
}

/** Years in words, naming only the ones given: "2024 and 2026", "2020 and 2022 to 2025". */
export function yearsText(list) {
  const runs = [];
  for (const y of [...new Set(list)].sort((a, b) => a - b)) {
    if (runs.at(-1)?.at(-1) === y - 1) runs.at(-1).push(y);
    else runs.push([y]);
  }
  const parts = runs.flatMap((run) => (run.length > 2 ? `${run[0]} to ${run.at(-1)}` : run));
  return parts.length < 2 ? String(parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/* ---------- chance model ---------- */

// Each older year counts this much as the year after it, so recent intakes dominate.
export const RECENCY = 0.75;
// The map draws no further than this. A longer distance is still a real limit unless the record
// says that everyone was offered a place, or it can't be a distance to a school (350 mi).
const OPEN_BAND_MILES = 3;
const ABSURD_MILES = 50;
export const CHANCE_CLASSES = [
  { min: 0.8, label: "80–100%", color: "--chance-1" },
  { min: 0.6, label: "60–80%", color: "--chance-2" },
  { min: 0.4, label: "40–60%", color: "--chance-3" },
  { min: 0.2, label: "20–40%", color: "--chance-4" },
  { min: 0.05, label: "5–20%", color: "--chance-5" },
];

/**
 * Offer-day chance of a place on distance, as a function of distance from the school.
 * Every published band cut-off since the first year is a weighted sample: bands count equally
 * (a child's band isn't known in advance) and recent years count more. Siblings, faith and
 * waiting lists are ignored.
 */
// Admission rules where a straight-line distance from the school doesn't decide places on its own.
export const RULE_CAVEATS = {
  selective: { pill: "Selective school (entrance test)", note: "This school selects children with an entrance test, and distance only counts among those who pass. A distance alone can't predict your chances here, so we don't show one. Ask the school how its test works and when to register." },
  nodal_point: { pill: "Distance from a fixed point", note: "This school measures distance from a nodal point (a fixed spot the council chooses) rather than the school gate, so our straight-line distances won't match the council's and we can't estimate a chance. The council's admissions booklet shows where that point is." },
  catchment_then_distance: { pill: "Catchment area applies", note: "This school gives priority to children who live in its catchment area (the neighbourhood it mainly serves). Distance then decides within each group, so your chances outside the catchment are lower than these figures suggest. Check the council's catchment map to see which side of the line you're on." },
};

// Some church schools publish places for faith families and places open to everyone. Only the
// second kind says anything about a family whose faith we don't know.
const NON_FAITH = /non[- ]?(catholic|faith|church)/gi;
const isFaithGroup = (g) => /faith|church|christian|c ?of ?e\b|anglican|catholic|methodist|baptist|orthodox|parish|deaner(y|ies)|jewish|muslim|islam|hindu|sikh|foundation/i.test(String(g).replace(NON_FAITH, ""));
const isOpenGroup = (g) => !isFaithGroup(g) && (/\bopen\b|communit/i.test(g) || String(g).search(NON_FAITH) >= 0);
const hasFaithGroup = (rec) => Object.values(rec?.years || {}).some((y) => groupsOf(y).some(isFaithGroup));
const splitByFaith = (rec) => Object.values(rec?.years || {}).some((y) => groupsOf(y).some(isOpenGroup)) && hasFaithGroup(rec);

// "B", "Band B", "Community B" or "Open Places (Band B)".
const bandOf = (g) => g.match(/^(?:Band |Community |Foundation )?([A-E])$|\(Band ([A-E])\)$/)?.slice(1).find(Boolean);

/**
 * The groups that count for a family we know nothing about. A school with faith places counts its open
 * ones, or in a year without them its whole intake and its bands: "With a sibling" is neither, nor is a
 * whole intake in which faith came first, once the open places have been told apart in another year.
 */
export function countedGroups(rec, y) {
  const groups = groupsOf(y);
  if (!hasFaithGroup(rec)) return groups;
  const split = splitByFaith(rec);
  const open = split ? groups.filter(isOpenGroup) : [];
  if (open.length) return open;
  if (split && y.allocation === "faith_then_distance") return [];
  return groups.filter((g) => !isFaithGroup(g) && (g === "All" || bandOf(g)));
}

/** No year has a group that counts, so its faith places are all there is to show. */
const onlyFaithPlaces = (rec) => years(rec).every((yr) => !countedGroups(rec, rec.years[yr]).length);

/** The counted groups, or only those for one band. */
export function groupsForBand(rec, y, band) {
  return countedGroups(rec, y).filter((g) => !band || bandOf(g) === band);
}

export function chanceModel(rec, band = null, today = new Date()) {
  const ys = years(rec);
  if (!ys.length) return null;
  const latest = ys.at(-1);
  if (rec.years[latest].allocation === "random_by_zone") return { kind: "lottery", year: latest };
  const rule = RULE_CAVEATS[rec.years[latest].allocation];
  if (rule) return { kind: "rule", rule, year: latest };
  const points = [];
  ys.forEach((yr) => {
    const y = rec.years[yr];
    if (y.allocation === "random_by_zone" || RULE_CAVEATS[y.allocation]) return;
    const w = RECENCY ** (latest - yr);
    if (y.non_preference_offers > 0) {
      points.push({ yr, cutoff: Infinity, w });
      return;
    }
    const reached = limits(y);
    const cutoffs = groupsForBand(rec, y, band).map((g) => reached[g]).filter((v) => v != null);
    cutoffs.forEach((cutoff) => points.push({ yr, cutoff, w: w / cutoffs.length }));
  });
  if (!points.length) return { kind: "unknown", year: latest, faithOnly: ys.some((yr) => groupsOf(rec.years[yr]).some((g) => isFaithGroup(g) && limits(rec.years[yr])[g] != null)) };
  const total = points.reduce((a, p) => a + p.w, 0);
  const byDistance = [...points].sort((a, b) => b.cutoff - a.cutoff);
  const finite = points.map((p) => p.cutoff).filter(Number.isFinite);
  // How far to draw: a little beyond the furthest real cut-off, so an "everyone offered" band doesn't paint the whole map.
  const near = finite.filter((miles) => miles <= OPEN_BAND_MILES);
  const reach = near.length ? Math.min(OPEN_BAND_MILES, Math.max(...near) * 1.25) : OPEN_BAND_MILES;
  // A chance without a figure from the latest offer day, the school's own or the country's, names the years it rests on.
  const known = [...new Set(points.map((p) => p.yr))];
  const last = known.at(-1);
  const offers = today.getFullYear() - (today < offerDay(rec.phase, today.getFullYear()) ? 1 : 0); // the newest offer day so far
  const from = last === latest && offers - last < 2 ? "" : `from ${yearsText(known)} offers`;
  const split = splitByFaith(rec);
  const basis = [from, split && "for places open to everyone"].filter(Boolean).join(", ");
  return { kind: "distance", points: byDistance, total, reach, basis, open: split, years: known, to: last, faith: rec.years[latest].allocation === "faith_then_distance" };
}

export function percentage(p, digits = 0) {
  return p > 0.99 ? "99%+" : p < 0.01 ? "under 1%" : `${(p * 100).toFixed(digits)}%`;
}

/** What a chance rests on, in words: also when that is one year's offers only. Empty when there is nothing to add. */
export function basisText({ basis, years }) {
  return [basis, years.length === 1 && !basis.startsWith("from") && `from ${yearsText(years)} offers only`].filter(Boolean).join(", ");
}

export function chanceAt(model, miles) {
  if (model?.kind !== "distance") return null;
  let hit = 0;
  for (const p of model.points) {
    if (p.cutoff >= miles) hit += p.w;
    else break;
  }
  return hit / model.total;
}

/** Furthest distance at which the chance is still at least `p` (Infinity if it never drops that low). */
export function radiusForChance(model, p) {
  let acc = 0;
  for (const pt of model.points) {
    acc += pt.w;
    if (acc / model.total >= p - 1e-9) return pt.cutoff;
  }
  return 0;
}

export const chanceClass = (c) => CHANCE_CLASSES.find((k) => c >= k.min) || null;

export const STATUS_COLOR = { in: "--good", spare: "--good", all: "--good", some: "--warning", out: "--neutral", lottery: "--neutral", unknown: "--neutral" };

/** The newest year that says something: a year without a figure doesn't undo the one before it. */
export function usableYear(rec) {
  const latest = latestYear(rec);
  if (!latest || rec.years[latest].allocation === "random_by_zone") return latest;
  const said = (yr) => rec.years[yr].allocation !== "random_by_zone" && (rec.years[yr].non_preference_offers > 0 || countedGroups(rec, rec.years[yr]).some((g) => limits(rec.years[yr])[g] != null));
  return years(rec).findLast(said) || latest;
}

/** How a school's latest published cut-offs compare with a home distance. */
export function reachStatus(rec, dist) {
  const year = usableYear(rec);
  if (!year) return null;
  const y = rec.years[year];
  if (y.allocation === "random_by_zone") return { status: "lottery", year, label: `Places by random draw (${year})` };
  if (y.non_preference_offers > 0) return { status: "spare", year, label: `Room for all in ${year}` };
  const reached = limits(y);
  const groups = countedGroups(rec, y).filter((g) => reached[g] != null);
  if (!groups.length) return { status: "unknown", year, label: `No distance figures published${groupsOf(y).some(isFaithGroup) ? " for places open to everyone" : ""} (${year})` };
  if (dist == null) {
    const vals = groups.map((g) => reached[g]).filter(Number.isFinite);
    const range = vals.length ? `${Math.min(...vals).toFixed(2)}–${Math.max(...vals).toFixed(2)} mi` : "everyone";
    return { status: "unknown", year, label: vals.length ? `${year}: places reached ${vals.length > 1 ? range : range.split("–")[0]}${vals.length < groups.length ? ", and everyone in some bands" : ""}` : `${year}: room for all` };
  }
  const hits = groups.filter((g) => reached[g] >= dist).length;
  const bandWord = groups.length === 1 ? "" : " bands";
  if (hits === groups.length) return { status: "in", year, hits, total: groups.length, label: groups.length === 1 ? `In reach in ${year}` : `In reach, every${bandWord.slice(0, -1)} (${year})` };
  if (hits > 0) return { status: "some", year, hits, total: groups.length, label: `In reach, ${hits} of ${groups.length}${bandWord} (${year})` };
  return { status: "out", year, hits, total: groups.length, label: `Places stopped closer in ${year}` };
}

export function reachPill(rec, dist, school = null) {
  const r = rec && reachStatus(rec, dist);
  if (!r) return "";
  const ruled = chanceModel(rec);
  if (ruled?.kind === "rule") return `<span class="pill" style="--dot: var(--neutral)" title="${esc(ruled.rule.note)}">${esc(ruled.rule.pill)}</span>`;
  if (dist != null && r.status !== "lottery") {
    const model = chanceModel(rec);
    const c = chanceAt(model, dist);
    if (c != null) {
      const status = c >= 0.6 ? "--good" : c >= 0.2 ? "--warning" : "--neutral";
      const word = c >= 0.6 ? "Good chance" : c >= 0.2 ? "Worth a try" : "Long shot";
      const pct = percentage(c) + (model.basis ? ` ${esc(model.basis)}` : "");
      const faith = school && isFaithSchool(school);
      return `<span class="pill" style="--dot: var(${faith ? "--neutral" : status})" title="${esc(`${r.label}. An estimate from how far places reached in ${yearsText(model.years)}.${faith ? " Faith criteria usually come before distance at this school." : ""}`)}">${word} · ${pct}${faith ? " · faith school" : ""}</span>`;
    }
  }
  return `<span class="pill" style="--dot: var(${STATUS_COLOR[r.status]})">${esc(r.label)}</span>`;
}

/* ---------- detail tab ---------- */

export function councilNotice(code) {
  const data = state.laData.get(code);
  if (data?.status === "retrying") return `<span data-retry-la="${esc(code)}">Loading…</span>`;
  if (data?.status === "failed") {
    return `We couldn't load the figures. <button class="chip" data-retry-la="${esc(code)}">Try again</button>`;
  }
  return data?.admissions ? "" : `We haven't added ${esc(laName(code))} council's admissions cut-offs yet, so chances aren't shown for its schools.`;
}

export function renderAdmissions(root, school, rec, mapApi, sources) {
  if (!rec) {
    mapApi.clearRings();
    if (["failed", "retrying"].includes(state.laData.get(school._la)?.status)) {
      root.innerHTML = `<div class="callout">${councilNotice(school._la)}</div>`;
      return;
    }
    const { group, independent } = school._class;
    const council = laName(school._la);
    let msg = "We don't have admissions figures for this school yet.";
    if (independent) msg = "This is an independent school, so it sets its own admissions — entrance assessments, interviews and fees — and there's no council distance figure to show.";
    else if (!hasAdmissionsData(school)) msg = `We haven't added ${council} council's admissions figures yet. We're working through councils one at a time, starting with London.`;
    else if (["primary", "secondary", "allthrough"].includes(group)) msg = `This school isn't in the figures we have for ${council}. That doesn't tell us whether it had room for everyone: ask the school or the council.`;
    root.innerHTML = `${isSelectiveSchool(school) ? elevenPlusNote(school, council) : ""}<div class="callout">${esc(msg)}</div>`;
    return;
  }

  const ys = years(rec);
  const ui = { year: ys.at(-1), group: "all" };
  const home = state.home;
  const dist = school._dist;
  const model = chanceModel(rec);

  const faithOnly = onlyFaithPlaces(rec);
  const notOpen = faithOnly ? [] : ys.filter((yr) => !countedGroups(rec, rec.years[yr]).length); // left out of the chart until chosen

  const chooseYear = (yr) => {
    ui.year = yr;
    if (!groupsOf(rec.years[yr]).includes(ui.group)) ui.group = "all";
    draw();
  };
  const draw = () => {
    const y = rec.years[ui.year];
    const groups = groupsOf(y);
    const dists = distances(y);
    const offeredAll = allOffered(y);
    const reached = limits(y);
    const counted = countedGroups(rec, y);
    const openOnly = counted.length < groups.length; // the rest are places for families of a faith
    const colorOf = (g) => cssVar(SERIES[groups.indexOf(g) % SERIES.length]);
    const shown = ui.group === "all" ? (faithOnly ? groups : counted) : [ui.group];
    const siblings = (y.criteria || []).find((c) => /sibling/i.test(c.label) && !/former|non[- ]faith/i.test(c.label));
    const distRow = distanceOffers(y, "All");
    const limited = counted.map((g) => reached[g]).filter((v) => v != null);
    const spare = counted.filter((g) => reached[g] === Infinity);
    const furthest = limited.length ? Math.max(...limited) : null;

    let verdict = model?.kind === "rule" ? `<div class="callout" style="--dot: var(--neutral)"><strong>${esc(model.rule.pill)}.</strong> ${esc(model.rule.note)}</div>` : "";
    const r = reachStatus(rec, dist);
    if (home && dist != null && y.allocation !== "random_by_zone" && model?.kind !== "rule") {
      const hitsAllYears = [];
      const missesAllYears = [];
      let totalAllYears = 0;
      let banded = false;
      ys.forEach((yr) => {
        const yy = rec.years[yr];
        if (yy.allocation === "random_by_zone" || RULE_CAVEATS[yy.allocation]) return;
        const there = countedGroups(rec, yy);
        banded ||= there.length > 1;
        there.forEach((g) => {
          const miles = limits(yy)[g];
          if (miles == null) return;
          totalAllYears += 1;
          const tag = `${yr}${there.length > 1 ? ` ${g}` : ""}`;
          if (miles >= dist) hitsAllYears.push(tag);
          else missesAllYears.push(tag);
        });
      });
      const chance = chanceAt(model, dist);
      const chanceText = chance == null ? "" : `<div class="chance-big">${chance > 0.99 ? "99%+" : chance < 0.01 ? "Under 1%" : `${Math.round(chance * 100)}%`} <span>estimated chance of a place, based on distance${model.basis ? ` ${model.basis}` : ""}</span></div>`;
      verdict = `
        <div class="callout" style="--dot: var(${chance == null ? STATUS_COLOR[r?.status] || "--neutral" : chance >= 0.6 ? "--good" : chance >= 0.2 ? "--warning" : "--neutral"})">
          ${chanceText}
          <strong>You're ${fmt.mi(dist)} away in a straight line.</strong>
          ${furthest == null ? "" : spare.length ? `In ${ui.year}, everyone who applied ${spare.length < limited.length ? `in ${esc(spare.join(", "))} ` : ""}could have a place.${spare.length < limited.length ? ` In the other groups places reached families up to ${fmt.mi(Math.max(...limited.filter(Number.isFinite)), 3)} away.` : ""}` : `In ${ui.year}, places${openOnly ? " open to everyone" : " on distance"} reached families up to ${fmt.mi(furthest, 3)} away.`}
          ${model?.faithOnly ? "The council published distances only for this school's faith places, so we can't say how far places open to everyone reached." : totalAllYears === 0 ? `We have no distance figure for this school in ${ys.length > 1 ? `these ${ys.length} years` : "this year"}. It may have had room for everyone, places may not go by distance, or the figure may simply be missing.` : `Across ${ys.length} year${ys.length > 1 ? "s" : ""} of data, places reached your distance in`} ${totalAllYears === 0 ? "" : `${hitsAllYears.length} of ${totalAllYears} ${banded ? "cases, counting each band in each year separately" : "years"}${hitsAllYears.length && hitsAllYears.length <= 6 ? ` (${esc(hitsAllYears.join(", "))})` : missesAllYears.length && missesAllYears.length <= 6 ? `; in ${esc(missesAllYears.join(", "))} places went to families living closer` : ""}.`}
        </div>`;
    }

    root.innerHTML = `
      ${isSelectiveSchool(school) ? elevenPlusNote(school, laName(school._la)) : ""}
      ${verdict}
      <div class="stats">
        <div class="stat"><b>${fmt.num(y.applications)}</b><span>applied in ${ui.year}</span></div>
        <div class="stat"><b>${fmt.num(y.pan)}</b><span>places available (PAN)</span></div>
        <div class="stat"><b>${y.applications && y.pan ? (y.applications / y.pan).toFixed(1) : "–"}</b><span>applications per place</span></div>
        <div class="stat"><b>${siblings ? fmt.num(siblings.total) : "–"}</b><span>places to siblings</span></div>
        <div class="stat"><b>${fmt.num(distRow)}</b><span>places on distance</span></div>
      </div>

      ${model?.kind === "distance" ? `
      <h3 class="section">Chance of a place: green is good</h3>
      <div class="heat-legend">${CHANCE_CLASSES.map((k) => `<span><i style="background:${cssVar(k.color)}"></i>${k.label}</span>`).join("")}</div>
      <p class="note">The shading on the map shows your estimated chance of a place at each distance from the school. It's worked out from the ${yearsText(model.years)} offer days, with recent years counting more${splitByFaith(rec) ? ". Only the places open to everyone count, not those for families of a faith" : groupsOf(rec.years[model.to]).length > 1 ? " and every band counting equally, since you won't know your child's band in advance" : ""}. It doesn't include siblings${model.faith ? ", faith criteria" : ""} or waiting-list places, so treat it as a guide, not a promise.</p>` : ""}

      <h3 class="section">How far places reached, year by year</h3>
      <div class="chips" data-role="years">${ys.map((yr) => `<button class="chip" data-year="${yr}" aria-pressed="${yr === ui.year}">${yr}</button>`).join("")}</div>
      ${groups.length > 1 || notOpen.includes(ui.year) ? `<div class="chips" data-role="groups"><button class="chip" data-group="all" aria-pressed="${ui.group === "all"}">${faithOnly ? "All its faith places" : openOnly ? "Open to everyone" : "All bands"}</button>${groups.map((g) => `<button class="chip" data-group="${esc(g)}" aria-pressed="${ui.group === g}"><span class="swatch" style="background:${colorOf(g)}"></span>${esc(g)}</button>`).join("")}</div>` : ""}
      ${y.allocation === "random_by_zone" ? `<div class="callout">Places here are decided by a random draw within zones, so there's no distance figure to show.</div>` : `<div class="chart-wrap"><svg class="chart" viewBox="0 0 400 220" role="img" aria-label="Furthest distance offered each year"></svg><div class="tooltip"></div></div>
      <p class="note">Each dot is the furthest family that got a place on distance${ui.group !== "all" && !counted.includes(ui.group) ? ` in the group you chose (${esc(ui.group)})` : faithOnly ? ` among its places for families of a faith (${esc(groups.join(", "))})` : openOnly || notOpen.length ? " among the places open to everyone" : groups.length > 1 ? " in one band (left to right). Bands are the ability groups some schools use so every level is represented" : ""}, as at National Offer Day (the day offers arrive — 1 March for secondary, mid-April for primary, or the next working day). ${home ? "The dashed line is your distance: dots above it reached you." : "Search your postcode to compare with your distance."} Click a year to draw it on the map.${notOpen.length ? ` For ${yearsText(notOpen)} we have no distance for places open to everyone: choose the year above, then its group, to see what was published.` : openOnly && !faithOnly ? " Choose a group above to see its faith places." : ""}</p>`}

      <h3 class="section">Who was offered a place in ${ui.year}</h3>
      <div style="overflow-x:auto">
      <table>
        <thead><tr><th>Priority group</th>${groups.length > 1 ? groups.map((g) => `<th class="num">${esc(g)}</th>`).join("") : ""}<th class="num">Total</th></tr></thead>
        <tbody>
          ${(y.criteria || []).map((c) => `<tr><td>${esc(c.label)}</td>${groups.length > 1 ? groups.map((g) => `<td class="num">${c.counts?.[g] ?? ""}</td>`).join("") : ""}<td class="num">${c.total ?? ""}</td></tr>`).join("")}
          ${y.allocation !== "random_by_zone" ? `<tr><td><strong>Furthest distance (mi)</strong></td>${groups.length > 1 ? groups.map((g) => `<td class="num">${offeredAll.includes(g) ? "all" : dists[g] != null ? dists[g] : ""}</td>`).join("") : ""}<td class="num">${groups.length === 1 ? (offeredAll.length ? "all" : dists[groups[0]] ?? "") : ""}</td></tr>` : ""}
          ${y.non_preference_offers ? `<tr><td>Offered to children who hadn't applied</td>${groups.length > 1 ? groups.map(() => "<td></td>").join("") : ""}<td class="num">${y.non_preference_offers}</td></tr>` : ""}
        </tbody>
      </table>
      </div>
      ${(y.notes || []).length ? `<p class="note">${y.notes.map(admissionsNote).join("<br>")}</p>` : ""}

      ${home && dist != null && model?.kind === "distance" && y.allocation !== "random_by_zone" && !RULE_CAVEATS[y.allocation] ? waitingListHtml(y, counted, reached, dist, ui.year) : ""}

      <p class="note">Source: ${(sources || []).map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a>`).join(", ") || `${esc(laName(school._la))} council`}. ${distanceNote(school)} Distances here are straight lines from ${home?.postcode ? "your postcode centre or the pin you placed" : "the pin"}, so they can differ a little from the council's own measurement.</p>
    `;

    if (y.allocation !== "random_by_zone") drawChart($(".chart-wrap", root), rec, ys, ui, dist, chooseYear);
    $$('[data-role="years"] .chip', root).forEach((b) => b.addEventListener("click", () => chooseYear(Number(b.dataset.year))));
    $$('[data-role="groups"] .chip', root).forEach((b) => b.addEventListener("click", () => { ui.group = b.dataset.group; draw(); }));

    const rings = shown
      .filter((g) => reached[g] != null && reached[g] < 5)
      .map((g) => ({ miles: dists[g], color: colorOf(g), label: `${groups.length > 1 ? `${g} ` : ""}${dists[g].toFixed(2)}` }));
    const heat = model?.kind === "distance" ? heatBands(model) : [];
    if (rings.length || heat.length) mapApi.showRings(school, rings, { home: home && dist != null ? home : null, distance: dist, heat });
    else mapApi.clearRings();
  };

  draw();
}

/** Nested discs for each chance class, largest first: [{ miles, color }]. Open-ended areas are capped for drawing. */
export function heatBands(model, { minChance = 0 } = {}) {
  return [...CHANCE_CLASSES]
    .filter((k) => k.min >= minChance)
    .reverse()
    .map((k) => ({ miles: Math.min(radiusForChance(model, k.min), model.reach), color: cssVar(k.color), label: k.label }))
    .filter((b) => b.miles > 0);
}

// Older bundles have the wrong language in the two-class note from b3_wandsworth.py.
export const LEGACY_BILINGUAL_NOTE = "Belleville Wix Academy runs two parallel admission classes each year (Bilingual German-English immersion, and English).";
const correctedNote = LEGACY_BILINGUAL_NOTE.replace("German", "French");

function admissionsNote(note) {
  return esc(String(note ?? "").replace(LEGACY_BILINGUAL_NOTE, correctedNote));
}

function distanceNote(school) {
  const a = state.laData.get(school._la)?.admissions;
  if (a?.distance_method === "walking_route") return `${laName(school._la)} measures the shortest walking route, which is usually a little longer than a straight line, so real distances may be bigger than these.`;
  if (a?.distance_notes) return esc(a.distance_notes);
  return "Councils usually measure from your home's address point to the school's measuring point.";
}

function waitingListHtml(y, groups, dists, dist, year) {
  const rows = groups
    .filter((g) => dists[g] != null && dists[g] < dist)
    .map((g) => {
      const n = distanceOffers(y, g);
      const r = dists[g];
      if (!n || !r) return null;
      const k = (n * (dist * dist - r * r)) / (r * r);
      if (k > (y.applications ?? Infinity)) return null; // more than ever applied: too far out for this sum
      return { g, r, n, lo: Math.max(1, Math.round(k / 2)), hi: Math.max(1, Math.round(k)) };
    })
    .filter(Boolean);
  if (!rows.length) return "";
  return `
    <h3 class="section">Could the waiting list help?</h3>
    <p class="small">After offer day, places that families turn down go to the next child on the waiting list${groups.length > 1 ? " in the same band" : ""}, in the same priority order. Based on how close together the ${year} distance places were, this is roughly how many places would need to free up for places to reach your distance. The range assumes families further out on the list are between half as dense and just as dense, so the true number could be quite different.</p>
    <table>
      <thead><tr>${groups.length > 1 ? "<th>Band</th>" : ""}<th class="num">Reached (mi)</th><th class="num">Places on distance</th><th class="num">Places needed</th></tr></thead>
      <tbody>${rows.map((x) => `<tr>${groups.length > 1 ? `<td>${esc(x.g)}</td>` : ""}<td class="num">${x.r.toFixed(3)}</td><td class="num">${x.n}</td><td class="num"><strong>${x.lo === x.hi ? x.lo : `${x.lo}–${x.hi}`}</strong></td></tr>`).join("")}</tbody>
    </table>
    <p class="note">This is our estimate, not published data. Most councils don't say how far waiting lists move. A handful of places freeing up in a band is common; dozens is not. It's always worth joining the waiting list — ask the council for your child's position after offer day.</p>`;
}

function drawChart(wrap, rec, ys, ui, dist, onYear) {
  if (!wrap) return;
  const svg = wrap.querySelector("svg");
  const tip = wrap.querySelector(".tooltip");
  const W = 400, H = 220, m = { t: 16, r: 12, b: 26, l: 36 };
  const allVals = [];
  // The groups to draw: those that count for any family, or one of the others alone once it is chosen.
  const others = ui.group !== "all" && !countedGroups(rec, rec.years[ui.year]).includes(ui.group);
  const drawn = (yy) => groupsOf(yy).filter((g) => (others ? g === ui.group : onlyFaithPlaces(rec) || countedGroups(rec, yy).includes(g)));
  ys.forEach((yr) => drawn(rec.years[yr]).forEach((g) => distances(rec.years[yr])[g] != null && allVals.push(distances(rec.years[yr])[g])));
  const sorted = [...allVals].sort((a, b) => a - b);
  const p90 = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 1;
  const yMax = Math.min(5, Math.max(p90 * 1.2, dist ? dist * 1.15 : 0, 0.5));
  const x = (i) => m.l + ((i + 0.5) * (W - m.l - m.r)) / ys.length;
  const y = (v) => m.t + ((yMax - Math.min(v, yMax)) * (H - m.t - m.b)) / yMax;
  const colW = (W - m.l - m.r) / ys.length;
  const surface = cssVar("--surface-1");
  const ticks = niceTicks(yMax);
  let s = "";

  ys.forEach((yr, i) => {
    if (yr === ui.year) s += `<rect x="${x(i) - colW / 2 + 1}" y="${m.t - 8}" width="${colW - 2}" height="${H - m.t - m.b + 8}" rx="4" fill="${cssVar("--surface-2")}"/>`;
  });
  ticks.forEach((v) => {
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="${cssVar("--grid")}"/>`;
    s += `<text x="${m.l - 6}" y="${y(v) + 3}" text-anchor="end">${v.toFixed(v < 1 ? 2 : 1)}</text>`;
  });
  s += `<text x="${m.l - 6}" y="${m.t - 5}" text-anchor="end">mi</text>`;
  if (dist != null && dist <= yMax) {
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(dist)}" y2="${y(dist)}" stroke="${cssVar("--text-primary")}" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    s += `<text x="${W - m.r}" y="${y(dist) - 5}" text-anchor="end" style="fill:${cssVar("--text-primary")};font-weight:600">You ${dist.toFixed(2)} mi</text>`;
  }
  ys.forEach((yr, i) => {
    const yy = rec.years[yr];
    const groups = groupsOf(yy);
    const dd = distances(yy);
    const reached = limits(yy);
    const vals = drawn(yy).map((g) => dd[g]).filter((v) => v != null);
    if (vals.length > 1) s += `<line x1="${x(i)}" x2="${x(i)}" y1="${y(Math.max(...vals))}" y2="${y(Math.min(...vals))}" stroke="${cssVar("--border")}" stroke-width="2"/>`;
    const step = Math.min(5.5, (colW * 0.8) / Math.max(groups.length, 1));
    groups.forEach((g, j) => {
      const v = dd[g];
      if (v == null || !drawn(yy).includes(g)) return;
      const active = ui.group === "all" || ui.group === g;
      const cx = x(i) + (j - (groups.length - 1) / 2) * step;
      const clipped = v > yMax;
      s += `<circle cx="${cx}" cy="${y(v)}" r="4.5" fill="${cssVar(SERIES[j % SERIES.length])}" stroke="${surface}" stroke-width="2" opacity="${active ? 1 : 0.18}"
        data-tip="${esc(`${yr}${groups.length > 1 ? ` · ${g}` : ""}: ${v} mi${clipped ? " (off the scale)" : ""}${reached[g] === Infinity ? " · everyone got a place" : dist != null ? (v >= dist ? " · reached you" : ` · places stopped ${(dist - v).toFixed(2)} mi closer`) : ""}`)}"/>`;
    });
    s += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" style="${yr === ui.year ? `fill:${cssVar("--text-primary")};font-weight:700` : ""}">'${String(yr).slice(2)}</text>`;
    s += `<rect data-year="${yr}" x="${x(i) - colW / 2}" y="0" width="${colW}" height="${H}" fill="transparent" style="cursor:pointer"/>`;
  });
  svg.innerHTML = s;

  svg.onmousemove = (e) => {
    const r = svg.getBoundingClientRect();
    const scale = r.width / W;
    let best = null;
    let bestD = 14;
    svg.querySelectorAll("circle[data-tip]").forEach((c) => {
      const dd = Math.hypot(+c.getAttribute("cx") * scale - (e.clientX - r.left), +c.getAttribute("cy") * scale - (e.clientY - r.top));
      if (dd < bestD) { bestD = dd; best = c; }
    });
    if (!best) { tip.style.display = "none"; return; }
    tip.textContent = best.dataset.tip;
    tip.style.display = "block";
    const wr = wrap.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(e.clientX - wr.left + 12, wr.width - tip.offsetWidth - 4))}px`;
    tip.style.top = `${e.clientY - wr.top - 34}px`;
  };
  svg.onmouseleave = () => { tip.style.display = "none"; };
  svg.onclick = (e) => { const t = e.target.closest("[data-year]"); if (t) onYear(Number(t.dataset.year)); };
}

function niceTicks(max) {
  const step = max <= 0.8 ? 0.2 : max <= 1.6 ? 0.25 : max <= 3 ? 0.5 : 1;
  const out = [];
  for (let v = step; v <= max + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}
