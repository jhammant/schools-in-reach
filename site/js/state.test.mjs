// Which admissions figures a school shows: an all-through school has a Reception record and a Year 7 one.
import assert from "node:assert/strict";
import { state, classify, matchesPhase, admissionsFor } from "./state.js";
import { reachStatus, reachPill, renderAdmissions, LEGACY_BILINGUAL_NOTE } from "./admissions.js";
import { chanceLine, nearbySections } from "./embed-core.js";
import { catchmentFor, setCatchmentPhase } from "./catchments.js";
// Looked up by name, so code without one of these fails the check that needs it instead of failing to load.
import * as admissionsJs from "./admissions.js";
import * as stateJs from "./state.js";
import * as listJs from "./list.js";
import * as plannerJs from "./planner.js";
import * as schoolJs from "./school.js";
import { initMap } from "./map.js";

const { admissionsRecords, perIntake } = stateJs;
const { planIntakes, outcomeHtml } = plannerJs;

let count = 0;
function test(name, run) {
  try { run(); count++; }
  catch (error) { console.error(`FAIL: ${name}`); throw error; }
}

const year = (miles) => ({ years: { 2026: { max_distance: miles } } });
const add = (urn, phase) => {
  const s = { urn, name: `School ${urn}`, phase, _la: "999", _dist: 0.6 };
  s._class = classify(s);
  state.byUrn.set(urn, s);
  return s;
};
const both = add(1, "All-through");
const yearSevenOnly = add(2, "All-through");
const receptionOnly = add(3, "Primary");
const secondary = add(4, "Secondary");
const noFigures = add(5, "Primary");
noFigures.age_high = 11;
const registeredSecondary = add(6, "Secondary"); // the register is behind: its council publishes Reception figures too
state.laData.set("999", { admissions: {
  primary: { 1: year(0.304), 3: year(0.5), 6: year(0.535) },
  secondary: { 1: year({ All: 0.887 }), 2: year({ All: 0.7 }), 4: year({ All: 1.2 }), 6: year({ All: 0.9 }) },
} });

