import { $, $$, esc, fmt, store } from "./util.js";
import { state, on, emit, admissionsFor, matchesPhase, outsideIntake, perIntake, takesBothIntakes, INTAKES, intakeLabels, schoolNation, isFaithSchool, homeNation, laForDistrict, loadLaIndex, ensureLas, laName } from "./state.js";
import { chanceModel, chanceAt, basisText, percentage, limits, countedGroups, groupsForBand, latestYear, usableYear, datesAdvice, RULE_CAVEATS } from "./admissions.js";
import { renderTimeline } from "./timeline.js";

/* ================================================================== */
/* Pure maths — DOM-free, unit-tested in planner.test.mjs              */
/* ================================================================== */

/** Sibling priority comes before distance in admissions rules, so treat it as near-certain. */
export const SIBLING_CHANCE = 0.95;

// A band selected for one school need not exist at the next.
function publishedBand(rec, band) {
  if (!band || band === "unsure") return null;
  const letter = String(band).replace(/^Band /, "");
  for (const y of Object.values(rec?.years || {})) {
    if (y.allocation === "random_by_zone" || RULE_CAVEATS[y.allocation] || y.non_preference_offers > 0) continue;
    if (groupsForBand(rec, y, letter).some((g) => limits(y)[g] != null)) return letter;
  }
  return null;
}

export function modelForBand(rec, band) {
  return chanceModel(rec, publishedBand(rec, band));
}

/**
 * Scale a distance model for demand: delta is a fraction in [-0.2, 0.2].
 * More applicants means the same places run out sooner, so finite cut-offs shrink
 * by sqrt(1/(1+delta)) — the geometric scaling of how far a fixed number of offers reaches.
 */
export function scaleModelForDemand(model, delta) {
  if (!model || model.kind !== "distance" || !delta) return model;
  const f = Math.sqrt(1 / (1 + delta));
  return {
    ...model,
    reach: model.reach * f,
    points: model.points.map((p) => ({ ...p, cutoff: Number.isFinite(p.cutoff) ? p.cutoff * f : p.cutoff })),
  };
}

/**
 * Equal-preferences outcome simulation: councils offer your highest-ranked school that can
 * offer a place, so P(offer at school i) = c[i] * product over j<i of (1 - c[j]).
 * An unknown chance leaves that offer, all lower preferences and the chance of no offer unknown.
 */
export function combineOutcomes(chances) {
  let miss = 1;
  const probs = chances.map((p) => {
    if (p == null || miss == null) {
      miss = null;
      return null;
    }
    const out = probability(p * miss);
    miss = probability(miss * (1 - p));
    return out;
  });
  return { probs, none: miss };
}

// Remove floating-point residue from sums of weighted samples.
function probability(p) {
  return p < 1e-12 ? 0 : p > 1 - 1e-12 ? 1 : p;
}

/** A probability said out loud: 0.5 → "about 5 in 10". */
export function friendlyOdds(p) {
  if (p == null) return "hard to say";
  if (p > 0.9) return "more than 9 in 10";
  if (p < 0.1) return "less than 1 in 10";
  return `about ${Math.round(p * 10)} in 10`;
}

/* ================================================================== */
/* Plan state                                                          */
/* ================================================================== */

const MAX_PLAN = 6;

let plan = [];
let planLa = {};
let planNames = {};
let whatIf = {};
let inMemory = false;

// Storage events can still be queued when a parent edits the plan in another tab.
// If a write failed, keep this tab's edits until storage changes again.
function readPlan() {
  if (inMemory) return false;
  const previous = plan;
  const saved = store.get("plan", []);
  plan = Array.isArray(saved) ? saved.map(Number).filter(Number.isFinite) : [];
  planNames = store.get("planNames", {}) || {};
  planLa = store.get("planLa", {}) || {};
  const { band = "unsure", demand = 0, siblings = {} } = store.get("planWhatIf", {}) || {};
  whatIf = { band, demand, siblings };
  return previous.length !== plan.length || previous.some((urn, i) => plan[i] !== urn);
}
readPlan();

function savePlan() {
  for (const urn of plan) planNames[urn] = state.byUrn.get(urn)?.name || planNames[urn];
  // All of it each time, so that what failed to save before is saved with the next edit.
  inMemory = !store.set("planLa", planLa) || !store.set("planNames", planNames) || !store.set("planWhatIf", whatIf) || !store.set("plan", plan);
}

