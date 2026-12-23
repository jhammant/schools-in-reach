// Which admissions figures a school shows: an all-through school has a Reception record and a Year 7 one.
import assert from "node:assert/strict";
import { state, classify, matchesPhase, admissionsFor } from "./state.js";
import { reachStatus, reachPill } from "./admissions.js";
import { chanceLine, nearbySections } from "./embed-core.js";
import { catchmentFor, setCatchmentPhase } from "./catchments.js";
// Looked up by name, so code without one of these fails the check that needs it instead of failing to load.
import * as stateJs from "./state.js";
import * as listJs from "./list.js";
import * as plannerJs from "./planner.js";
import * as schoolJs from "./school.js";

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
  assert.equal(inReach(noFigures, "primary"), true); // no published cut-off: it wasn't oversubscribed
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
  assert.deepEqual(planIntakes([receptionOnly, secondary]), [undefined]);
  // Year 7 figures alone still belong to Year 7: a plan with a primary school must not use them.
  assert.deepEqual(planIntakes([yearSevenOnly, receptionOnly]), ["primary"]);
  assert.deepEqual(planIntakes([yearSevenOnly]), ["primary", "secondary"]);
  assert.deepEqual(planIntakes([registeredSecondary, receptionOnly]), ["primary"]);
  assert.deepEqual(planIntakes([both]), ["primary", "secondary"]);
  assert.deepEqual(planIntakes([both, secondary]), ["secondary"]);
  assert.deepEqual(planIntakes([both, receptionOnly]), ["primary"]);
  assert.deepEqual(planIntakes([both, receptionOnly, secondary]), ["primary", "secondary"]);
});
test("offer day in a plan uses the section's intake and says when a chance is not known", () => {
  const reception = outcomeHtml([both, yearSevenOnly], "primary").html;
  assert.match(reception, /<strong>0\.0%<\/strong> — your 1st choice, School 1 /);
  assert.match(reception, /<strong>Not known<\/strong> — your 2nd choice, School 2 /);
  const yearSeven = outcomeHtml([both, yearSevenOnly], "secondary");
  assert.match(yearSeven.html, /<strong>100\.0%<\/strong> — your 1st choice, School 1 /);
  assert.doesNotMatch(yearSeven.html, /Not known/);
  assert.equal(yearSeven.noneMostLikely, false);
});
test("a plan with no figures for an intake says so instead of naming a most likely outcome", () => {
  const { html, noneMostLikely } = outcomeHtml([yearSevenOnly], "primary");
  assert.match(html, /We don't have Reception figures for any school in your plan/);
  assert.doesNotMatch(html, /%/);
  assert.equal(noneMostLikely, true);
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
console.log(`${count} admissions intake tests passed`);