test("Reception cut-off decides for a primary family: 0.6 miles is out of reach of 0.304", () => {
  const rec = admissionsFor(both.urn, "primary");
  assert.equal(reachStatus(rec, 0.6).status, "out");
  assert.equal(rec.phase, "primary");
  assert.match(chanceLine(rec, 0.6, both).text, /in 0 of 1 published years/);
});
test("Year 7 cut-off decides for a secondary family: 0.6 miles is in reach of 0.887", () => {
  const rec = admissionsFor(both.urn, "secondary");
  assert.equal(rec.phase, "secondary");
  assert.equal(reachStatus(rec, 0.6).status, "in");
  assert.match(chanceLine(rec, 0.6, both).text, /in 1 of 1 published years/);
});
test("a phase never borrows the other intake's figures", () => {
  assert.equal(admissionsFor(yearSevenOnly.urn, "primary"), null);
  assert.equal(admissionsFor(receptionOnly.urn, "secondary"), null);
  assert.deepEqual(admissionsRecords(yearSevenOnly.urn, "primary"), []);
});
test("with no phase, a school with one record gives that record", () => {
  assert.deepEqual(admissionsFor(yearSevenOnly.urn), { phase: "secondary", ...year({ All: 0.7 }) });
  assert.deepEqual(admissionsFor(receptionOnly.urn), { phase: "primary", ...year(0.5) });
  assert.equal(admissionsFor(noFigures.urn), null);
  assert.equal(admissionsFor(404), null);
});
test("with no phase, or one with no intake of its own, both records come back, Reception first", () => {
  for (const phase of [undefined, "", "post16"]) assert.deepEqual(admissionsRecords(both.urn, phase).map((r) => r.phase), ["primary", "secondary"]);
});
test("a school's figures are labelled when it takes both intakes, and not when it takes one", () => {
  const pills = (s, phase) => perIntake(s, (rec) => reachPill(rec, s._dist, s), phase);
  for (const s of [both, registeredSecondary]) assert.match(pills(s), /Reception<\/span> <span class="pill"[^>]*>Long shot.*Year 7<\/span> <span class="pill"[^>]*>Good chance/);
  // Only Year 7 figures at a school that takes Reception too: say so, or a Reception family reads them as theirs.
  assert.match(pills(yearSevenOnly), /^<div><span class="small muted">Year 7<\/span> <span class="pill"[^>]*>Good chance/);
  assert.equal(pills(yearSevenOnly, "primary"), "");
  assert.equal(pills(yearSevenOnly, "secondary"), reachPill(admissionsFor(yearSevenOnly.urn), 0.6, yearSevenOnly));
  assert.equal(pills(receptionOnly), reachPill(admissionsFor(receptionOnly.urn), 0.6, receptionOnly));
  assert.equal(pills(noFigures), "");
});
test("a school registered as Secondary with a Reception record is listed under both phases", () => {
  for (const phase of ["primary", "secondary"]) assert.equal(matchesPhase(registeredSecondary, phase), true, phase);
  assert.equal(matchesPhase(secondary, "primary"), false);
  assert.equal(matchesPhase(receptionOnly, "secondary"), false);
  const located = { ...registeredSecondary, lat: 51.5, lon: -0.1 };
  const sections = nearbySections([located], { lat: 51.5, lon: -0.1 }, "all", "full");
  assert.deepEqual(sections.map((x) => x.schools.length), [1, 1]);
});
test("the list's 'in reach' filter goes by the chosen phase's cut-off", () => {
  const { inReach } = listJs;
  assert.equal(inReach(both, "primary"), false);
  assert.equal(inReach(both, "secondary"), true);
  assert.equal(inReach(both, ""), true);
  assert.equal(inReach(registeredSecondary, "primary"), false);
  assert.equal(inReach(noFigures, "primary"), false); // no figure says nothing about how far places reached
  const olderYear = add(7, "Primary");
  state.laData.get("999").admissions.primary[7] = { years: { 2025: { max_distance: 1 }, 2026: { max_distance: null } } };
  assert.equal(inReach(olderYear, "primary"), true); // a year without a figure doesn't undo the one before
});
test("the catchment layer draws the chosen phase's cut-off", () => {
  setCatchmentPhase("primary");
  assert.equal(catchmentFor(both).outer, 0.304);
  assert.equal(catchmentFor(yearSevenOnly), null);
  setCatchmentPhase("secondary");
  assert.equal(catchmentFor(both).outer, 0.887);
});
test("a plan works out offer day for the application its other schools show, or for both", () => {
  assert.deepEqual(planIntakes([]), [undefined]);
  assert.deepEqual(planIntakes([receptionOnly, secondary]), ["primary", "secondary"]);
  // Year 7 figures alone still belong to Year 7: a plan with a primary school must not use them.
  assert.deepEqual(planIntakes([yearSevenOnly, receptionOnly]), ["primary"]);
  assert.deepEqual(planIntakes([yearSevenOnly]), ["primary", "secondary"]);
  assert.deepEqual(planIntakes([registeredSecondary, receptionOnly]), ["primary"]);
  assert.deepEqual(planIntakes([both]), ["primary", "secondary"]);
  assert.deepEqual(planIntakes([both, secondary]), ["secondary"]);
  assert.deepEqual(planIntakes([both, receptionOnly]), ["primary"]);
  assert.deepEqual(planIntakes([both, receptionOnly, secondary]), ["primary", "secondary"]);
});
test("a failed file offers a retry in the search status and the admissions panel", () => {
  // Arrange
  const school = { ...noFigures, _la: "998" };
  const root = {};
  state.laData.set("998", { status: "failed" });
  // Act
  renderAdmissions(root, school, null, { clearRings() {} });
  // Assert
  for (const html of [root.innerHTML, admissionsJs.councilNotice?.("998") || ""]) {
    assert.match(html, /We couldn't load the figures\. <button [^>]*data-retry-la="998"[^>]*>Try again<\/button>/);
    assert.doesNotMatch(html, /haven.*added/);
  }
});
test("offer day in a plan uses the section's intake and says when a chance is not known", () => {
  const reception = outcomeHtml([both, yearSevenOnly], "primary").html;
  assert.match(reception, /<strong>under 1%<\/strong> — your 1st choice, School 1 /);
  assert.match(reception, /<strong>Not known<\/strong> — your 2nd choice, School 2 /);
  const yearSeven = outcomeHtml([both, yearSevenOnly], "secondary");
  assert.match(yearSeven.html, /<strong>99%\+<\/strong> — your 1st choice, School 1 /);
  assert.doesNotMatch(yearSeven.html, /Not known/);
  assert.equal(yearSeven.noneMostLikely, false);
});
test("an unknown first choice leaves later offers and the overall result unknown", () => {
  // Arrange
  const choices = [noFigures, both];
  // Act
  const result = outcomeHtml(choices, "primary");
  const yearSeven = outcomeHtml(choices, "secondary");
  const alone = outcomeHtml([noFigures]);
  // Assert
  for (const out of [result, alone]) {
    assert.match(out.html, /Not known/);
    assert.doesNotMatch(out.html, /most likely|none of these|plan-bar|%/i);
    assert.equal(out.none, null);
    assert.equal(out.bestIdx, null);
    assert.equal(out.noneMostLikely, null);
  }
  assert.deepEqual(yearSeven.probs, [1]); // The primary school is not a Year 7 choice.
});
test("a plan with no figures for an intake says so instead of naming a most likely outcome", () => {
  const { html, noneMostLikely } = outcomeHtml([yearSevenOnly], "primary");
  assert.match(html, /We don't have Reception figures for any school in your plan/);
  assert.doesNotMatch(html, /%/);
  assert.equal(noneMostLikely, null);
});

/* ---------- the school panel's two sections and its map buttons ---------- */

/** Just enough of an element for renderIntakes: its own markup, plus the buttons and sections found in it. */
function fakeBody() {
  const made = new Map();
  const node = (key) => {
    if (!made.has(key)) made.set(key, { dataset: { mapIntake: key }, attributes: {}, innerHTML: "", setAttribute(k, v) { this.attributes[k] = v; }, addEventListener(_, fn) { this.click = fn; }, querySelectorAll: () => [] });
    return made.get(key);
  };
  return {
    innerHTML: "",
    querySelector: (sel) => node(`section ${sel.match(/data-intake="(\w+)"/)[1]}`),
    querySelectorAll() { return [...this.innerHTML.matchAll(/data-map-intake="(\w+)"/g)].map((m) => node(m[1])); },
  };
}
globalThis.document = { documentElement: {} };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
test("the school page distinguishes estimated places from council figures", () => {
  // Arrange
  const root = { querySelector: () => null, querySelectorAll: () => [] };
  const rec = year(0.5);
  rec.years[2026].criteria = [{ label: "Distance", total: 50 }];
  const home = state.home;
  state.home = { lat: 51, lon: 0 };
  // Act
  renderAdmissions(root, receptionOnly, rec, { showRings() {} }, []);
  state.home = home;
  // Assert
  assert.match(root.innerHTML, /Places needed/);
  assert.match(root.innerHTML, /Most councils don't say how far waiting lists move\./);
});
test("the map shows French-English immersion for current and older admissions notes", () => {
  // Arrange
  const original = `${LEGACY_BILINGUAL_NOTE} Bilingual class: <5.`;
  const old = { notes: [original] };
  const current = { notes: [original.replace("German", "French")] };
  const other = "School 4 runs two parallel admission classes each year (Bilingual German-English immersion, and English).";
  const buttons = {};
  const root = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector.includes("years") ? [2025, 2026].map((year) => ({
      dataset: { year },
      addEventListener(_, click) { buttons[year] = click; },
    })) : [],
  };
  const map = { clearRings() {} };
  // Act
  renderAdmissions(root, receptionOnly, { years: { 2026: current, 2025: old } }, map, []);
  for (const year of [2026, 2026, 2025, 2025, 2026, 2025]) {
    buttons[year]();
    // Assert
    assert.ok(root.innerHTML.includes(`Who was offered a place in ${year}`));
    assert.match(root.innerHTML, /Bilingual French-English immersion, and English\)\. Bilingual class: &lt;5\./);
    assert.doesNotMatch(root.innerHTML, /German/);
  }
  assert.equal(old.notes[0], original);
  renderAdmissions(root, receptionOnly, { years: { 2026: { notes: [other] } } }, map, []);
  assert.ok(root.innerHTML.includes(other));
});
const byDraw = (miles) => ({ years: { 2026: { allocation: "random_by_zone", max_distance: miles } } }); // no chart to draw
const panel = (s, records) => {
  const body = fakeBody();
  const drawn = [];
  const map = { showRings: (_, rings) => drawn.push(rings.map((r) => r.miles)), clearRings: () => drawn.push([]) };
  schoolJs.renderIntakes(body, s, records, [], map);
  return { body, drawn, buttons: body.querySelectorAll() };
};

test("the school panel names the intake it has figures for and the one it doesn't", () => {
  const { body, drawn, buttons } = panel(yearSevenOnly, [{ phase: "secondary", ...byDraw({ All: 0.7 }) }]);
  assert.match(body.innerHTML, /Reception places<\/h2><div data-intake="primary"><p class="note">We don't have Reception figures/);
  assert.match(body.innerHTML, /Year 7 places<\/h2><div data-intake="secondary"><\/div>/);
  assert.equal(buttons.length, 0); // nothing to switch between
  assert.deepEqual(drawn.at(-1), [0.7]);
});
test("the Scottish school panel names P1 and S1 in the note, map buttons and headings", () => {
  // Arrange
  const school = { ...both, nation: "Scotland" };
  // Act
  const { body } = panel(school, [{ phase: "primary", ...byDraw(0.304) }, { phase: "secondary", ...byDraw({ All: 0.887 }) }]);
  // Assert
  assert.match(body.innerHTML, /into P1 and into S1.*>P1<.*>S1<.*P1 places.*S1 places/s);
  assert.doesNotMatch(body.innerHTML, /Reception|Year 7/);
});
test("the school panel's map buttons draw their own intake's cut-off, Reception first", () => {
  const { drawn, buttons } = panel(both, [{ phase: "primary", ...byDraw(0.304) }, { phase: "secondary", ...byDraw({ All: 0.887 }) }]);
  const pressed = () => buttons.map((b) => b.attributes["aria-pressed"]);
  assert.deepEqual(drawn.at(-1), [0.304]);
  assert.deepEqual(pressed(), ["true", "false"]);
  buttons[1].click();
  assert.deepEqual(drawn.at(-1), [0.887]);
  assert.deepEqual(pressed(), ["false", "true"]);
  buttons[0].click();
  assert.deepEqual(drawn.at(-1), [0.304]);
});
// Open the admissions tab with the first school's details still in flight.
async function openAdmissionsTwice() {
  // Arrange
  const slow = add(91, "Primary");
  const latest = add(92, "Primary");
  const { primary } = state.laData.get("999").admissions;
  primary[91] = { years: { 2025: { notes: ["Earlier selection"] } } };
  primary[92] = { years: { 2025: { notes: [LEGACY_BILINGUAL_NOTE] } } };
  const delayed = Promise.withResolvers();
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    if (url.endsWith("/91.json")) await delayed.promise;
    return { ok: true, json: () => ({}) };
  };
  const body = { querySelector: () => null, querySelectorAll: () => [] };
  const panel = { querySelector: () => ({}), querySelectorAll: () => [] };
  document.querySelector = (selector) => selector === "#school-body" ? body : panel;
  const layer = () => ({ addTo() { return this; }, clearLayers() {} });
  globalThis.L = {
    map: () => ({ setView() { return this; }, createPane: () => ({ style: {} }) }),
    canvas() {}, layerGroup: layer, control: layer,
  };
  globalThis.protomapsL = { leafletLayer: layer };
  initMap();
  // Act
  for (const school of [slow, slow, latest, latest]) {
    await schoolJs.renderSchool(school.urn, { tab: "admissions" });
  }
  await new Promise(setImmediate);
  const shown = body.innerHTML;
  delayed.resolve();
  await new Promise(setImmediate);
  return { shown, afterDelay: body.innerHTML, requests };
}

const selection = await openAdmissionsTwice();
test("late school details cannot replace the latest admissions panel after repeated taps", () => {
  // Assert
  const { shown, afterDelay, requests } = selection;
  assert.match(shown, /Bilingual French-English immersion/);
  assert.equal(afterDelay, shown);
  assert.equal(new Set(requests).size, requests.length);
});
test("a successful admissions retry restores the chance label above the tabs", () => {
  // Arrange
  const school = state.byUrn.get(92);
  state.laData.get("999").admissions.primary[school.urn] = { years: { 2026: { allocation: "random_by_zone" } } };
  let label;
  const query = document.querySelector;
  document.querySelector = (selector) => selector === "#view-school .detail-head .pills"
    ? { insertAdjacentHTML: (_, html) => { label = html; } } : query(selector);
  // Act
  stateJs.emit("schools", ["999"]);
  document.querySelector = query;
  // Assert
  assert.match(label, /Places by random draw/);
});
console.log(`${count} admissions intake tests passed`);