/** Add a school to the plan (max 6). Records its council so it can be reloaded after a refresh. */
export function addToPlan(urn) {
  readPlan();
  const key = Number(urn);
  if (!Number.isFinite(key) || plan.includes(key) || plan.length >= MAX_PLAN) return false;
  plan.push(key);
  const la = state.byUrn.get(key)?._la;
  if (la) planLa[key] = la;
  savePlan();
  emit("plan", plan);
  return true;
}

function removeFromPlan(urn) {
  readPlan();
  const i = plan.indexOf(Number(urn));
  if (i < 0) return;
  plan.splice(i, 1);
  delete planLa[urn];
  delete planNames[urn];
  delete whatIf.siblings[urn];
  savePlan();
  emit("plan", plan);
}

function moveInPlan(urn, dir) {
  readPlan();
  const i = plan.indexOf(Number(urn));
  const j = i + dir;
  if (i < 0 || j < 0 || j >= plan.length) return;
  [plan[i], plan[j]] = [plan[j], plan[i]];
  savePlan();
  emit("plan", plan);
}

/** For shortlist.js's "Add to my plan" button: is this school already ranked, and is the plan full? */
export const isInPlan = (urn) => plan.includes(Number(urn));
export const planFull = () => plan.length >= MAX_PLAN;

/* ================================================================== */
/* Chances with the what-if scenarios applied                          */
/* ================================================================== */

const postcodePrompt = "Search a postcode to see your chances.";
const noFigures = "No distance figures for this intake";
const faithOnly = "Figures only for its faith places";
const siblingCounted = "our assumption: the council's table counts siblings who got a place, not any who were refused.";
const siblingRule = "We can't say how much a sibling helps here; the school's policy does.";
const siblingAssumed = "if siblings come first here, as at most schools. Check the school's policy.";
const siblingFaith = "At a faith school a sibling's place can depend on faith. The school's policy says how.";
const siblingNoFigures = "No distance figures here. Siblings usually come early in the order; the school's policy says how.";
const loadFailed = "This school couldn't be loaded";

/** A band chosen above that this school has no group for changes nothing here, so say so. */
function bandNote(rec) {
  if (whatIf.band === "unsure" || publishedBand(rec, whatIf.band)) return "";
  return countedGroups(rec, rec.years[latestYear(rec)]).length > 1 ? `counting all its groups, as none is called Band ${whatIf.band}` : "";
}

/** A school's chance for one intake. `own` holds fuller words about what it rests on, for beside the school itself. */
function estimateFor(school, intake) {
  if (school.missing) return { chance: null, reason: school.reason };
  const { group } = school._class;
  if (school._class.independent) return { skipped: true, reason: "Has its own admissions" };
  if (group === "special") return { skipped: true, reason: "Special schools have their own admissions" };
  const phase = intake || group;
  const rec = admissionsFor(school.urn, intake);
  if (outsideIntake(school, phase, rec)) {
    return { skipped: true, reason: `Doesn't take ${INTAKES[phase]}` };
  }
  if (!matchesPhase(school, intake)) return { chance: null, reason: noFigures };
  const model = modelForBand(rec, whatIf.band);
  const year = rec?.years?.[model?.year];
  const sibling = whatIf.siblings[school.urn];
  const priority = ["catchment_then_distance", "random_by_zone"].includes(year?.allocation)
    && year.criteria?.some((c) => /^siblings?$/i.test(c.label));
  // The council's own table lists places for siblings; elsewhere it's an assumption we name.
  const listed = (c) => /^(open: )?(children with )?siblings?( at the school( or paired school)?)?$/i.test(c?.label);
  const rows = sibling && rec?.years?.[latestYear(rec)]?.criteria;
  const published = rows && rows.some(listed);
  const counted = published && rows.some((c) => listed(c) && Number.isFinite(c.total) && c.total > 0);
  const faith = sibling && !published && (isFaithSchool(school) || model?.faith);
  if (faith && model?.kind === "distance") return { chance: null, reason: siblingFaith };
  const scaled = scaleModelForDemand(model, (whatIf.demand || 0) / 100);
  const byDistance = school._dist == null ? null : chanceAt(scaled, school._dist);
  // A sibling never makes a place less likely than the distance alone does.
  if (sibling && (priority || model?.kind === "distance") && !(byDistance > SIBLING_CHANCE)) {
    return { chance: SIBLING_CHANCE, sibling: true, basis: !counted ? siblingAssumed : priority ? siblingCounted : "", own: counted && siblingCounted };
  }
  if (model?.kind === "rule") return { chance: null, reason: model.rule.pill + (sibling ? `. ${siblingRule}` : ""), note: model.rule.note };
  if (model?.kind === "lottery") return { chance: null, reason: `Places by random draw${sibling ? `. ${siblingRule}` : ""}` };
  if (model?.kind !== "distance") return { chance: null, reason: faith ? siblingFaith : sibling ? siblingNoFigures : model?.faithOnly ? faithOnly : noFigures };
  if (byDistance == null) return { chance: null, reason: state.home ? "Distance unavailable" : postcodePrompt };
  const words = (...parts) => [...parts, bandNote(rec)].filter(Boolean).join(", ");
  // About this school's own chance, so not for the list of outcomes, where a lower choice has a smaller one.
  const already = sibling && "by distance alone, already more than we'd give a sibling";
  return { chance: probability(byDistance), basis: words(model.basis), own: words(already, basisText(model)) };
}

