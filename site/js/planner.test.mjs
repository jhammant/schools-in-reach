import assert from "node:assert/strict";
import { test } from "node:test";
import "./fixed-clock.mjs";
import { renderList } from "./list.js";
import { state, ensureLas, loadLaIndex, emit, setHome, classify } from "./state.js";

// A saved plan spanning two councils. The second choice loads first.
const saved = new Map([["plan", "[81,82]"], ["planLa", '{"81":"991","82":"992"}']]);
globalThis.localStorage = { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) };
const { initPlanner, combineOutcomes } = await import("./planner.js");

class Control extends EventTarget {
  dataset = {};
  isConnected = true;
  querySelectorAll() { return []; }
  innerHTML = "";
  after() {}
  focus() { document.activeElement = this; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  dispatchEvent(event) {
    this[`on${event.type}`]?.(event);
    return super.dispatchEvent(event);
  }
  click() { this.dispatchEvent(new Event("click")); }
  edit(value, type = "input") {
    this.value = value;
    this.dispatchEvent(new Event(type));
  }
}

const stored = (key) => JSON.parse(saved.get(key));
const nextTurn = () => new Promise(setImmediate);

function storageEvent(key) {
  window.dispatchEvent(Object.assign(new Event("storage"), { key }));
}

function mount(open, init = initPlanner) {
  const tab = new Control();
  const view = new Control();
  const controls = new Map();
  const find = (selector) => {
    if (!controls.has(selector)) controls.set(selector, new Control());
    return controls.get(selector);
  };
  // Replacing the whole view creates fresh controls. A slider update keeps the list.
  Object.defineProperty(view, "innerHTML", { set(html) {
    view.markup = html;
    for (const control of controls.values()) control.isConnected = false;
    const count = find("#plan-count");
    const status = find("#plan-status");
    controls.clear();
    controls.set("#plan-status", status);
    controls.set("#plan-count", count);
    find("[data-select]").dataset.select = "82";
    find(".plan-sibling").dataset.urn = "81";
    find(".plan-move").dataset = { urn: "82", dir: "-1" };
    find(".plan-remove").dataset.urn = "82";
    find("[data-add]").dataset.add = "82";
  } });
  view.querySelector = (selector) => {
    if (selector === "#plan-timeline" && !view.markup.includes('id="plan-timeline"')) return null;
    if (selector.startsWith("[data-chance=") && !view.markup?.includes(selector.slice(1, -1))) return null;
    const row = selector.match(/^\.plan-row\[data-urn="(\d+)"\]/);
    if (row) find(selector).dataset.urn = row[1];
    return find(selector);
  };
  view.querySelectorAll = (selector) => [find(selector)];
  globalThis.document = {
    head: { appendChild() {} },
    createElement: (tag) => tag === "button" ? tab : view,
    querySelector: find,
    querySelectorAll: (selector) => selector === ".view" ? [view] : [],
  };
  init({ selectSchool: open });
  tab.click();
  return { find, tab, view };
}

test("a saved plan keeps its ranks while council replies arrive twice and out of order", async (t) => {
  // Arrange
  const first = Promise.withResolvers();
  globalThis.fetch = async (url) => {
    const urn = url.includes("/991/") ? 81 : 82;
    if (urn === 81) await first.promise;
    const schools = [{ urn, name: `School ${urn}`, phase: "Primary", lat: 52, lon: -1 }];
    const admissions = { primary: { 82: { years: { 2026: { max_distance: 1 } } } } };
    return { ok: true, json: () => url.endsWith("schools.json") ? schools : admissions };
  };
  for (const code of ["991", "992"]) state.laByCode.set(code, { name: "Example Borough" });
  setHome({ lat: 51, lon: -1 });
  const opened = [];
  const { find, tab, view } = mount((urn) => { opened.push(urn); view.hidden = true; });
  // Act
  const pending = ensureLas(["991", "992"]);
  await Promise.all([ensureLas(["992"]), ensureLas(["992"])]);
  const partial = find("#plan-outcome").innerHTML;
  setHome({ lat: 52, lon: -1 });
  first.resolve();
  await pending;
  const changes = { home: state.home, schools: ["991"], shortlist: state.shortlist, plan: [81, 82] };
  for (const [event, value] of Object.entries(changes)) {
    emit(event, value);
    emit(event, value);
    emit(event, event === "home" ? null : []);
  }
  // Assert
  const outcome = find("#plan-outcome");
  assert.doesNotMatch(partial, /most likely|1st choice|none of these/i);
  assert.match(partial, /Loading…/);
  assert.equal(state.schools.length, 2);
  assert.match(outcome.innerHTML, /Not known.*1st choice, School 81/);
  assert.doesNotMatch(outcome.innerHTML, /most likely|none of these|plan-bar|%/i);
  assert.doesNotMatch(find("#plan-timeline").innerHTML, /most likely/i);
  assert.equal(outcome["data-pct-sum"], undefined);

  await t.test("changing sibling priority restores and clears the offer and timeline together", () => {
    // Arrange
    const sibling = (checked) => {
      const box = find(".plan-sibling");
      box.checked = checked;
      box.dispatchEvent(new Event("change"));
    };
    // Act
    const oldBox = find(".plan-sibling");
    const { primary } = state.laData.get("991").admissions;
    primary[81] = { years: { 2026: { max_distance: 1 } } };
    sibling(true);
    sibling(true);
    const known = find("#plan-outcome");
    const timeline = find("#plan-timeline").innerHTML;
    delete primary[81];
    sibling(false);
    oldBox.dispatchEvent(new Event("change"));
    emit("plan", [82]);
    // Assert
    assert.equal(known["data-pct-sum"], "100.0");
    assert.match(timeline, /Most likely: your 1st choice, School 81/);
    assert.doesNotMatch(find("#plan-timeline").innerHTML, /Most likely/);
    assert.equal(find("#plan-outcome")["data-pct-sum"], undefined);
  });

  await t.test("plan edits and repeated scenario changes open a school once per tap", () => {
    // Arrange
    tab.click();
    tab.click();
    // Act
    const move = find(".plan-move");
    move.click();
    move.click();
    const reordered = find("#plan-outcome").innerHTML;
    const remove = find(".plan-remove");
    remove.click();
    remove.click();
    const add = find("[data-add]");
    add.click();
    add.click();
    remove.click();
    move.click();
    emit("plan", [82, 81]);
    const previousSearch = find("#plan-search");
    previousSearch.edit("School");
    const previousDemand = find("#plan-demand");
    previousDemand.edit(20);
    const previousBand = find("#plan-band");
    previousBand.edit("C", "change");
    for (const band of ["A", "A", "B", "A"]) find("#plan-band").edit(band, "change");
    for (const demand of [10, 10, -10, 10]) find("#plan-demand").edit(demand);
    find("#plan-search").edit("Missing");
    find("#plan-search").edit("Missing");
    previousSearch.dispatchEvent(new Event("input"));
    previousDemand.dispatchEvent(new Event("input"));
    previousBand.dispatchEvent(new Event("change"));
    const name = find("[data-select]");
    name.click();
    name.click();
    // Assert
    assert.match(reordered, /99%\+<\/strong> — your 1st choice, School 82/);
    assert.equal(reordered.match(/<div class="plan-bar".*?<\/div>/s)[0].replace(/<[^>]*>/g, "").trim(), "99%+");
    assert.deepEqual(stored("plan"), [81, 82]);
    assert.doesNotMatch(find("#plan-outcome").innerHTML, /most likely|plan-bar|%/i);
    assert.match(find("#plan-search-results").innerHTML, /Missing/);
    assert.deepEqual(opened, [82]);
    assert.deepEqual(stored("planWhatIf"), { band: "A", demand: 10, siblings: {} });
  });
});

test("only choices before a missing estimate have offer odds", () => {
  // Arrange
  const chances = [0.5, null, 0.8];
  // Act
  const mixed = combineOutcomes(chances);
  const complete = combineOutcomes([0.5, 0, 0.5]);
  // Assert
  assert.deepEqual(mixed, { probs: [0.5, null, null], none: null });
  assert.deepEqual(complete, { probs: [0.5, 0, 0.25], none: 0.25 });
});

const cutoff = (miles) => ({ years: { 2026: { max_distance: miles } } });

// Give each saved-plan example its own module state, as on a fresh page.
let example = 0;
async function savedPlan(t, choices, councils = {}, scenario = {}) {
  saved.clear();
  saved.set("planWhatIf", JSON.stringify(scenario));
  saved.set("plan", JSON.stringify(choices));
  saved.set("planLa", JSON.stringify(councils));
  state.home = { lat: 51, lon: 0 };
  state.livesIn = "";
  state.schools = [];
  state.laByCode.set("900", { name: "Example" });
  state.laData.set("900", { admissions: {
    primary: { 1: cutoff(0.5), 3: cutoff(1), 4: cutoff(0.5), 6: cutoff(0.61),
      7: { years: { 2026: { max_distance: { A: 1, B: 0.1 } } } } },
    secondary: { 4: cutoff(1), 5: cutoff(0.5) },
  } });
  for (const urn of [1, 2, 3, 4, 5, 6, 7]) {
    const school = { urn, name: `School ${urn}`, phase: urn === 4 ? "All-through" : urn === 5 ? "Secondary" : "Primary", _dist: 0.6, _la: "900" };
    if (urn !== 4) Object.assign(school, urn === 5 ? { age_low: 11, age_high: 18 } : { age_low: 4, age_high: 11 });
    school._class = classify(school);
    state.byUrn.set(urn, school);
    state.schools.push(school);
  }
  globalThis.window = new EventTarget();
  const planner = await import(`./planner.js?example=${++example}`);
  const page = mount(() => {}, planner.initPlanner);
  t.after(() => { page.view.hidden = true; });
  return { ...page, planner };
}

test("a missing school after a council reply keeps its rank and can be removed", async (t) => {
  // Arrange
  state.laByCode.set("901", { name: "Example" });
  globalThis.fetch = async () => ({ ok: true, json: () => [] });
  const { view, find } = await savedPlan(t, [7, 82_001, 3], { 82001: "901" });
  // Act
  await ensureLas(["901"]);
  const html = find("#plan-outcome").innerHTML;
  // Assert
  assert.match(view.markup, /This school is no longer in the register under its number.*?class="plan-remove" data-urn="82001"/s);
  assert.match(html, /50\.0%.*1st choice, School 7/s);
  assert.match(html, /Depends on your 2nd choice/);
  const remove = find(".plan-remove");
  remove.dataset.urn = "82001";
  remove.click();
  assert.deepEqual(stored("plan"), [7, 3]);
  assert.equal(find("#plan-outcome")["data-pct-sum"], "100.0");
});

test("a failed council request stops loading without waiting for the timeout", async (t) => {
  // Arrange
  state.laByCode.set("902", { name: "Example" });
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  const { view, find } = await savedPlan(t, [82002, 3], { 82002: "902" });
  // Act
  await ensureLas(["902"]);
  // Assert
  assert.match(view.markup, /This school couldn't be loaded/);
  assert.match(find("#plan-outcome").innerHTML, /Depends on your 1st choice/);
});

test("a plan retry sends a fresh request and ignores the earlier reply", async (t) => {
  // Arrange
  t.mock.timers.enable({ apis: ["setTimeout"] });
  state.laByCode.set("903", { name: "Example" });
  const reply = Promise.withResolvers();
  const requests = [];
  globalThis.fetch = async (url, { signal } = {}) => {
    if (!url.endsWith("schools.json")) return { ok: true, json: () => ({}) };
    requests.push(signal);
    return { ok: true, json: () => requests.length === 1 ? reply.promise : [{ urn: 82003, name: "Fresh school" }] };
  };
  const { view, find, tab } = await savedPlan(t, [82003, 3], { 82003: "903" });
  // Act
  await nextTurn();
  t.mock.timers.tick(9999);
  tab.click();
  const pending = view.markup;
  t.mock.timers.tick(1);
  await nextTurn();
  const slow = view.markup;
  const retry = find(".plan-retry");
  retry.dataset.urn = "82003";
  retry.click();
  const retrying = view.markup;
  reply.resolve([{ urn: 82003, name: "Late school" }]);
  await nextTurn();
  // Assert
  assert.equal(requests.length, 2);
  assert.ok(!requests[0]?.aborted);
  for (const html of [pending, retrying]) assert.match(html, /Loading….*?class="plan-remove" data-urn="82003"/s);
  assert.match(slow, /This is taking longer than usual\. <button [^>]*>Try again/s);
  assert.match(view.markup, /Fresh school/);
  assert.doesNotMatch(view.markup, /Late school/);
});

function checkWaitingAdvice(view) {
  assert.match(view.markup, /If you don't get it on offer day<\/h3>\s*<p>Places still come up after offer day, some as late as the autumn\. We can't give reliable odds for that\. Accept the offer you get: it doesn't hurt your waiting-list position\.<\/p>/);
  assert.equal(view.markup.match(/Accept the offer you get/g)?.length, 1);
}

test("waiting-list advice stays visible with sibling priority at the only school", async (t) => {
  // Arrange
  const scenario = { siblings: { 1: true } };
  // Act
  const { view, find } = await savedPlan(t, [1], {}, scenario);
  // Assert
  assert.match(find("#plan-outcome").innerHTML, /95%/);
  checkWaitingAdvice(view);
});

test("without figures the advice still depends on whether the school is a state school", async (t) => {
  // Arrange
  const { view, find, tab } = await savedPlan(t, [2]);
  const school = state.byUrn.get(2);
  checkWaitingAdvice(view);
  // Act
  school.type_group = "Independent schools";
  school._class = classify(school);
  tab.click();
  // Assert
  assert.doesNotMatch(view.markup, /If you don't get it on offer day/);
  checkTimetable({ view, find });
});

test("mixed intakes have separate outcomes and one waiting-list paragraph", async (t) => {
  // Arrange
  const { view, find } = await savedPlan(t, [1, 5]);
  // Act
  const offers = find("#plan-outcome").innerHTML;
  // Assert
  const [reception, year7] = offers.split("If you're applying for Year 7");
  assert.doesNotMatch(offers, /S1|P1/);
  assert.match(reception, /1st choice, School 1.*2nd choice, School 5 — Doesn't take Reception/s);
  assert.match(year7, /1st choice, School 1 — Doesn't take Year 7.*2nd choice, School 5/s);
  checkWaitingAdvice(view);
});

test("an all-through school joins each relevant list without mixing the other schools", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [1, 5, 4]);
  // Act
  const [reception, year7] = find("#plan-outcome").innerHTML.split("If you're applying for Year 7");
  const timeline = find("#plan-timeline").innerHTML.split("Reception entry");
  // Assert
  assert.match(reception, /School 5 — Doesn't take Reception/);
  assert.match(year7, /School 1 — Doesn't take Year 7/);
  assert.match(reception, /under 1%<\/strong> — your 3rd choice, School 4/);
  assert.match(year7, /99%\+<\/strong> — your 3rd choice, School 4/);
  assert.match(timeline[0], /Most likely: your 3rd choice, School 4/);
  assert.doesNotMatch(timeline[1], /Most likely/); // Reception has no favourite here, and Year 7's is no news on its offer day
});

test("a partial bar keeps earlier offers and explains later ones", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [7, 2, 3]);
  // Act
  const outcome = find("#plan-outcome");
  // Assert
  const bar = outcome.innerHTML.match(/<div class="plan-bar".*?<\/div>/s)[0];
  assert.equal(bar.replace(/<[^>]*>/g, "").trim(), "50%");
  assert.deepEqual([...bar.matchAll(/<span .*?title="([^"]*)">([^<]*)<\/span>/g)].map((m) => m.slice(1)), [
    ["your 1st choice, School 7: 50.0%", "50%"], ["can't be estimated", ""],
  ]);
  assert.match(bar, /width:50%/);
  assert.match(outcome.innerHTML, /50\.0%<\/strong> — your 1st choice, School 7/);
  assert.match(outcome.innerHTML, /School 3.*Depends on your 2nd choice \(School 2\), which we can't estimate\./);
  assert.doesNotMatch(outcome.innerHTML, /most likely|none of these/i);
  assert.equal(outcome["data-pct-sum"], undefined);
});

test("a saved plan ignores the old waiting-list choice", async (t) => {
  // Arrange
  const scenario = { band: "B", demand: 10, siblings: { 1: true } };
  // Act
  const { view, find } = await savedPlan(t, [2, 1, 3], {}, { ...scenario, freeing: "many" });
  // Assert
  assert.match(view.markup, /value="B" selected.*?\+10%/s);
  assert.match(view.markup, /95% · sibling/);
  assert.doesNotMatch(view.markup, /plan-freeing|Places that free up|This changes offer day only/);
  assert.match(find("#plan-outcome").innerHTML, /Depends on your 1st choice \(School 2\), which we can't estimate\./);
  checkWaitingAdvice(view);
  find("#plan-demand").edit(15);
  assert.deepEqual(stored("planWhatIf"), { ...scenario, demand: 15 });
});

test("a missing home explains how to see estimates", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [1]);
  state.home = null;
  state.byUrn.get(1)._dist = null;
  // Act
  tab.click();
  // Assert
  assert.match(find("#plan-outcome").innerHTML, /Search a postcode to see your chances\./);
  assert.doesNotMatch(find("#plan-outcome").innerHTML, /most likely|hard to estimate/i);
});

test("zero chance does not promise a place", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [1]);
  // Act
  const html = find("#plan-outcome").innerHTML;
  // Assert
  assert.match(html, /99%\+<\/strong> — none of these/);
  assert.match(html, /under 1%<\/strong> — your 1st choice/);
  assert.match(html, /more than 9 in 10/);
  assert.doesNotMatch(html, /still promising|about (0|10) in 10/);
});

test("demand changes keep the advice and heading together", async (t) => {
  // Arrange
  const { view, find } = await savedPlan(t, [6]);
  const slider = find("#plan-demand");
  // Act
  for (const value of [20, 0]) {
    slider.edit(value);
    // Assert
    checkWaitingAdvice(view);
    assert.match(find('[data-chance="6"]').innerHTML, value === 20 ? /under 1%/ : /99%\+/);
  }
});

test("a school redraw preserves the search, its results, focus and selection", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [1]);
  const input = find("#plan-search");
  input.value = "School 3";
  input.focus();
  input.setSelectionRange(3, 5);
  input.dispatchEvent(new Event("input"));
  // Act
  emit("schools", ["992"]);
  // Assert
  const fresh = find("#plan-search");
  assert.equal(fresh.value, "School 3");
  assert.equal(document.activeElement, fresh);
  assert.deepEqual([fresh.selectionStart, fresh.selectionEnd], [3, 5]);
  assert.match(find("#plan-search-results").innerHTML, /School 3/);
});

