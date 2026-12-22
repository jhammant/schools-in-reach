// Which admissions figures a school shows: an all-through school has a Reception record and a Year 7 one.
import assert from "node:assert/strict";
import { state, classify, admissionsFor, admissionsRecords, perIntake } from "./state.js";
import { reachStatus, reachPill } from "./admissions.js";
import { chanceLine } from "./embed-core.js";
import { catchmentFor, setCatchmentPhase } from "./catchments.js";
import { planIntakes } from "./planner.js";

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
state.laData.set("999", { admissions: {
  primary: { 1: year(0.304), 3: year(0.5) },
  secondary: { 1: year({ All: 0.887 }), 2: year({ All: 0.7 }), 4: year({ All: 1.2 }) },
} });

test("Reception cut-off decides for a primary family: 0.6 miles is out of reach of 0.304", () => {
  const rec = admissionsFor(both.urn, "primary");
  assert.equal(rec.phase, "primary");
  assert.equal(reachStatus(rec, 0.6).status, "out");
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
test("both records are labelled, and a single record is not", () => {
  const pills = (s) => perIntake(admissionsRecords(s.urn), (rec) => reachPill(rec, s._dist, s));
  assert.match(pills(both), /Reception<\/span> <span class="pill"[^>]*>Long shot.*Year 7<\/span> <span class="pill"[^>]*>Good chance/);
  assert.equal(pills(receptionOnly), reachPill(admissionsFor(receptionOnly.urn), 0.6, receptionOnly));
  assert.equal(pills(noFigures), "");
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
  assert.deepEqual(planIntakes([receptionOnly, secondary, yearSevenOnly]), [undefined]);
  assert.deepEqual(planIntakes([both]), ["primary", "secondary"]);
  assert.deepEqual(planIntakes([both, secondary]), ["secondary"]);
  assert.deepEqual(planIntakes([both, receptionOnly]), ["primary"]);
  assert.deepEqual(planIntakes([both, receptionOnly, secondary]), ["primary", "secondary"]);
});
console.log(`${count} admissions intake tests passed`);