const inEngland = (school) => schoolNation(school) === "England";

function chanceHtml(school) {
  if (schoolNation(school) === "Scotland") {
    const labels = intakeLabels(school);
    const phases = Object.keys(labels).filter((phase) => !outsideIntake(school, phase));
    return `<span class="muted">${phases.map((phase) => labels[phase] + " · ").join("")}No estimate</span>`;
  }
  if (!inEngland(school)) return '<span class="muted">No estimate</span>';
  const pill = ({ chance, sibling, reason, note, basis, own }) => {
    if (chance != null) return chancePill(chance, sibling) + (own || basis ? ` <span class="small muted">${own || basis}</span>` : "");
    const title = note ? ` title="${esc(note)}"` : "";
    return `<span class="muted"${title}>${reason}</span>`;
  };
  const estimates = Object.keys(INTAKES).map((phase) => ({ phase, ...estimateFor(school, phase) }));
  const applicable = estimates.filter((estimate) => !estimate.skipped);
  if (applicable.length === 1) return pill(applicable[0]);
  if (!applicable.length) return [...new Set(estimates.map(pill))].join(" · ");
  return applicable.map((estimate) =>
    `<div><span class="small muted">${INTAKES[estimate.phase]}</span> ${pill(estimate)}</div>`).join("");
}

/** Single-intake choices identify the application. Mixed plans use the same ranks for both intakes. */
export function planIntakes(schools) {
  if (!schools.length) return [undefined];
  const phases = Object.keys(INTAKES);
  const singles = schools.filter((s) => !takesBothIntakes(s));
  const named = phases.filter((phase) => singles.some((s) => matchesPhase(s, phase)));
  if (singles.length < schools.length) return named.length ? named : phases;
  if (named.length === 1 && schools.every((s) => matchesPhase(s, named[0]))) return [undefined];
  return named.length ? named : phases;
}

function latestCutoffText(rec) {
  const yr = usableYear(rec);
  if (!yr) return "–";
  const y = rec.years[yr];
  if (y.non_preference_offers > 0) return `all offered (${yr})`;
  const vals = groupsForBand(rec, y, publishedBand(rec, whatIf.band)).map((g) => limits(y)[g]).filter((v) => v != null);
  if (!vals.length) return "–";
  if (vals.every((v) => !Number.isFinite(v))) return `all offered (${yr})`;
  const finite = vals.filter(Number.isFinite);
  const text = finite.length > 1 ? `${Math.min(...finite).toFixed(2)}–${Math.max(...finite).toFixed(2)} mi` : `${finite[0].toFixed(2)} mi`;
  return `${text}${finite.length < vals.length ? ", all offered in some bands" : ""} (${yr})`;
}

/** Green, amber or neutral only — never red for a child's chances. */
function chancePill(chance, sibling) {
  const color = chance >= 0.6 ? "--good" : chance >= 0.25 ? "--warning" : "--neutral";
  const pct = percentage(chance, 0);
  return `<span class="pill" style="--dot: var(${color})" title="${sibling ? "Siblings are usually offered before distance is considered." : "Estimated from past offer-day cut-offs, with your what-if choices applied."}">${pct}${sibling ? " · sibling" : ""}</span>`;
}

/* ================================================================== */
/* Rendering                                                           */
/* ================================================================== */

const ordinal = (i) => ["1st", "2nd", "3rd", "4th", "5th", "6th"][i] || `${i + 1}th`;
const SEG_COLORS = ["--seq-6", "--seq-5", "--seq-4", "--seq-3", "--seq-2", "--seq-1"];

let selectSchoolFn = null;
let planView = null;

const retries = new Set();
const loading = new Map();
const requestKey = (code) => state.laByCode.has(code) ? code : "index";