test("edits use the latest stored order, councils and scenarios even before a storage event", async (t) => {
  // Arrange
  const { planner, find, view } = await savedPlan(t, [1]);
  saved.set("plan", "[3,1]");
  saved.set("planLa", '{"3":"901"}');
  // Act
  planner.addToPlan(5);
  const added = stored("plan");
  saved.set("planWhatIf", '{"band":"C","siblings":{"3":true}}');
  saved.set("plan", "[6,1,3,5]");
  find("#plan-demand").edit(20);
  // Assert
  assert.match(view.markup, /School 6.*School 1/s);
  assert.match(find("#plan-outcome").innerHTML, /under 1%<\/strong> — your 1st choice, School 6/);
  assert.deepEqual(added, [3, 1, 5]);
  assert.deepEqual(stored("planLa"), { 3: "901", 5: "900" });
  assert.equal(stored("planWhatIf").band, "C");
});

test("another tab changes the open plan and its count, including when cleared", async (t) => {
  // Arrange
  const { view, find } = await savedPlan(t, [1]);
  // Act
  saved.set("plan", "[3,5]");
  storageEvent("plan");
  // Assert
  assert.match(view.markup, /School 3.*School 5/s);
  assert.equal(find("#plan-count").textContent, 2);
  saved.clear();
  storageEvent(null);
  assert.match(view.markup, /Your plan is empty/);
});