// Only the plan offers a retry after ten seconds. The original request can still finish.
function loadPlanSchools(retryCode) {
  const retry = retryCode && requestKey(retryCode);
  const pending = new Set();
  for (const code of plan.map(councilFor)) {
    if (!code) continue;
    const key = requestKey(code);
    const data = state.laData.get(code);
    const waiting = key === "index" ? !state.laIndexLoaded : !data || data.status === "retrying";
    if (waiting) pending.add(key);
  }
  if (retry) pending.add(retry);
  for (const [key, timer] of loading) {
    if (pending.has(key) && key !== retry) continue;
    clearTimeout(timer);
    loading.delete(key);
  }
  for (const key of pending) {
    if (loading.has(key)) continue;
    if (key !== "index") ensureLas([key], { retry: key === retry });
    else if (retry === key) loadLaIndex({ retry: true });
    loading.set(key, setTimeout(() => {
      loading.set(key, null);
      if (!planView.hidden) renderPlan();
    }, 10000));
  }
}

function councilFor(urn) {
  return String(state.byUrn.get(urn)?._la || planLa[urn] || "");
}

function planSchools() {
  return plan.map((urn) => {
    const code = councilFor(urn);
    const school = state.byUrn.get(urn);
    const data = state.laData.get(code);
    if (school && !["failed", "retrying"].includes(data?.status)) return school;
    const missing = { urn, _la: code, nation: school?.nation, missing: true, name: school?.name || planNames[urn] };
    if (code && loading.get(requestKey(code)) === null) {
      return { ...missing, retryable: true, reason: "This is taking longer than usual" };
    }
    const pending = code && loading.has(requestKey(code));
    const retryable = !pending && code && (data ? data.status === "failed" : state.laIndexFailed);
    let reason = pending ? "Loading…" : loadFailed;
    if (data && !pending && !retryable) {
      reason = missing.name ? "is no longer in the register under this number" : "This school is no longer in the register under its number";
    }
    return { ...missing, pending, retryable, reason };
  });
}

function missingRow({ urn, name, retryable, reason }, rank) {
  const retry = retryable ? `. <button class="plan-retry chip" data-urn="${urn}">Try again</button>` : "";
  return `<li class="plan-row" data-urn="${urn}" tabindex="-1">
    <span class="rank">${rank + 1}</span>
    <span class="muted">${name ? esc(name) + (retryable ? " — " : " ") : ""}${reason}${retry}</span>
    <button class="plan-remove" data-urn="${urn}" aria-label="Remove your ${ordinal(rank)} choice from the plan">✕</button>
  </li>`;
}

function compareHtml(loaded) {
  return `<div style="overflow-x:auto"><table class="plan-compare">
    <thead><tr><th></th>${loaded.map((s) => `<th><button class="plan-name" data-select="${s.urn}">${esc(s.name)}</button></th>`).join("")}</tr></thead>
    <tbody>
      <tr><th>Distance</th>${loaded.map((s) => `<td>${s._dist != null ? fmt.mi(s._dist) : "–"}</td>`).join("")}</tr>
      <tr><th>Ofsted</th>${loaded.map((s) => `<td>${esc(s._ofsted || "–")}</td>`).join("")}</tr>
      <tr><th>Estimated chance</th>${loaded.map((s) => `<td>${chanceHtml(s)}</td>`).join("")}</tr>
      <tr><th>Latest cut-off</th>${loaded.map((s) => `<td>${perIntake(s, latestCutoffText) || "–"}</td>`).join("")}</tr>
    </tbody>
  </table></div>`;
}

function offerBar(segments, partial) {
  return `<div class="plan-bar" role="img" aria-label="Estimated chances on offer day${partial ? " (part can't be estimated)" : ""}">
    ${segments.map(({ label, p, school, unknown }, i) => {
      const title = unknown ? label : `${esc(label)}: ${percentage(p, 1)}`;
      const text = !unknown && p >= 0.08 ? percentage(p, 0) : "";
      return `<span class="plan-seg" style="width:${p * 100}%;background:var(${school ? SEG_COLORS[i] : "--neutral"})" title="${title}">${text}</span>`;
    }).join("")}
  </div>${partial ? `<p class="note">The part in grey can't be estimated.</p>` : ""}`;
}

export function outcomeHtml(schools, intake) {
  // Keep the original rank for display, even when this intake skips a school.
  const rows = schools.flatMap((school, rank) => inEngland(school) ? [{
    school, rank, ...estimateFor(school, intake),
    label: `your ${ordinal(rank)} choice${school.name ? `, ${school.name}` : ""}`,
  }] : []);
  const choices = rows.filter((row) => !row.skipped);
  const { probs, none } = combineOutcomes(choices.map((row) => row.chance));
  const unknown = { choices, probs, pctSum: null, none: null, bestIdx: null, noneMostLikely: null };
  if (!rows.length) return { ...unknown, html: "" };
  if (choices[0]?.school.pending) return { ...unknown, html: '<p class="note">Loading…</p>' };
  if (rows.every((row) => row.reason === postcodePrompt)) {
    return { ...unknown, html: `<p class="note">${postcodePrompt}</p>` };
  }

  choices.forEach((row, i) => { row.p = probs[i]; });
  const blocker = choices.find((row) => row.p == null);
  const complete = !blocker && choices.length > 0;
  const outcomes = complete ? [...rows, { label: "none of these", p: none }] : rows;
  const together = none > 0 && choices.filter((row) => row.chance > 0).length > 1
    ? " We count each school's chance on its own. Schools near each other can fill up in the same year, so the real chance of none can be higher." : "";
  const list = `<ul class="plan-outcome-list">
    ${outcomes.map((row) => {
      const label = esc(row.label);
      if (row.skipped) return `<li>${label} — ${row.reason}</li>`;
      if (row.p != null) return `<li><strong>${percentage(row.p, 1)}</strong> — ${label} (${friendlyOdds(row.p)})${row.basis ? ` ${row.basis}` : ""}${row.school ? "" : ` <span class="muted">— the council then usually offers the nearest school with space, and waiting lists and appeals begin.${together}</span>`}</li>`;
      const name = blocker.school.name ? ` (${esc(blocker.school.name)})` : "";
      const reason = row === blocker ? row.reason
        : `Depends on your ${ordinal(blocker.rank)} choice${name}, which we can't estimate.`;
      return `<li><strong>Not known</strong> — ${label} — ${reason}</li>`;
    }).join("")}
  </ul>`;

  const segments = outcomes.filter((row) => row.p != null);
  const remaining = probability(1 - segments.reduce((sum, row) => sum + row.p, 0));
  if (!segments.length) {
    const note = intake && choices.length && choices.every((row) => [noFigures, siblingNoFigures].includes(row.reason))
      ? `<p class="note">We don't have ${INTAKES[intake]} figures for any school in your plan, so we can't estimate offer day.</p>` : "";
    return { ...unknown, html: note + list };
  }
  if (!complete && remaining > 0) segments.push({ label: "can't be estimated", p: remaining, unknown: true });
  const bar = offerBar(segments, !complete && remaining > 0);
  // Even with an unknown preference, a majority cannot be overtaken.
  const bestIdx = probs.reduce((best, p, i) => (p > probs[best] ? i : best), 0);
  if (!complete && probs[bestIdx] <= 0.5) return { ...unknown, html: bar + list };
  const noneMostLikely = complete && none > 0 && none >= Math.max(...probs);
  const mostLikely = noneMostLikely
    ? `Right now the single most likely outcome is <strong>none of these on offer day</strong>.`
    : `Most likely: <strong>${esc(choices[bestIdx].label)}</strong> (${friendlyOdds(probs[bestIdx])}).`;
  const html = `${bar}<p class="plan-most-likely">${mostLikely}</p>${list}`;
  const pctSum = complete ? segments.reduce((sum, row) => sum + row.p * 100, 0) : null;
  return { html, choices, pctSum, probs, none, bestIdx, noneMostLikely };
}

// A redraw can replace controls while an event is queued, or keep the same button.
function bindPlan(selector, event, action, root = planView) {
  $$(selector, root).forEach((control) => {
    control[`on${event}`] = () => {
      if (!planView.hidden && control.isConnected) action(control);
    };
  });
}

const savedNote = () => (inMemory
  ? "This browser isn't saving your changes, so they will be gone when you close or reload this page. Its storage may be full or switched off."
  : "Everything is saved in this browser only.");

/** Whether councils share out this school's places on offer day: not special schools, nurseries, sixth forms or fee-paying ones. */
const onCouncilForm = ({ _class }) => !_class.independent && !["special", "nursery", "post16"].includes(_class.group);

/** Re-render only the scenario-dependent sections (so the demand slider survives its own input event). */
function renderDynamic(schools) {
  const loaded = schools.filter((s) => !s.missing);
  const outs = planIntakes(loaded.filter(inEngland)).map((intake) => ({ intake, ...outcomeHtml(schools, intake) }));
  const titled = (intake, html) => (intake && html ? `<h4 class="tl-phase">If you're applying for ${INTAKES[intake]}</h4>${html}` : html);
  const outcome = $("#plan-outcome", planView);
  outcome.innerHTML = outs.map((o) => titled(o.intake, o.html)).join("");
  if (outs[0]?.pctSum != null) outcome.setAttribute("data-pct-sum", outs[0].pctSum.toFixed(1));
  else outcome.removeAttribute("data-pct-sum");
  $("#plan-compare-wrap", planView).innerHTML = loaded.length ? compareHtml(loaded) : "";
  $("#plan-saved", planView).textContent = savedNote();
  // Each intake has its own offer day, so a favourite is named only beside its own.
  const planNote = {};
  for (const o of outs.filter(({ bestIdx, noneMostLikely }) => bestIdx != null && !noneMostLikely)) {
    const phase = o.intake || Object.keys(INTAKES).find((p) => o.choices.every(({ school }) => school.missing || matchesPhase(school, p)));
    planNote[phase] = { offer: `Most likely: ${o.choices[o.bestIdx].label}.` };
  }
  const timeline = $("#plan-timeline", planView);
  if (timeline) renderTimeline(timeline, { planNote });
  bindPlan("[data-select]", "click", (b) => selectSchoolFn?.(Number(b.dataset.select)));
}