test("a stale move uses the newest order and a stale removal keeps other additions", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [1, 3]);
  saved.set("plan", "[1,5,3]");
  const move = find(".plan-move");
  move.dataset = { urn: "3", dir: "-1" };
  // Act
  move.click();
  const moved = stored("plan");
  saved.set("plan", "[1,3,5,7]");
  const remove = find(".plan-remove");
  remove.dataset.urn = "3";
  remove.click();
  // Assert
  assert.deepEqual(moved, [1, 3, 5]);
  assert.deepEqual(stored("plan"), [1, 5, 7]);
});

test("a missing council mapping gives a removable row and never promotes the next school", async (t) => {
  // Arrange
  const { view, find } = await savedPlan(t, [82004, 3]);
  // Act
  const result = find("#plan-outcome").innerHTML;
  // Assert
  assert.match(view.markup, /This school couldn't be loaded.*?class="plan-remove" data-urn="82004"/s);
  assert.match(result, /2nd choice, School 3/);
  assert.doesNotMatch(result, /most likely/i);
});

test("a change of scenario in another tab refreshes the offer and timeline", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [7]);
  assert.match(find("#plan-outcome").innerHTML, /50\.0%/);
  saved.set("planWhatIf", '{"siblings":{"7":true}}');
  // Act
  storageEvent("planWhatIf");
  // Assert
  assert.match(find("#plan-outcome").innerHTML, /95\.0%.*more than 9 in 10/);
  assert.match(find("#plan-timeline").innerHTML, /Most likely: your 1st choice, School 7/);
});

for (const [home, latest, words] of [
  [6, { max_distance: 5.386 }, /under 1%/],
  [4, { max_distance: 5.386 }, /99%\+/],
  [6, { max_distance: 5.386, all_offered: true }, /99%\+/],
  [6, { max_distance: 350 }, /99%\+/],
]) {
  test(`a home ${home} miles away and ${JSON.stringify(latest)} read ${words}`, async (t) => {
    // Arrange
    const { reachPill } = await import("./admissions.js");
    const { view, tab } = await savedPlan(t, [3]);
    const rec = state.laData.get("900").admissions.primary[3];
    rec.years = { 2026: latest };
    state.byUrn.get(3)._dist = home;
    // Act
    tab.click();
    const pages = [view.markup, reachPill(rec, home)];
    // Assert
    assert.match(view.markup, words);
    assert.deepEqual(pages.map((html) => html.includes("99%+")), Array(2).fill(!/under/.test(words)));
  });
}

for (const [name, change, sees, never] of [
  ["whose council lists siblings", (rec) => { rec.criteria = [{ label: "Children with siblings at the school", total: 9 }]; }, /95% · sibling.*our assumption: the council's table counts siblings who got a place, not any who were refused/s, /if siblings come first/],
  ["without a published order", () => {}, /95% · sibling.*if siblings come first here/s, /can depend on faith/],
  ["with faith places", (rec) => { rec.allocation = "faith_then_distance"; }, /can depend on faith/, /95%/],
  ["with open places for siblings", (rec) => { rec.allocation = "faith_then_distance"; rec.criteria = [{ label: "Open: Children with siblings at the school", total: 9 }]; }, /95% · sibling.*our assumption: the council's table counts siblings who got a place, not any who were refused/s, /if siblings come first/],
  ["where siblings need proof of faith", (rec) => { rec.allocation = "faith_then_distance"; rec.criteria = [{ label: "Sibling With C R P", total: 9 }]; }, /can depend on faith/, /95%/],
  ["that selects by test", (rec) => { rec.allocation = "selective"; }, /entrance test|Selects/i, /can depend on faith|95%/],
  ["with a list only for faith siblings", (rec) => { rec.allocation = "faith_then_distance"; rec.criteria = [{ label: "Baptised Catholic with sibling", total: 9 }]; }, /can depend on faith/, /95%/],
]) {
  test(`a sibling tick at a school ${name}`, async (t) => {
    // Arrange
    const { view, tab } = await savedPlan(t, [3], {}, { siblings: { 3: true } });
    state.byUrn.get(3)._dist = 2; // too far for a place on distance
    change(state.laData.get("900").admissions.primary[3].years[2026]);
    // Act
    tab.click();
    // Assert
    assert.match(view.markup, sees);
    assert.doesNotMatch(view.markup, never);
  });
}

test("a church school's chance rests on the places open to everyone", async () => {
  // Arrange
  const { chanceModel, chanceAt, reachStatus } = await import("./admissions.js");
  const model = (max_distance, band) => chanceModel({ years: { 2026: { max_distance } } }, band);
  // Act
  const church = model({ "Church of England": 2, "Other Christian": 1.8, Community: 0.4 });
  const catholic = model({ Catholic: 4, "Non-Catholic": 0.4 });
  assert.equal(chanceAt(model({ Catholic: 2, Anglican: 1.8, Quaker: 1.8, Open: 0.4 }), 1), 0);
  const bands = model({ A: 2, B: 0.4 });
  const mixed = { years: { 2025: { max_distance: { "C of E": 2 } }, 2026: { max_distance: { Faith: 2, Open: 0.4 } } } };
  const blank = { years: { 2026: { max_distance: { Faith: 2, Open: null } } } };
  assert.equal(chanceAt(model({ "Faith A": 2, "Faith B": 0.4 }), 0.3), null); // faith places alone
  // Assert
  assert.deepEqual([church, catholic, bands].map((m) => chanceAt(m, 1)), [0, 0, 0.5]);
  assert.deepEqual([church, catholic, bands].map((m) => m.basis),
    ["for places open to everyone", "for places open to everyone", ""]);
  assert.equal(chanceAt(chanceModel(mixed), 1), 0);
  assert.equal(chanceModel(blank).kind, "unknown");
  assert.match(reachStatus(blank, 1).label, /for places open to everyone/);
  // A year for everybody still counts at a school that splits its places in another year.
  const split = { Catholic: 2, "Non-Catholic": 0.4 };
  const roomForAll = { years: { 2025: { all_offered: true }, 2026: { max_distance: split } } };
  const laterOne = { years: { 2025: { max_distance: split }, 2026: { max_distance: 2 } } };
  assert.deepEqual([roomForAll, laterOne].map((rec) => chanceAt(chanceModel(rec), 1).toFixed(2)), ["0.43", "0.57"]);
  assert.equal(chanceAt(model({ 1: 2, 2: 0.4 }), 1), 0.5);
  assert.deepEqual([mixed, blank].map((rec) => reachStatus(rec, 1).status), ["out", "unknown"]);
});

test("a sibling tick gives no number where the school has no figures", async (t) => {
  // Arrange
  const words = "No distance figures here. Siblings usually come early in the order; the school's policy says how.";
  // Act
  const { view, find } = await savedPlan(t, [2, 3], {}, { siblings: { 2: true } });
  // Assert
  assert.ok(view.markup.includes(words));
  assert.doesNotMatch(view.markup, /95%/);
  assert.match(find("#plan-outcome").innerHTML, /Depends on your 1st choice \(School 2\), which we can't estimate\./);
});

for (const [years, words] of [
  [{ 2018: { max_distance: 1 }, 2023: { max_distance: 1 }, 2026: {} }, " from 2018 and 2023 offers"],
  [{ 2018: { max_distance: 1 }, 2021: { max_distance: 1 }, 2023: { max_distance: 1 }, 2026: {} }, " from 2018, 2021 and 2023 offers"],
  [{ 2018: { max_distance: 1 }, 2021: { max_distance: 1 }, 2022: { max_distance: 1 }, 2023: { max_distance: 1 }, 2026: {} }, " from 2018 and 2021 to 2023 offers"],
  [{ 2017: {}, 2018: { max_distance: 1 }, 2026: {} }, " from 2018 offers"],
  [{ 2018: { max_distance: 1 }, 2026: { max_distance: 1 } }, ""],
]) {
  test(`a chance says which years it rests on:${words || " the latest needs no words"}`, async (t) => {
    // Arrange
    const { initHelpMe } = await import("./helpme.js");
    const { renderAdmissions, reachPill } = await import("./admissions.js");
    const { find, tab, view } = await savedPlan(t, [3]);
    globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
    t.after(() => { delete globalThis.getComputedStyle; });
    const root = { querySelector: () => null, querySelectorAll: () => [] };
    const rec = state.laData.get("900").admissions.primary[3];
    rec.years = years;
    state.byUrn.get(3).lat = 51;
    // Act
    tab.click();
    renderAdmissions(root, state.byUrn.get(3), rec, { showRings() {}, clearRings() {} }, []);
    const body = mountGuide(find, initHelpMe);
    find("#helpme-month").value = "";
    throughGuide(find);
    // Assert
    for (const html of [view.markup, find("#plan-outcome").innerHTML, body.innerHTML, root.innerHTML, reachPill(rec, 0.6)]) {
      const text = html.replace(/<[^>]*>/g, "");
      assert.match(text, /99%\+/);
      assert.doesNotMatch(text, /[^–]\b100%/); // the map key says "80–100%"
      assert.equal(/ from \d{4}[\d ,andto]* offers/.test(text), Boolean(words));
      assert.ok(text.includes(words));
      if (words) assert.doesNotMatch(html, /2017–|–2026/); // no other place names a year without a figure
    }
  });
}

test("the ranked list and comparison explain a lottery and missing cut-offs", async (t) => {
  // Arrange
  const { view, find, tab } = await savedPlan(t, [1, 2]);
  state.laData.get("900").admissions.primary[1] = { years: { 2026: { allocation: "random_by_zone" } } };
  // Act
  tab.click();
  // Assert
  for (const html of [view.markup, find("#plan-compare-wrap").innerHTML]) {
    assert.match(html, /Places by random draw/);
    assert.match(html, /No distance figures for this intake/);
  }
});

test("adding after another tab clears storage does not bring the old plan back", async (t) => {
  // Arrange
  const { planner } = await savedPlan(t, [1], { 1: "900" });
  saved.clear();
  // Act
  planner.addToPlan(3);
  // Assert
  assert.deepEqual(stored("plan"), [3]);
  assert.deepEqual(stored("planLa"), { 3: "900" });
});

test("a sixth form cannot change the primary offer even with a sibling", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [2, 3]);
  const sixth = state.byUrn.get(2);
  sixth.age_low = 16;
  sixth._class = classify({ phase: "16 plus" });
  tab.click();
  // Act
  const box = find(".plan-sibling");
  box.dataset.urn = "2";
  box.checked = true;
  box.dispatchEvent(new Event("change"));
  // Assert
  const outcome = find("#plan-outcome").innerHTML;
  assert.match(outcome, /1st choice, School 2 — Doesn't take Reception.*99%\+<\/strong> — your 2nd choice, School 3/s);
  assert.match(find("#plan-timeline").innerHTML, /Reception entry.*Most likely: your 2nd choice, School 3/s);
});

test("unavailable storage keeps consecutive edits in the current tab", async (t) => {
  // Arrange
  const { planner, view } = await savedPlan(t, [1]);
  t.mock.method(localStorage, "setItem", () => { throw new Error("Storage unavailable"); });
  // Act
  planner.addToPlan(3);
  planner.addToPlan(5);
  // Assert
  assert.match(view.markup, /School 1.*School 3.*School 5/s);
  assert.equal(saved.get("plan"), "[1]");
});

for (const [allocation, reason] of [
  ["selective", "Selective school (entrance test)"],
  ["catchment_then_distance", "Catchment area applies"],
  ["nodal_point", "Distance from a fixed point"],
  ["random_by_zone", "Places by random draw"],
]) {
  test(`${allocation} explains the admissions rule without offer-day or waiting-list odds`, async (t) => {
    // Arrange
    const { view, find, tab } = await savedPlan(t, [1, 3]);
    state.byUrn.get(1).age_low = 5; // Some schools with Reception figures have this register age.
    state.laData.get("900").admissions.primary[1] = {
      years: { 2025: { max_distance: 1 }, 2026: { allocation, max_distance: 1 } },
    };
    // Act
    tab.click();
    // Assert
    for (const html of [view.markup, find("#plan-compare-wrap").innerHTML, find("#plan-outcome").innerHTML]) {
      assert.ok(html.includes(reason));
    }
    checkWaitingAdvice(view);
    assert.doesNotMatch(find("#plan-timeline").innerHTML, /Most likely/);

    // A tick needs a published sibling priority, and cannot bypass an entrance test.
    const box = find(".plan-sibling");
    box.dataset.urn = "1";
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    assert.doesNotMatch(view.markup, /95% · sibling/);
    state.laData.get("900").admissions.primary[1].years[2026].criteria = [{ label: "Siblings" }];
    tab.click();
    const priority = ["catchment_then_distance", "random_by_zone"].includes(allocation);
    assert.equal(view.markup.includes("95% · sibling"), priority);
    assert.equal(find("#plan-outcome").innerHTML.includes("Depends on"), !priority);
  });
}

test("an independent primary keeps its rank outside the council offer calculation", async (t) => {
  // Arrange
  const { find, view, tab } = await savedPlan(t, [2, 3]);
  const school = state.byUrn.get(2);
  Object.assign(school, { type_group: "Independent schools", age_low: 5 });
  school._class = classify(school);
  // Act
  tab.click();
  const outcome = find("#plan-outcome");
  // Assert
  assert.match(view.markup, /Has its own admissions/);
  assert.match(find("#plan-compare-wrap").innerHTML, /Has its own admissions/);
  assert.match(outcome.innerHTML, /1st choice, School 2 — Has its own admissions/);
  assert.match(outcome.innerHTML, /99%\+<\/strong> — your 2nd choice, School 3/);
  assert.equal(outcome["data-pct-sum"], "100.0");
});

function college(urn, age_low) {
  const school = state.byUrn.get(urn);
  Object.assign(school, { lat: 51, phase: "Not applicable", age_low, age_high: 19,
    type: "City technology college", type_group: "Independent schools" });
  school._class = classify(school);
  return school;
}

test("a city technology college without figures leaves later offers unknown", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [2, 5]);
  const school = college(2, 11);
  // Act
  tab.click();
  // Assert
  assert.equal(school._class.independent, false);
  assert.match(find("#plan-outcome").innerHTML, /2nd choice, School 5 — Depends on your 1st choice/);
});

test("a special school keeps its rank without blocking a Year 7 offer", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [2, 5, 4]);
  Object.assign(state.byUrn.get(2), { age_high: 16, _class: classify({ type: "Special school" }) });

  // Act
  tab.click();
  // Assert
  const html = find("#plan-outcome").innerHTML;
  assert.match(html, /1st choice, School 2 — Special schools have their own admissions/);
  assert.match(html, /99%\+<\/strong> — your 3rd choice, School 4/);
  assert.doesNotMatch(html, /Not known/);
});

test("the slider handles a school received before the rest of its batch", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [82005, 6]);
  state.byUrn.set(82005, { ...state.byUrn.get(2), urn: 82005, name: "New school" });
  // Act
  find("#plan-demand").edit(20);
  // Assert
  assert.equal(find("#plan-demand-label").textContent, "+20%");
  assert.match(find("#plan-outcome").innerHTML, /1st choice, New school/);
  assert.match(find('[data-chance="6"]').innerHTML, /under 1%/);
});

test("missing figures take precedence over a postcode in the list and offer", async (t) => {
  // Arrange
  const { view, find, tab } = await savedPlan(t, [2, 4]);
  delete state.laData.get("900").admissions.primary[4];
  state.home = null;
  for (const urn of [2, 4]) state.byUrn.get(urn)._dist = null;
  // Act
  tab.click();
  // Assert
  const list = view.markup.match(/<ol id="plan-list".*?<\/ol>/s)[0];
  assert.equal(list.match(/No distance figures for this intake/g)?.length, 2);
  assert.match(list, /Year 7.*Search a postcode/);
  assert.match(find("#plan-outcome").innerHTML, /We don't have Reception figures/);
});

test("a first choice ahead of all remaining chances is named even with an unknown choice", async (t) => {
  // Arrange
  const { find } = await savedPlan(t, [1, 2]);
  const sibling = find(".plan-sibling");
  sibling.dataset.urn = "1";
  // Act
  sibling.checked = true;
  sibling.dispatchEvent(new Event("change"));
  // Assert
  const outcome = find("#plan-outcome");
  assert.match(outcome.innerHTML, /Most likely: <strong>your 1st choice, School 1/);
  assert.match(outcome.innerHTML, /Not known.*2nd choice, School 2/);
  assert.match(find("#plan-timeline").innerHTML, /Most likely: your 1st choice, School 1/);
  assert.equal(outcome["data-pct-sum"], undefined);
});

test("small chances and floating point error have distinct descriptions", async (t) => {
  // Arrange
  const { planner, find, tab } = await savedPlan(t, [1]);
  const rec = state.laData.get("900").admissions.primary[1];
  rec.years[2026].max_distance = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i, i ? 1 : 0.1]));
  // Act
  tab.click();
  const html = find("#plan-outcome").innerHTML;
  // Assert
  assert.match(html, /4\.0%<\/strong> — none of these \(less than 1 in 10\)/);
  assert.equal(planner.friendlyOdds(Number.EPSILON), planner.friendlyOdds(0));
  assert.deepEqual(combineOutcomes([1 - Number.EPSILON]), { probs: [1], none: 0 });
  assert.equal(planner.friendlyOdds(0.099), "less than 1 in 10");
  assert.equal(planner.friendlyOdds(0.1), "about 1 in 10");
});