function renderPlan(retryUrn) {
  if (!planView) return;
  $("#plan-count").textContent = plan.length || "";

  const search = $("#plan-search", planView);
  const query = search?.value || "";
  const focused = search && document.activeElement === search;
  const focusUrn = retryUrn || Number(document.activeElement?.dataset?.urn);
  loadPlanSchools(retryUrn && councilFor(retryUrn));
  const schools = planSchools();
  const loaded = schools.filter((s) => !s.missing);
  const home = state.home;
  const english = loaded.filter(inEngland);
  const showAdvice = english.some(onCouncilForm);
  // A junior school from seven, say, or a school from thirteen.
  const otherAge = english.length > 0 && english.length === schools.length
    && english.every((s) => onCouncilForm(s) && Object.keys(INTAKES).every((phase) => outsideIntake(s, phase)));
  const livesIn = homeNation(home) || state.livesIn;
  // An empty plan goes by the family's home.
  const nations = new Set(schools.length ? schools.map(schoolNation) : [livesIn || "England"]);
  const ownCouncil = (nation) => (nation === livesIn ? laForDistrict(home?.districtCode)?.name || home?.district : "");
  const localDates = [...nations].filter((nation) => datesAdvice(nation)).map((nation) => `<h3 class="section">${nation}</h3>${datesAdvice(nation, ownCouncil(nation))}`).join("");

  const listHtml = schools.length
    ? `<ol id="plan-list" class="plan-list">
        ${schools.map((s, i) => {
          if (s.missing) return missingRow(s, i);
          const sibling = Boolean(whatIf.siblings[s.urn]);
          return `<li class="plan-row" data-urn="${s.urn}" tabindex="-1">
            <span class="rank">${i + 1}</span>
            <div class="plan-main">
              <button class="plan-name" data-select="${s.urn}">${esc(s.name)}</button>
              <span class="plan-meta">${esc(laName(s._la))}${s._dist != null ? ` · ${fmt.mi(s._dist)}` : ""} <span data-chance="${s.urn}">${chanceHtml(s)}</span></span>
              ${inEngland(s) ? `<label class="plan-sib"><input type="checkbox" class="plan-sibling" data-urn="${s.urn}" ${sibling ? "checked" : ""}> sibling still at this school when your child starts</label>` : ""}
            </div>
            <div class="plan-tools">
              <button class="plan-move" data-urn="${s.urn}" data-dir="-1" ${i === 0 ? "disabled" : ""} aria-label="Move ${esc(s.name)} up">↑</button>
              <button class="plan-move" data-urn="${s.urn}" data-dir="1" ${i === schools.length - 1 ? "disabled" : ""} aria-label="Move ${esc(s.name)} down">↓</button>
              <button class="plan-remove" data-urn="${s.urn}" aria-label="Remove ${esc(s.name)} from the plan">✕</button>
            </div>
          </li>`;
        }).join("")}
      </ol>`
    : `<p class="empty">Your plan is empty. Add schools from your shortlist or search below — up to ${MAX_PLAN}, the usual number of preferences on a London secondary application (primary varies by council).</p>`;

  const shortlistAdds = [...state.shortlist].filter((u) => !plan.includes(u)).map((u) => state.byUrn.get(u)).filter(Boolean);
  const addHtml = `
    ${shortlistAdds.length ? `<div class="chips plan-chips">${shortlistAdds.map((s) => `<button class="chip" data-add="${s.urn}">+ ${esc(s.name)}</button>`).join("")}</div>` : ""}
    <input id="plan-search" type="search" placeholder="Search schools by name to add…" aria-label="Search schools to add to the plan">
    <div id="plan-search-results" class="plan-search-results"></div>
    ${plan.length >= MAX_PLAN ? `<p class="note">Your plan is full at ${MAX_PLAN} schools — the usual London secondary number of preferences. Remove one to add another.</p>` : ""}`;

  const whatIfHtml = !english.length ? "" : `
    <h3 class="section">What if…?</h3>
    <div class="callout" style="--dot: var(--neutral)">Every number here is an estimate from past years, or our own assumption for a sibling — real cut-offs move each year. Use this to feel prepared, not to count certainties.</div>
    <div class="whatif">
      <label>Your child's band from the test
        <select id="plan-band">
          <option value="unsure"${whatIf.band === "unsure" ? " selected" : ""}>Not sure yet</option>
          ${["A", "B", "C", "D", "E"].map((b) => `<option value="${b}"${whatIf.band === b ? " selected" : ""}>Band ${b}</option>`).join("")}
        </select>
      </label>
      <label>Demand compared with last year: <strong id="plan-demand-label">${whatIf.demand > 0 ? "+" : ""}${whatIf.demand || 0}%</strong>
        <input id="plan-demand" type="range" min="-20" max="20" step="1" value="${whatIf.demand || 0}"
          title="If more families apply, the same number of places runs out sooner, so cut-off distances shrink. We scale cut-offs by √(1/(1+change)): +20% demand shortens cut-offs by about 9%, -20% stretches them by about 12%.">
      </label>
      ${home ? `<p class="note plan-dist-note">Distances use your home pin${home.label ? ` (${esc(home.label)})` : ""} — drag the pin on the map to try a different address.</p>` : ""}
    </div>`;

  planView.innerHTML = `
    <h2 class="plan-title">My plan</h2>
    <p class="plan-intro">Pick up to ${MAX_PLAN} schools and put them in the order you'd want them. <span id="plan-saved"></span></p>
    ${listHtml}
    <h3 class="section">Add a school</h3>
    ${addHtml}
    <h3 class="section" id="plan-compare-head"${loaded.length ? "" : " hidden"}>Compare your schools</h3>
    <div id="plan-compare-wrap"></div>
    ${whatIfHtml}
    ${showAdvice ? `<h3 class="section">How offer day is likely to go${localDates ? " in England" : ""}</h3>
    <p>Councils offer you the highest school on your list that can offer a place, so your order matters — always list schools in the order you truly want them.</p>` : english.length ? `<h3 class="section">How to get a place</h3>
    <p>The schools in your plan give out their places in their own way, not through the council's offer day. Ask each school how to apply.${english.some((s) => s._class.group === "special") ? " For a special school, your child usually needs an education, health and care plan that names it." : ""}</p>` : ""}
    <div id="plan-outcome"></div>
    ${showAdvice ? `<h3 class="section">If you don't get it on offer day</h3>
    <p>Places still come up after offer day, some as late as the autumn. We can't give reliable odds for that. Accept the offer you get: it doesn't hurt your waiting-list position.</p>` : ""}
    ${localDates}
    ${nations.has("England") ? `<h3 class="section">What happens when${localDates || !schools.length ? " in England" : ""}</h3>
    ${showAdvice || !schools.length ? "" : `<p>These dates are for Reception and Year 7 places at state schools.</p>`}
    ${otherAge ? `<p>These dates are for Reception and Year 7 places. ${english.length === 1 ? "The school in your plan takes" : "The schools in your plan take"} children in at another age, so ask the school or your council when to apply.</p>` : ""}
    <div id="plan-timeline"></div>` : ""}`;

  renderDynamic(schools);

  bindPlan("[data-add]", "click", (b) => addToPlan(Number(b.dataset.add)));
  bindPlan(".plan-retry", "click", (b) => {
    const urn = Number(b.dataset.urn);
    retries.add(urn);
    $("#plan-status").textContent = "Loading…";
    renderPlan(urn);
  });
  bindPlan(".plan-remove", "click", (b) => removeFromPlan(b.dataset.urn));
  bindPlan(".plan-move", "click", (b) => moveInPlan(b.dataset.urn, Number(b.dataset.dir)));
  bindPlan(".plan-sibling", "change", (c) => {
    readPlan();
    if (!plan.includes(Number(c.dataset.urn))) return renderPlan();
    if (c.checked) whatIf.siblings[c.dataset.urn] = true;
    else delete whatIf.siblings[c.dataset.urn];
    savePlan();
    renderPlan();
  });
  bindPlan("#plan-band", "change", (c) => {
    readPlan();
    whatIf.band = c.value;
    savePlan();
    renderPlan();
  });
  bindPlan("#plan-demand", "input", (c) => {
    const changed = readPlan();
    whatIf.demand = Number(c.value);
    savePlan();
    if (changed) return renderPlan();
    for (const school of english) {
      const cell = $(`[data-chance="${school.urn}"]`, planView);
      if (cell) cell.innerHTML = chanceHtml(school);
    }
    $("#plan-demand-label", planView).textContent = `${whatIf.demand > 0 ? "+" : ""}${whatIf.demand}%`;
    renderDynamic(planSchools());
  });
  bindPlan("#plan-search", "input", (c) => renderSearchResults(c.value));

  const input = $("#plan-search", planView);
  input.value = query;
  if (query) renderSearchResults(query);
  if (focusUrn) $(`.plan-row[data-urn="${focusUrn}"]`, planView)?.focus({ preventScroll: true });
  for (const urn of retries) {
    const school = schools.find((s) => s.urn === urn);
    if (school?.pending) continue;
    retries.delete(urn);
    if (school) $("#plan-status").textContent = school.reason === loadFailed ? loadFailed
      : [school.name, school.reason || "loaded"].filter(Boolean).join(" ");
  }
  if (focused) {
    input.focus({ preventScroll: true });
    input.setSelectionRange(search.selectionStart, search.selectionEnd, search.selectionDirection);
  }
}

function renderSearchResults(query) {
  const box = $("#plan-search-results", planView);
  const q = query.trim().toLowerCase();
  if (q.length < 2) {
    box.innerHTML = "";
    return;
  }
  const matches = state.schools.filter((s) => !plan.includes(s.urn) && s.name.toLowerCase().includes(q)).slice(0, 8);
  box.innerHTML = matches.length
    ? matches.map((s) => `<div class="plan-match"><span>${esc(s.name)} <span class="muted small">${esc(laName(s._la))}${s._dist != null ? ` · ${fmt.mi(s._dist)}` : ""}</span></span><button class="chip" data-add="${s.urn}">Add</button></div>`).join("")
    : `<p class="note">No schools matching “${esc(query.trim())}” are loaded yet — zoom the map or search a postcode nearby first.</p>`;
  bindPlan("[data-add]", "click", (b) => addToPlan(Number(b.dataset.add)), box);
}

/* ================================================================== */
/* Mounting                                                            */
/* ================================================================== */

/**
 * Mount the "My plan" tab and panel. Called once from app.js with the app's selectSchool.
 * Inserts its own stylesheet, tab button (after Shortlist) and view section, and manages
 * showing itself; app.js's showView hides all .view elements, so other tabs keep working.
 */
export function initPlanner({ selectSchool }) {
  selectSchoolFn = selectSchool;

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "css/planner.css";
  document.head.appendChild(link);

  const tab = document.createElement("button");
  tab.setAttribute("role", "tab");
  tab.dataset.view = "plan";
  tab.setAttribute("aria-selected", "false");
  tab.innerHTML = `My plan <span id="plan-count" class="count"></span>`;
  const shortlistTab = $('.tabs [data-view="shortlist"]');
  shortlistTab.after(tab);

  planView = document.createElement("section");
  planView.id = "view-plan";
  planView.className = "view";
  planView.setAttribute("role", "tabpanel");
  planView.hidden = true;
  $("#view-shortlist").after(planView);

  $("#plan-count").textContent = plan.length || "";

  tab.addEventListener("click", () => {
    $$(".view").forEach((v) => { v.hidden = v !== planView; });
    $$(".tabs [data-view]").forEach((b) => b.setAttribute("aria-selected", String(b === tab)));
    renderPlan();
  });

  const refresh = () => {
    $("#plan-count").textContent = plan.length || "";
    if (!planView.hidden) renderPlan();
  };
  on("home", refresh);
  on("laIndex", refresh);
  on("schools", refresh);
  on("shortlist", refresh);
  on("plan", refresh);
  globalThis.window?.addEventListener("storage", ({ key }) => {
    if (key != null && !["plan", "planLa", "planNames", "planWhatIf"].includes(key)) return;
    inMemory = false;
    readPlan();
    emit("plan", plan);
  });

  return { render: renderPlan };
}