for (const file of ["admissions.json", "schools.json"]) {
  test(`a failed ${file} can be retried without removing the school or repeating successful requests`, async (t) => {
    // Arrange
    const code = file === "admissions.json" ? "904" : "905";
    const urn = Number(code) + 82000;
    state.laByCode.set(code, { name: "Example" });
    const requests = [];
    globalThis.fetch = async (url) => {
      const name = url.split("/").at(-1);
      requests.push(name);
      if (name === file && requests.filter((n) => n === file).length === 1) return { ok: false, status: 503 };
      const schools = [{ urn, name: "Example Primary", phase: "Primary", lat: 51, lon: 0 }];
      const admissions = { primary: { [urn]: cutoff(1) } };
      return { ok: true, json: () => name === "schools.json" ? schools : admissions };
    };
    const { view, find, tab } = await savedPlan(t, [urn, 3], { [urn]: code });
    await ensureLas([code]);
    tab.click();
    // Act
    const failed = view.markup;
    const outcome = find("#plan-outcome").innerHTML;
    const retry = find(".plan-retry");
    retry.dataset.urn = String(urn);
    retry.click();
    retry.click();
    const loading = find("#plan-status").textContent;
    const focused = document.activeElement;
    await ensureLas([code]);
    // Assert
    assert.match(failed, /This school couldn't be loaded\.\s*<button class="plan-retry[^>]*>Try again<\/button>.*?class="plan-remove"/s);
    assert.doesNotMatch(outcome, /No distance figures|We don't have/);
    assert.match(outcome, /Depends on your 1st choice/);
    assert.deepEqual(requests.sort(), ["schools.json", "ofsted.json", "admissions.json", file].sort());
    assert.equal(state.schools.filter((s) => s.urn === urn).length, 1);
    assert.equal(focused?.dataset.urn, String(urn));
    assert.equal(document.activeElement, find(`.plan-row[data-urn="${urn}"]`));
    assert.match(loading, /Loading…/);
    assert.match(find("#plan-status").textContent, /Example Primary.*loaded/);
    assert.match(find("#plan-outcome").innerHTML, /99%\+<\/strong> — your 1st choice, Example Primary/);
  });
}

test("a council without an optional admissions file still has schools", async (t) => {
  // Arrange
  state.laByCode.set("906", { name: "Example" });
  globalThis.fetch = async (url) => url.endsWith("admissions.json") ? { ok: false, status: 404 }
    : { ok: true, json: () => [{ urn: 82006, phase: "Primary", name: "Example Primary" }] };
  const { view } = await savedPlan(t, [82006], { 82006: "906" });
  // Act
  await ensureLas(["906"]);
  // Assert
  assert.match(view.markup, /Example Primary.*No distance figures for this intake/s);
  assert.doesNotMatch(view.markup, /Try again/);
});

test("a plan offers a retry while the council index is slow or incomplete", async (t) => {
  // Arrange
  t.mock.timers.enable({ apis: ["setTimeout"] });
  state.laByCode.clear();
  let attempts = 0;
  globalThis.fetch = async (url) => {
    const welsh = url.endsWith("wales_las.json");
    if (welsh && ++attempts === 1) return { ok: false, status: 503 };
    if (welsh && attempts === 2) return new Promise(() => {});
    const schools = [82007, 82008].map((urn) => ({ urn, name: `School ${urn}`, phase: "Primary" }));
    const index = { las: [{ la_code: welsh ? "907" : "900", name: "Example" }] };
    return { ok: true, json: () => url.endsWith("schools.json") ? schools : index };
  };
  const { view, find } = await savedPlan(t, [82007, 82008], { 82007: "907", 82008: "907" });
  // Act
  const pending = view.markup;
  await loadLaIndex();
  const error = view.markup;
  const retry = find(".plan-retry");
  retry.dataset.urn = "82007";
  retry.click();
  const retrying = view.markup;
  t.mock.timers.tick(10000);
  await nextTurn();
  const timeout = view.markup;
  const again = find(".plan-retry");
  again.dataset.urn = "82007";
  again.click();
  await nextTurn();
  // Assert
  assert.match(error, /This school couldn't be loaded.*Try again/s);
  for (const html of [pending, retrying]) {
    assert.equal(html.match(/Loading…/g)?.length, 2);
    assert.equal(html.match(/plan-remove/g)?.length, 2);
    assert.doesNotMatch(html, /couldn't be loaded/);
  }
  assert.match(timeout, /This is taking longer than usual\. <button [^>]*>Try again/s);
  assert.equal(attempts, 3);
  assert.match(view.markup, /School 82007.*School 82008/s);
  assert.equal(document.activeElement, find('.plan-row[data-urn="82007"]'));
});

test("only an age boundary rules out an intake, including for a single school", async (t) => {
  // Arrange
  const { planner, find, tab } = await savedPlan(t, [1]);
  const school = state.byUrn.get(1);
  school.age_low = 7;
  delete state.laData.get("900").admissions.primary[1];
  // Act
  tab.click();
  const junior = find("#plan-outcome").innerHTML;
  const unknown = planner.outcomeHtml([{ ...school, age_high: null }], "secondary");
  const special = planner.outcomeHtml([{ ...school, age_low: 4, _class: classify({ type: "Special" }) }], "primary");
  // Assert
  assert.match(junior, /Doesn't take Reception/);
  assert.doesNotMatch(unknown.html, /Doesn't take/);
  assert.match(special.html, /Special schools have their own admissions/);
});

test("published intakes override the register ages", async (t) => {
  // Arrange
  const { planner } = await savedPlan(t, [4]);
  const school = { ...state.byUrn.get(4), age_low: 12, age_high: 18 };
  // Act
  const reception = planner.outcomeHtml([school], "primary");
  const year7 = planner.outcomeHtml([school], "secondary");
  delete state.laData.get("900").admissions.secondary[4];
  const older = planner.outcomeHtml([school], "secondary");
  // Assert
  assert.deepEqual(reception.probs, [0]);
  assert.deepEqual(year7.probs, [1]);
  assert.match(older.html, /Doesn't take Year 7/);
});

test("a primary registered from five without figures keeps later offers unknown", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [2, 3]);
  state.byUrn.get(2).age_low = 5;
  // Act
  tab.click();
  // Assert
  assert.match(find("#plan-outcome").innerHTML, /School 2 — No distance figures.*School 3 — Depends on your 1st choice/s);
});

test("a nursery ending at five is skipped for Reception", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [2, 3]);
  Object.assign(state.byUrn.get(2), { age_low: 2, age_high: 5, _class: classify({ phase: "Nursery" }) });
  // Act
  tab.click();
  // Assert
  assert.match(find("#plan-outcome").innerHTML, /School 2 — Doesn't take Reception.*99%\+<\/strong> — your 2nd choice/s);
});

test("an unpublished band uses every group for offers and cut-offs", async (t) => {
  // Arrange
  const { planner, find } = await savedPlan(t, [1]);
  const rec = state.laData.get("900").admissions.primary[1];
  rec.years[2025] = { non_preference_offers: 2 };
  // Act
  find("#plan-band").edit("B", "change");
  // Assert
  assert.deepEqual(planner.modelForBand(rec, "B"), planner.modelForBand(rec, "unsure"));
  assert.match(find("#plan-compare-wrap").innerHTML, /0.50 mi/);
});

test("Band B and B select the same cut-offs across years", async (t) => {
  // Arrange
  const { planner, find } = await savedPlan(t, [7]);
  const rec = state.laData.get("900").admissions.primary[7];
  rec.years[2025] = { max_distance: { A: 0.2, B: 1 } };
  rec.years[2026] = { max_distance: { "Band A": 1, "Band B": 0.5 } };
  // Act
  find("#plan-band").edit("B", "change");
  const model = planner.modelForBand(rec, "B");
  // Assert
  assert.deepEqual(model.points.map((p) => p.cutoff), [1, 0.5]);
  assert.deepEqual(planner.modelForBand(rec, "Band B"), model);
  assert.match(find("#plan-compare-wrap").innerHTML, /0\.50 mi/);
  assert.match(find("#plan-outcome").innerHTML, /42\.9%/);
});

test("a second choice over half is most likely even before an unknown third", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [1, 3, 2]);
  state.laData.get("900").admissions.primary[1] = cutoff({ A: 1, B: 0.1, C: 0.1 });
  // Act
  tab.click();
  // Assert
  assert.match(find("#plan-outcome").innerHTML, /Most likely: <strong>your 2nd choice, School 3/);
  assert.match(find("#plan-timeline").innerHTML, /Most likely: your 2nd choice, School 3/);
});

test("a school missing from a later register keeps its saved name", async (t) => {
  // Arrange
  const { planner, view } = await savedPlan(t, []);
  state.byUrn.get(1).name = "Oak & Elm";
  // Act
  planner.addToPlan(1);
  state.byUrn.delete(1);
  storageEvent("plan");
  // Assert
  assert.match(view.markup, /Oak &amp; Elm is no longer in the register under this number/);
  assert.doesNotMatch(view.markup, /Try again/);
});

test("a plan row offers a retry after ten seconds and still accepts a late school", async (t) => {
  // Arrange
  t.mock.timers.enable({ apis: ["setTimeout"] });
  state.laByCode.set("908", { name: "Example" });
  const reply = Promise.withResolvers();
  globalThis.fetch = async (url) => ({ ok: true, json: () => url.endsWith("schools.json") ? reply.promise : {} });
  const { view, tab } = await savedPlan(t, [82009], { 82009: "908" });
  // Act
  t.mock.timers.tick(9000);
  tab.click();
  t.mock.timers.tick(1000);
  await nextTurn();
  const slow = view.markup;
  reply.resolve([{ urn: 82009, name: "Late school" }]);
  await nextTurn();
  // Assert
  assert.match(slow, /This is taking longer than usual\. <button [^>]*>Try again/s);
  assert.match(view.markup, /Late school/);
  assert.doesNotMatch(view.markup, /Try again/);
});

for (const file of ["schools", "boundaries", "index"]) {
  test(`a slow reply for ${file} still arrives outside the plan`, async (t) => {
    // Arrange
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const data = await import(`./state.js?slow=${file}`);
    data.state.laByCode.set("909", { name: "Example" });
    const reply = Promise.withResolvers();
    globalThis.fetch = async (url) => {
      if (url.endsWith("schools.json") || url.endsWith("england/las.json") || url.includes("boundaries")) return reply.promise;
      return { ok: true, json: () => url.endsWith("wales_las.json") ? { las: [{ la_code: "W" }] } : {} };
    };
    // Act
    const pending = file === "schools" ? data.ensureLas(["909"]) : file === "index" ? data.loadLaIndex() : data.load("uk/la_boundaries_lite.geojson");
    t.mock.timers.tick(11000);
    await nextTurn();
    reply.resolve({ ok: true, json: () => ({ schools: [{ urn: 82010 }], features: [1], las: [{ la_code: "910" }] }) });
    const result = await pending;
    // Assert
    if (file === "schools") assert.ok(data.state.byUrn.has(82010));
    if (file === "boundaries") assert.deepEqual(result?.features, [1]);
    if (file === "index") assert.deepEqual(result.map((la) => la.la_code), ["910", "W"]);
  });
}

test("a malformed school entry offers a retry that reads the file again", async (t) => {
  // Arrange
  state.laByCode.set("911", { name: "Example" });
  let attempts = 0;
  globalThis.fetch = async (url) => ({ ok: true, json: () => !url.endsWith("schools.json") ? {}
    : ++attempts === 1 ? [null] : [{ urn: 82011, name: "Recovered school" }] });
  const { view, find } = await savedPlan(t, [82011], { 82011: "911" });
  // Act
  await nextTurn();
  const failed = view.markup;
  const retry = find(".plan-retry");
  retry.dataset.urn = "82011";
  retry.click();
  await nextTurn();
  // Assert
  assert.match(failed, /Try again/);
  assert.match(view.markup, /Recovered school/);
  assert.equal(attempts, 2);
});

test("the list and shortlist show a city technology college's type", async (t) => {
  // Arrange
  const { renderShortlist } = await import("./shortlist.js");
  const { find } = await savedPlan(t, []);
  college(2, 14);
  state.shortlist.add(2);
  t.after(() => { state.shortlist.delete(2); });
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  // Act
  renderList();
  renderShortlist();
  // Assert
  for (const selector of ["#school-list", "#view-shortlist"]) {
    assert.match(find(selector).innerHTML, /City technology college/);
    assert.doesNotMatch(find(selector).innerHTML, /Independent/);
  }
});

function secondarySchool(urn, nation, age_low) {
  const school = state.byUrn.get(urn);
  delete state.laData.get("900").admissions.primary[urn];
  Object.assign(school, { phase: "Secondary", nation, lat: 56, age_low, age_high: 18 });
  school._class = classify(school);
}

function checkTimetable({ view, find }) {
  assert.match(view.markup, /What happens when/);
  assert.match(find("#plan-timeline").innerHTML, /Secondary entry.*31 October.*1 March.*Reception entry.*15 January.*16 April/s);
}

test("an empty plan still shows both timetables", async (t) => {
  // Arrange
  const choices = [];
  // Act
  const page = await savedPlan(t, choices);
  // Assert
  checkTimetable(page);
  assert.doesNotMatch(page.view.markup, /What if/);
});

test("the timetable stays while the only council loads and after it fails", async (t) => {
  // Arrange
  state.laByCode.set("912", { name: "Example" });
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  // Act
  const page = await savedPlan(t, [82016], { 82016: "912" });
  checkTimetable(page);
  await ensureLas(["912"]);
  // Assert
  assert.match(page.view.markup, /This school couldn't be loaded/);
  checkTimetable(page);
});

for (const [phase, low, high] of [
  ["Primary", 7, 11], ["Secondary", 13, 18], ["Middle deemed primary", 9, 13],
  ["Secondary", 12, 18],
]) {
  test(`a single English ${phase} school starting at ${low} keeps the timetable`, async (t) => {
    // Arrange
    const page = await savedPlan(t, [2]);
    Object.assign(state.byUrn.get(2), { phase, age_low: low, age_high: high, _class: classify({ phase, type: phase }) });
    // Act
    page.tab.click();
    // Assert
    checkTimetable(page);
    assert.match(page.view.markup, /What if.*Councils offer/s);
    checkWaitingAdvice(page.view);
  });
}

const advice = {
  Scotland: "Scotland works differently. Children usually get a place at their catchment school, and parents make a placing request for another one. The council gives the dates.",
  Wales: "Wales has its own dates. The council gives them.",
  "Northern Ireland": "Northern Ireland has its own dates and its own transfer from primary school. The Education Authority gives them.",
};

for (const [nation, words] of Object.entries(advice)) {
  test(`a plan in ${nation} gives local dates advice once and leaves out English advice`, async (t) => {
    // Arrange
    const { view, tab, find } = await savedPlan(t, [2, 3]);
    for (const urn of [2, 3]) state.byUrn.get(urn).nation = nation;
    // Act
    tab.click();
    // Assert
    assert.equal(view.markup.split(words).length, 2);
    assert.doesNotMatch(view.markup, /What if|plan-demand|plan-band|What happens when|offer day|Councils offer|Reception|Year 7/i);
    assert.equal(find("#plan-timeline").innerHTML, "");
    assert.equal(find("#plan-outcome").innerHTML, "");
  });
}

for (const [phase, label, other] of [["Primary", "P1", "S1"], ["Secondary", "S1", "P1"]]) {
  test(`a Scottish ${phase} shows only ${label} in the list and comparison`, async (t) => {
    // Arrange
    const { view, tab, find } = await savedPlan(t, [2]);
    if (phase === "Secondary") secondarySchool(2, "Scotland", 12);
    else Object.assign(state.byUrn.get(2), { nation: "Scotland", age_high: 12 });
    // Act
    tab.click();
    // Assert
    for (const html of [view.markup, find("#plan-compare-wrap").innerHTML]) {
      assert.ok(html.includes(label));
      assert.ok(!html.includes(other));
      assert.doesNotMatch(html, /Reception|Year 7|Doesn't take/);
    }
  });
}

test("a mixed plan keeps ranks and gives each nation one heading and one paragraph", async (t) => {
  // Arrange
  const page = await savedPlan(t, [2, 1, 5, 6, 7]);
  secondarySchool(2, "Scotland", 12);
  college(1, 14);
  delete state.laData.get("900").admissions.primary[1];
  Object.assign(state.byUrn.get(6), { nation: "Wales", _la: "671" });
  Object.assign(state.byUrn.get(7), { nation: "Northern Ireland", _la: "N09000001" });
  state.laByCode.set("671", { name: "West" });
  state.laData.set("671", { status: "ready" });
  // Act
  page.tab.click();
  const html = page.find("#plan-outcome").innerHTML;
  // Assert
  assert.match(html, /2nd choice, School 1 — Doesn't take Year 7/);
  assert.match(html, /3rd choice, School 5/);
  assert.doesNotMatch(html, /Depends on your 1st choice|School [267]/);
  const before = page.view.markup.split("What happens when in England")[0];
  for (const [nation, words] of Object.entries(advice)) {
    assert.equal(before.split(words).length, 2);
    assert.ok(before.includes(`<h3 class="section">${nation}</h3><p>${words}`), nation);
  }
  checkTimetable(page);
  checkWaitingAdvice(page.view);
});

test("a missing Scottish first choice leaves the English second choice estimable", async (t) => {
  // Arrange
  const code = "S12000041";
  state.laByCode.set(code, { name: "Example", nation: "Scotland" });
  state.laData.set(code, { status: "failed" });
  // Act
  const page = await savedPlan(t, [82012, 3], { 82012: code });
  // Assert
  assert.match(page.view.markup, /couldn't be loaded.*Scotland works differently/s);
  assert.match(page.find("#plan-outcome").innerHTML, /99%\+<\/strong> — your 2nd choice, School 3/);
  checkTimetable(page);
});

test("saved codes identify schools outside England even without the council index", async (t) => {
  // Arrange
  const codes = { 82013: "S12000042", 82014: "660", 82015: "N09000002" };
  // Act
  const page = await savedPlan(t, Object.keys(codes).map(Number), codes);
  // Assert
  for (const words of Object.values(advice)) assert.ok(page.view.markup.includes(words));
  assert.doesNotMatch(page.view.markup, /What happens when|What if/);
});

test("all-through comparisons use the same labels for chances and cut-offs", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [4]);
  const english = find("#plan-compare-wrap").innerHTML;
  // Act
  state.byUrn.get(4).nation = "Scotland";
  tab.click();
  const scottish = find("#plan-compare-wrap").innerHTML;
  // Assert
  assert.match(english, /Reception.*Year 7.*Latest cut-off.*Reception.*Year 7/s);
  assert.doesNotMatch(english, /P1|S1/);
  assert.match(scottish, /P1.*S1.*Latest cut-off.*P1.*S1/s);
  assert.doesNotMatch(scottish, /Reception|Year 7/);
});

test("Help me includes a start at 12 only in Scotland", async (t) => {
  // Arrange
  const { initHelpMe } = await import("./helpme.js");
  const { find } = await savedPlan(t, []);
  college(1, 11);
  college(2, 14);
  secondarySchool(3, "Scotland", 12);
  secondarySchool(4, "England", 12);
  delete state.laData.get("900").admissions.secondary[4];
  secondarySchool(6, "Wales", 11);
  secondarySchool(7, "Northern Ireland", 11);
  const body = mountGuide(find, initHelpMe);
  // Act
  throughGuide(find);
  // Assert
  for (const urn of [1, 3, 6, 7]) assert.ok(body.innerHTML.includes(`data-add="${urn}"`), `School ${urn}`);
  assert.doesNotMatch(body.innerHTML, /data-add="[24]"/);
});

/** From the first step to the list of schools, saying in step two that the home, which doesn't name its nation, is in England. */
function throughGuide(find) {
  find("#helpme-next").click();
  find("#helpme-nation").edit("England", "change");
  for (let i = 0; i < 2; i++) find("#helpme-next").click();
}

function mountGuide(find, initHelpMe) {
  document.body = { appendChild() {} };
  document.createElement = () => Object.assign(new Control(), { querySelector: find, classList: { contains: () => false } });
  find(".helpme-progress-bar").style = {};
  const body = find(".helpme-body");
  body.querySelector = find;
  body.querySelectorAll = (selector) => selector.includes("helpme-phase") ? [find("secondary")] : [];
  find("secondary").value = "secondary";
  find("#helpme-month").value = "1";
  find("#helpme-year").value = String(new Date().getFullYear() - 10);
  initHelpMe({});
  return body;
}

for (const [nation, words] of Object.entries(advice)) {
  test(`Help me uses the home's dates advice in ${nation} through to the school list`, async (t) => {
    // Arrange
    const { initHelpMe } = await import("./helpme.js");
    const { find } = await savedPlan(t, []);
    state.home.country = nation;
    secondarySchool(2, nation, 11);
    const body = mountGuide(find, initHelpMe);
    // Act
    find("#helpme-next").click();
    const card = body.innerHTML;
    find("secondary").edit("secondary", "change");
    find("#helpme-next").click();
    // Assert
    assert.ok(card.includes(words));
    if (nation === "Scotland") assert.match(card, /P1.*S1/s);
    assert.doesNotMatch(card + body.innerHTML, /Reception|Year 7|National Offer Day|31 October|15 January|helpme-month/);
    assert.match(body.innerHTML, /Nearby secondary schools.*School 2/s);
    assert.equal(find("#helpme-plan").hidden, false);
  });
}

test("the plan and Help me give a Scottish family the same paragraph", async (t) => {
  // Arrange
  const { initHelpMe } = await import("./helpme.js");
  const code = "S12000045";
  state.laByCode.set(code, { name: "Example", la_code: code, nation: "Scotland" });
  const files = {
    "schools.json": { schools: [{ urn: 82017, name: "Local school", phase: "Primary" }] },
    "admissions.json": {},
  };
  globalThis.fetch = async (url) => ({ ok: true, json: () => files[url.split("/").at(-1)] || {} });
  // Act
  const { view, find } = await savedPlan(t, [82017], { 82017: code });
  await ensureLas([code]);
  state.home.districtCode = code;
  const body = mountGuide(find, initHelpMe);
  find("#helpme-next").click();
  // Assert
  for (const html of [view.markup, body.innerHTML]) {
    assert.ok(html.includes(advice.Scotland));
    assert.doesNotMatch(html, /Reception|Year 7/);
  }
});

test("moving the pin keeps the guide's place, another nation starts it again", async (t) => {
  // Arrange
  const { initHelpMe } = await import("./helpme.js");
  const { find } = await savedPlan(t, [82017]);
  state.laByCode.set("S12000045", { name: "Example", la_code: "S12000045", nation: "Scotland" });
  state.home = { lat: 51.5, lon: 0, country: "England" };
  mountGuide(find, initHelpMe);
  const next = find("#helpme-next");
  const label = find(".helpme-step-label");
  next.click();
  assert.equal(label.textContent, "Step 2 of 6");
  // Act and assert
  setHome({ lat: 51.6, lon: 0, country: "England" });
  next.click();
  assert.equal(label.textContent, "Step 3 of 6");
  setHome({ lat: 55.9, lon: -4, country: "Scotland", districtCode: "S12000045" });
  next.click();
  assert.equal(label.textContent, "Step 2 of 3");
});

test("an empty plan goes by the nation the family lives in", async (t) => {
  // Arrange
  const { view, tab, find } = await savedPlan(t, []);
  assert.match(view.markup, /What happens when in England/); // nothing says where home is
  Object.assign(state.home, { country: "Scotland", district: "Example Isles" });
  // Act
  tab.click();
  // Assert
  assert.match(view.markup, /<h3 class="section">Scotland<\/h3><p>Scotland works differently\..*Yours is Example Isles: <a href="https:\/\/www\.mygov\.scot\//s);
  assert.doesNotMatch(view.markup, /What happens when/);
  assert.equal(find("#plan-timeline").innerHTML, "");
});

test("the dates advice links to the council finder, with the council's name where it is known", async () => {
  // Arrange
  const { datesAdvice } = await import("./admissions.js");
  // Act
  const [unnamed, named, irish] = [datesAdvice("Wales"), datesAdvice("Wales", "East & West"), datesAdvice("Northern Ireland", "Example")];
  // Assert
  assert.match(unnamed, /<a href="https:\/\/www\.gov\.wales\/find-your-local-authority"[^>]*>Find the council's website<\/a>/);
  assert.match(named, /Yours is East &amp; West: <a [^>]*>find its website<\/a>/);
  assert.doesNotMatch(irish, /<a /); // one authority for the whole nation, named in the text
  assert.equal(datesAdvice("England"), "");
});

for (const [choice, own] of [[3, "Reception"], [5, "Secondary"]]) {
  test(`a plan for ${own} alone names its favourite only on that offer day`, async (t) => {
    // Arrange
    const { find, tab } = await savedPlan(t, [choice]);
    state.byUrn.get(choice)._dist = 0.1;
    // Act
    tab.click();
    // Assert
    const [secondary, reception] = find("#plan-timeline").innerHTML.split("Reception entry");
    const [mine, theirs] = own === "Reception" ? [reception, secondary] : [secondary, reception];
    assert.match(mine, new RegExp(`Most likely: your 1st choice, School ${choice}`));
    assert.doesNotMatch(theirs, /Most likely/);
  });
}

for (const [phase, low, high, plan] of [["Special", 4, 18, true], ["Nursery", 2, 5, false], ["16 plus", 16, 18, false]]) {
  test(`a plan of only a ${phase} school tells nobody to wait for the council's offer`, async (t) => {
    // Arrange
    const { view, tab, find } = await savedPlan(t, [2]);
    Object.assign(state.byUrn.get(2), { phase, age_low: low, age_high: high, _class: classify({ phase, type: phase }) });
    // Act
    tab.click();
    // Assert
    assert.doesNotMatch(view.markup, /Councils offer|Accept the offer you get/);
    assert.match(view.markup, /not through the council's offer day\. Ask each school how to apply\./);
    assert.equal(/education, health and care plan/.test(view.markup), plan);
    assert.match(view.markup, /These dates are for Reception and Year 7 places at state schools/);
    checkTimetable({ view, find });
  });
}

for (const [allocation, pill] of [["selective", "Selective school"], ["nodal_point", "Distance from a fixed point"], ["catchment_then_distance", "Catchment area applies"], ["random_by_zone", "Places by random draw"]]) {
  test(`a sibling tick that can't change the estimate says so (${allocation})`, async (t) => {
    // Arrange
    const { view, tab } = await savedPlan(t, [3], {}, { siblings: { 3: true } });
    state.laData.get("900").admissions.primary[3].years[2026].allocation = allocation;
    // Act
    tab.click();
    // Assert
    assert.match(view.markup, new RegExp(`${pill}[^<]*\\. We can't say how much a sibling helps here; the school's policy does\\.`));
  });
}

for (const allocation of ["catchment_then_distance", "random_by_zone"]) {
  test(`a sibling's 95% resting on a row of offers is called an assumption (${allocation})`, async (t) => {
    // Arrange
    const { view, tab } = await savedPlan(t, [3], {}, { siblings: { 3: true } });
    Object.assign(state.laData.get("900").admissions.primary[3].years[2026], { allocation, criteria: [{ label: "Sibling", total: 9 }] });
    // Act
    tab.click();
    // Assert
    assert.match(view.markup, /95% · sibling.*our assumption: the council's table counts siblings who got a place, not any who were refused/s);
  });
}

test("a chance from a single year says so, one from several years doesn't", async (t) => {
  // Arrange
  const { view, tab } = await savedPlan(t, [3]);
  const record = state.laData.get("900").admissions.primary[3];
  state.byUrn.get(3)._dist = 2; // too far for a place on distance
  const reached = { max_distance: 1 };
  const pages = [{ 2026: reached }, { 2025: reached, 2026: reached }].map((years) => {
    record.years = years;
    // Act
    tab.click();
    return view.markup;
  });
  // Assert
  assert.match(pages[0], /under 1%<\/span> <span class="small muted">from 2026 offers only<\/span>/);
  assert.match(pages[1], /under 1%/);
  assert.doesNotMatch(pages[1], /offers only/);
});

test("the fuller words stand beside a school's own chance, not in the list of outcomes", async (t) => {
  // Arrange
  const { view, find, tab } = await savedPlan(t, [1, 3], {}, { siblings: { 1: true } });
  state.laData.get("900").admissions.primary[1].years[2026].criteria = [{ label: "Sibling", total: 9 }];
  // Act
  tab.click();
  // Assert
  assert.match(view.markup, /95% · sibling.*our assumption.*from 2026 offers only/s);
  assert.match(find("#plan-outcome").innerHTML, /95\.0%.*5\.0%/s);
  assert.doesNotMatch(find("#plan-outcome").innerHTML, /our assumption|offers only/);
});

const siblings = (total) => ({ label: "Children with siblings at the school", total });
for (const [name, criteria, counts] of [
  ["zero", [siblings(0)], false],
  ["no total", [siblings(null)], false],
  ["true for a total", [siblings(true)], false],
  ["text for a total", [siblings("9")], false],
  ["an endless total", [siblings(Infinity)], false],
  ["an empty entry after it", [siblings(9), null], true],
  ["an empty entry before it", [null, siblings(9)], true],
  ["an empty entry after zero", [siblings(0), null, undefined], false],
]) {
  test(`a council's sibling row is called a count only with a number in it, else the 95% rests on an assumption (${name})`, async (t) => {
    // Arrange
    const { view, tab } = await savedPlan(t, [3], {}, { siblings: { 3: true } });
    state.byUrn.get(3)._dist = 2;
    state.laData.get("900").admissions.primary[3].years[2026].criteria = criteria;
    // Act
    tab.click();
    // Assert
    assert.match(view.markup, /95% · sibling/);
    assert.equal(/council's table counts/.test(view.markup), counts);
    assert.equal(/if siblings come first here, as at most schools/.test(view.markup), !counts);
  });
}

for (const allocation of ["catchment_then_distance", "random_by_zone"]) {
  test(`a sibling row without a number isn't told as the council's count (${allocation})`, async (t) => {
    // Arrange
    const { view, find, tab } = await savedPlan(t, [3], {}, { siblings: { 3: true } });
    Object.assign(state.laData.get("900").admissions.primary[3].years[2026], { allocation, criteria: [{ label: "Sibling", total: null }] });
    // Act
    tab.click();
    // Assert
    for (const html of [view.markup, find("#plan-outcome").innerHTML]) {
      assert.match(html, /95.*if siblings come first here, as at most schools/s);
      assert.doesNotMatch(html, /council's table counts/);
    }
  });
}

test("words about a school's own chance don't stand beside a lower choice's smaller one", async (t) => {
  // Arrange and act: a sibling at each school, and school 3 reached every home as near as this.
  const { view, find } = await savedPlan(t, [1, 3], {}, { siblings: { 1: true, 3: true } });
  // Assert
  assert.match(view.markup, /data-chance="3"><span class="pill"[^>]*>99%\+<\/span> <span class="small muted">by distance alone, already more than we'd give a sibling/);
  assert.match(find("#plan-outcome").innerHTML, /5\.0%<\/strong> — your 2nd choice/);
  assert.doesNotMatch(find("#plan-outcome").innerHTML, /by distance alone/);
});

test("the plan names what doesn't come from past years, and who counts as a sibling", async (t) => {
  // Arrange and act
  const { view, find } = await savedPlan(t, [7]);
  // Assert
  assert.match(view.markup, /an estimate from past years, or our own assumption for a sibling/);
  assert.match(view.markup, /class="plan-sibling"[^>]*> sibling still at this school when your child starts</);
  assert.match(find("#plan-outcome").innerHTML, /none of these.*the council then usually offers the nearest school with space/s);
});

test("a sibling tick never lowers the chance", async (t) => {
  // Arrange
  const { view, find, tab } = await savedPlan(t, [3], {}, { siblings: { 3: true } });
  state.byUrn.get(3)._dist = 0.2; // reached in every year
  // Act
  tab.click();
  // Assert
  assert.match(view.markup, /99%\+/);
  assert.doesNotMatch(view.markup, /95%/);
  assert.match(view.markup, /by distance alone, already more than we'd give a sibling/);
  assert.match(find("#plan-outcome").innerHTML, /99%\+/);
});

test("a chosen band that a school doesn't name is not passed over in silence", async (t) => {
  // Arrange
  const { view, tab } = await savedPlan(t, [7], {}, { band: "B" });
  const { years } = state.laData.get("900").admissions.primary[7];
  const said = /counting all its groups, as none is called Band B/;
  assert.doesNotMatch(view.markup, said); // it has a B of its own
  // Act
  years[2026] = { max_distance: { "Band 1": 1, "Band 2": 0.1 } };
  tab.click();
  const numbered = view.markup;
  years[2026] = { max_distance: { "Open Places (Band A)": 0.1, "Open Places (Band B)": 1 } };
  tab.click();
  // Assert
  assert.match(numbered, said);
  assert.match(numbered, /50%/);
  assert.doesNotMatch(view.markup, said);
  assert.match(view.markup, /99%\+/); // Band B's own limit
});

test("the plan says so when this browser isn't keeping it", async (t) => {
  // Arrange
  const { planner, find } = await savedPlan(t, [1]);
  assert.match(find("#plan-saved").textContent, /^Everything is saved in this browser only\.$/);
  t.mock.method(localStorage, "setItem", () => { throw new Error("Storage unavailable"); });
  // Act
  planner.addToPlan(3);
  // Assert
  assert.match(find("#plan-saved").textContent, /isn't saving your changes.*gone when you close or reload/);
});

test("a favourite is named while a school lower in the plan is still loading", async (t) => {
  // Arrange
  state.laByCode.set("934", { name: "Example" });
  globalThis.fetch = () => new Promise(() => {});
  const { find, tab } = await savedPlan(t, [5, 93401], { 93401: "934" });
  state.byUrn.get(5)._dist = 0.1;
  // Act
  tab.click();
  // Assert
  assert.match(find("#plan-timeline").innerHTML, /Most likely: your 1st choice, School 5.*Reception entry/s);
});

test("a sibling tick keeps the higher chance at a school that reached the home every year", async (t) => {
  // Arrange and act: School 3 reached one mile, and the home is 0.6 miles away.
  const { view } = await savedPlan(t, [2, 1, 3], {}, { siblings: { 3: true } });
  // Assert
  assert.match(view.markup, /data-chance="3"><span class="pill"[^>]*>99%\+/);
});

test("the comparison tells every kind of place a school had, from its newest year with a figure", async (t) => {
  // Arrange
  const { find, tab } = await savedPlan(t, [3], {}, { band: "B" });
  const { years } = state.laData.get("900").admissions.primary[3];
  const compared = (year2026) => {
    for (const year of Object.keys(years)) delete years[year];
    Object.assign(years, { 2025: { max_distance: { A: 0.4, B: 0.7 } }, 2026: year2026 });
    tab.click();
    return find("#plan-compare-wrap").innerHTML;
  };
  // Act and assert
  assert.match(compared({ non_preference_offers: 3 }), /all offered \(2026\)/);
  assert.match(compared({ max_distance: null }), /0\.70 mi \(2025\)/);
  assert.match(compared({ max_distance: { 1: 0.4, 2: null }, all_offered: ["2"] }), /0\.70 mi \(2025\)|–/);
  find("#plan-band").edit("unsure", "change");
  assert.match(compared({ max_distance: { A: 0.4, B: null }, all_offered: ["B"] }), /0\.40 mi, all offered in some bands \(2026\)/);
});

test("the nation named in Help me holds for an empty plan too", async (t) => {
  // Arrange
  const { view, tab } = await savedPlan(t, []);
  state.home = null;
  state.livesIn = "Scotland";
  // Act
  tab.click();
  // Assert
  assert.match(view.markup, /Scotland works differently/);
  assert.doesNotMatch(view.markup, /What happens when/);
});

test("a scenario that failed to save is saved with the next edit", async (t) => {
  // Arrange
  const { planner, find } = await savedPlan(t, [3]);
  const write = localStorage.setItem;
  let broken = true;
  t.mock.method(localStorage, "setItem", (key, value) => { if (broken) throw new Error("Storage unavailable"); write(key, value); });
  const box = find(".plan-sibling");
  box.dataset.urn = "3";
  box.checked = true;
  box.dispatchEvent(new Event("change"));
  assert.match(find("#plan-saved").textContent, /isn't saving/);
  // Act
  broken = false;
  planner.addToPlan(1);
  // Assert
  assert.equal(stored("planWhatIf").siblings[3], true);
  assert.match(find("#plan-saved").textContent, /^Everything is saved/);
});

test("a school removed or cleared in another tab stays gone, even when this tab couldn't save", async (t) => {
  // Arrange
  const { planner, view } = await savedPlan(t, [1, 6]);
  const failing = t.mock.method(localStorage, "setItem", () => { throw new Error("Storage unavailable"); });
  planner.addToPlan(3);
  failing.mock.restore();
  // Act and assert: the other tab removes a school, then the family clears this site's data.
  saved.set("plan", "[6]");
  storageEvent("plan");
  assert.deepEqual(stored("plan"), [6]);
  assert.doesNotMatch(view.markup, /School [13]\b/);
  saved.clear();
  storageEvent(null);
  assert.equal(saved.has("plan"), false);
  assert.doesNotMatch(view.markup, /School [136]\b/);
});

test("a band published only under other rules doesn't take the school's estimate away", async () => {
  // Arrange
  const { modelForBand } = await import("./planner.js");
  const rec = (allocation) => ({ years: { 2025: { allocation, max_distance: { A: 0.3, B: 0.3 } }, 2026: { allocation: "distance", max_distance: 1 } } });
  // Act and assert
  for (const allocation of ["nodal_point", "selective"]) assert.equal(modelForBand(rec(allocation), "B").kind, "distance", allocation);
});

test("a church school counts in the plan by its distance, with nothing said about its faith rules", async (t) => {
  // Arrange
  const { find, tab, view } = await savedPlan(t, [3, 1]);
  Object.assign(state.byUrn.get(3), { religious_character: "Church of England", _dist: 0.1 });
  // Act
  tab.click();
  const outcome = find("#plan-outcome").innerHTML;
  // Assert
  assert.match(outcome, /Most likely: <strong>your 1st choice, School 3<\/strong> \([^)]*\)\.<\/p>/);
  assert.doesNotMatch(view.markup + outcome + find("#plan-timeline").innerHTML, /faith/);
});

test("a school whose record has no years is still in the plan, without an estimate", async (t) => {
  for (const record of [{}, { years: {} }]) {
    // Arrange
    const { tab, view } = await savedPlan(t, [3]);
    state.laData.get("900").admissions.primary[3] = record;
    // Act
    tab.click();
    // Assert
    assert.match(view.markup, /School 3.*No distance figures/s);
  }
});

test("the chance of none says that schools near each other can fill up in the same year, once two chances count", async (t) => {
  // Arrange
  const note = /none of these.*We count each school's chance on its own\. Schools near each other can fill up in the same year, so the real chance of none can be higher\./s;
  const { find, tab } = await savedPlan(t, [7, 3]);
  const { primary } = state.laData.get("900").admissions;
  primary[3] = primary[7]; // one of its two bands reaches this home
  // Act
  tab.click();
  const two = find("#plan-outcome").innerHTML;
  const one = (await savedPlan(t, [7])).find("#plan-outcome").innerHTML;
  const certain = (await savedPlan(t, [7, 3])).find("#plan-outcome").innerHTML; // school 3 reaches every home as near as this
  // Assert
  assert.match(two, /25\.0%<\/strong> — none of these/);
  assert.match(two, note);
  assert.match(one, /50\.0%<\/strong> — none of these/);
  for (const html of [one, certain]) assert.doesNotMatch(html, /can fill up in the same year/);
});

test("a plan of schools that start at another age says whom the dates are for, and keeps them", async (t) => {
  // Arrange
  const { view, find, tab } = await savedPlan(t, [2]);
  const note = /These dates are for Reception and Year 7 places\. The schools? in your plan takes? children in at another age, so ask the school or your council when to apply\./;
  const shown = (phase, low, high, more = {}) => {
    Object.assign(state.byUrn.get(2), { phase, age_low: low, age_high: high, _class: classify({ phase, type: phase }), ...more });
    tab.click();
    checkTimetable({ view, find });
    return note.test(view.markup);
  };
  // Act and assert
  assert.equal(shown("Primary", 7, 11), true);
  assert.equal(shown("Secondary", 13, 18), true);
  assert.equal(shown("Primary", 4, 11), false);
  assert.equal(shown("Secondary", 11, 18), false);
  assert.equal(shown("Special", 7, 11), false); // has its own words
  shown("Primary", 7, 11);
  emit("plan", []);
  find("[data-add]").dataset.add = "3";
  find("[data-add]").click(); // a school with a Reception class beside the junior school
  assert.doesNotMatch(view.markup, note);
});
