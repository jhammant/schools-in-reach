// The "Help me!" guide, step by step: what the family told it is kept, and it never claims more than it knows.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./fixed-clock.mjs";
import { state, classify, setHome } from "./state.js";

const kept = new Map();
globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
const { initHelpMe } = await import("./helpme.js");

const ENGLISH_HOME = { lat: 51.5, lon: 0, country: "England", districtCode: "E1", district: "Example", label: "EX1 1AA" };

class Control extends EventTarget {
  constructor(value = "") { super(); this.value = value; this.style = {}; this.dataset = {}; this.open = false; }
  classList = { contains: () => this.open, add: () => { this.open = true; }, remove: () => { this.open = false; } };
  setAttribute() {}
  focus() {}
  click() { this.dispatchEvent(new Event("click")); }
  edit(value) { this.value = value; this.dispatchEvent(new Event("change")); }
}

/** The guide's body: only the fields in its markup exist, each with the value the markup gives it, as on a real page. */
class Body extends Control {
  #html = "";
  #found = new Map();
  get innerHTML() { return this.#html; }
  set innerHTML(html) { this.#html = html; this.#found.clear(); }
  #once(key, make) {
    if (!this.#found.has(key)) this.#found.set(key, make());
    return this.#found.get(key);
  }
  querySelector(selector) {
    const id = selector.match(/^#([\w-]+)$/)?.[1];
    if (!id || !this.#html.includes(`id="${id}"`)) return null;
    return this.#once(selector, () => {
      const options = this.#html.match(new RegExp(`<select id="${id}".*?</select>`, "s"))?.[0] || "";
      const chosen = options.match(/<option(?: value="([^"]*)")? selected>([^<]*)/) || [];
      return new Control(chosen[1] ?? chosen[2] ?? "");
    });
  }
  querySelectorAll(selector) {
    if (!selector.includes("helpme-phase")) return [];
    return this.#once("phases", () => [...this.#html.matchAll(/name="helpme-phase" value="(\w+)" (checked)?/g)]
      .map(([, value, checked]) => Object.assign(new Control(value), { checked: Boolean(checked) })));
  }
}

/** One open guide on a fresh page. */
function guide({ home = null, livesIn = "", schools = [], admissions = {}, status = "ready", applyPostcode } = {}) {
  state.home = home;
  state.livesIn = livesIn;
  state.schools = schools.map((s) => ({ ...s, _class: classify(s) }));
  state.byUrn = new Map(state.schools.map((s) => [s.urn, s]));
  state.las = [{ la_code: "E1", name: "Example" }];
  state.laByCode = new Map([["E1", state.las[0]]]);
  state.laData = status ? new Map([["E1", { status, admissions }]]) : new Map();
  const body = new Body();
  const parts = new Map([[".helpme-body", body]]);
  const sheet = Object.assign(new Control(), {
    querySelector(selector) {
      if (!parts.has(selector)) parts.set(selector, new Control());
      return parts.get(selector);
    },
    querySelectorAll: () => [],
  });
  const made = [new Control(), new Control(), sheet];
  const [button] = made;
  globalThis.window = new EventTarget();
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
  globalThis.location = { href: "https://example.org/" };
  globalThis.history = { pushState() {}, back() {} };
  globalThis.requestAnimationFrame = () => {};
  globalThis.document = { createElement: () => made.shift(), body: Object.assign(new Control(), { appendChild() {} }), querySelector: () => null };
  initHelpMe({ selectSchool() {}, applyPostcode, async applyHome() {} });
  button.click();
  const field = (selector) => body.querySelector(selector);
  return {
    body, field,
    next: () => sheet.querySelector("#helpme-next").click(),
    back: () => sheet.querySelector("#helpme-back").click(),
    label: () => sheet.querySelector(".helpme-step-label").textContent,
    lives(nation) { field("#helpme-nation").edit(nation); },
    choose(phase) {
      const radios = body.querySelectorAll("helpme-phase");
      for (const radio of radios) radio.checked = radio.value === phase;
      radios.find((radio) => radio.value === phase).dispatchEvent(new Event("change"));
    },
    born(month, year) { field("#helpme-month").edit(month); field("#helpme-year").edit(year); },
    open: () => button.click(),
    close: () => sheet.querySelector(".helpme-x").click(),
  };
}

const primary = (urn, extra = {}) => ({ urn, name: `Primary ${urn}`, phase: "Primary", age_low: 4, age_high: 11, lat: 51.5, lon: 0, _la: "E1", _dist: 0.4, ...extra });
const secondary = (urn, extra = {}) => ({ urn, name: `Secondary ${urn}`, phase: "Secondary", age_low: 11, age_high: 18, lat: 51.5, lon: 0, _la: "E1", _dist: 0.4, ...extra });

test("moving the pin keeps the birth month and year already given", () => {
  // Arrange
  const page = guide({ home: ENGLISH_HOME });
  page.next();
  page.born("4", "2023");
  // Act
  setHome({ ...ENGLISH_HOME, lat: 51.51 });
  // Assert
  assert.deepEqual([page.field("#helpme-month").value, page.field("#helpme-year").value], ["4", "2023"]);
  assert.match(page.field("#helpme-entry").innerHTML, /2027/);
  page.close();
});

test("a postcode found after the family has moved on doesn't take them back", async () => {
  // Arrange
  const found = Promise.withResolvers();
  const page = guide({ applyPostcode: () => found.promise });
  page.field("#helpme-postcode").value = "EX1 1AA";
  page.field("#helpme-form").dispatchEvent(new Event("submit"));
  page.next();
  page.lives("England");
  page.next();
  assert.equal(page.label(), "Step 3 of 6");
  // Act
  found.resolve(true);
  await new Promise(setImmediate);
  // Assert
  assert.equal(page.label(), "Step 3 of 6");
  page.close();
});

test("a search that a newer one replaced isn't told as a wrong postcode", async () => {
  // Arrange
  const page = guide({ applyPostcode: async () => null });
  const said = page.field("#helpme-msg");
  page.field("#helpme-postcode").value = "EX1 1AA";
  // Act
  page.field("#helpme-form").dispatchEvent(new Event("submit"));
  await new Promise(setImmediate);
  // Assert
  assert.doesNotMatch(said.textContent, /couldn't find/);
  page.close();
});

test("a postcode service that is down isn't told as a wrong postcode, a wrong postcode still is", async () => {
  for (const [applyPostcode, words] of [
    [async (_, explain) => { explain("The postcode service didn't respond. Please try again."); return false; }, /^The postcode service didn't respond\. Please try again\.$/],
    [async () => false, /^We couldn't find that postcode\. Check it and try again\.$/],
  ]) {
    // Arrange
    const page = guide({ applyPostcode });
    const said = page.field("#helpme-msg");
    page.field("#helpme-postcode").value = "EX1 1AA";
    // Act
    page.field("#helpme-form").dispatchEvent(new Event("submit"));
    await new Promise(setImmediate);
    // Assert
    assert.match(said.textContent, words);
    page.close();
  }
});

test("a home whose nation isn't known is asked for, and gets that nation's guide", () => {
  // Arrange
  const page = guide({ home: { lat: 55.9, lon: -4, label: "your pin" } });
  page.next();
  assert.match(page.body.innerHTML, /Where in the UK do you live\?/);
  assert.equal(page.field("#helpme-nation").value, ""); // nothing is chosen for them
  page.next();
  assert.match(page.label(), /^Step 2/); // nor taken for granted
  assert.doesNotMatch(page.body.innerHTML, /helpme-month|Scotland works/);
  // Act
  page.field("#helpme-nation").edit("Scotland");
  // Assert
  assert.equal(page.label(), "Step 2 of 3");
  assert.match(page.body.innerHTML, /Scotland works differently/);
  assert.doesNotMatch(page.body.innerHTML, /helpme-month/);
  assert.equal(state.livesIn, "Scotland"); // My plan reads it too
  page.next();
  assert.doesNotMatch(page.body.innerHTML, /31 October|15 January/);
  page.close();
});

test("a home in a known nation isn't asked where it is", () => {
  const page = guide({ home: ENGLISH_HOME });
  page.next();
  assert.doesNotMatch(page.body.innerHTML, /Where in the UK/);
  page.close();
});

test("Secondary chosen without a birth date gives the secondary link and secondary schools", () => {
  // Arrange
  const page = guide({ home: ENGLISH_HOME, schools: [primary(1), secondary(2)] });
  page.next();
  // Act
  page.choose("secondary");
  page.next();
  const apply = page.body.innerHTML;
  page.next();
  // Assert
  assert.match(apply, /apply-for-secondary-school-place/);
  assert.match(page.body.innerHTML, /Secondary 2/);
  assert.doesNotMatch(page.body.innerHTML, /Primary 1/);
  page.close();
});

test("without a home no school is called near", () => {
  // Arrange
  const page = guide({ schools: [primary(1, { _dist: null })] });
  // Act
  page.next();
  page.lives("England");
  page.next();
  page.next();
  // Assert
  assert.equal(page.label(), "Step 4 of 6");
  assert.match(page.body.innerHTML, /Go back to the first step and give your postcode/);
  assert.doesNotMatch(page.body.innerHTML, /Primary 1|nearest/);
  page.close();
});

for (const [name, setup, sees] of [
  ["failed to load", { status: "failed" }, /We couldn't load the figures\. <button [^>]*data-retry-la="E1"[^>]*>Try again/],
  ["are for schools that don't go by distance alone", { admissions: { primary: { 1: { years: { 2026: { allocation: "random_by_zone" } } } } } }, /don't share out their places by distance alone, or have no distance figures/],
  ["are still loading", { status: null, schools: [] }, /Loading the schools near you…/],
]) {
  test(`the guide says when a council's figures ${name}`, () => {
    // Arrange
    const page = guide({ home: ENGLISH_HOME, schools: [primary(1)], ...setup });
    // Act
    for (let i = 0; i < 3; i++) page.next();
    // Assert
    assert.match(page.body.innerHTML, sees);
    assert.doesNotMatch(page.body.innerHTML, /We don't have past cut-off figures for your council yet/);
    page.close();
  });
}

test("a council we have no figures for is still told as one", () => {
  const page = guide({ home: ENGLISH_HOME, schools: [primary(1)], admissions: null });
  for (let i = 0; i < 3; i++) page.next();
  assert.match(page.body.innerHTML, /We don't have past cut-off figures for your council yet/);
  page.close();
});

test("only a school whose places reached the family in more than one year is very likely, and a safety net", () => {
  // Arrange
  const reached = { max_distance: 2 };
  const one = { years: { 2026: reached } };
  const two = { years: { 2025: reached, 2026: reached } };
  const newest = { years: { 2021: { max_distance: 0.1 }, 2026: reached } }; // 81%, all of it from 2026
  const list = (admissions) => {
    const page = guide({ home: ENGLISH_HOME, schools: Object.keys(admissions).map((urn) => primary(Number(urn))), admissions: { primary: admissions } });
    for (let i = 0; i < 3; i++) page.next();
    page.close();
    return page.body.innerHTML;
  };
  // Act
  const [single, several, both, late] = [{ 1: one }, { 1: two }, { 1: one, 2: two }, { 1: newest }].map(list);
  // Assert
  assert.match(single, /from 2026 offers only/);
  assert.match(late, /81% chance/);
  for (const page of [single, late]) {
    assert.match(page, /Good chance, going by one year/);
    assert.doesNotMatch(page, /Very likely|is a good safety net/);
  }
  assert.match(several, /Very likely.*One of these is a good safety net/);
  assert.doesNotMatch(several, /going by one year/);
  assert.match(both, /Very likely.*Primary 2.*Good chance, going by one year.*Primary 1/s);
});

test("a school for girls or for boys says so in the guide", () => {
  // Arrange
  const rec = { years: { 2025: { max_distance: 2 }, 2026: { max_distance: 2 } } };
  const schools = [secondary(1, { gender: "Girls" }), secondary(2, { gender: "Mixed" }), secondary(3, { gender: null })];
  const page = guide({ home: ENGLISH_HOME, schools, admissions: { secondary: { 1: rec, 2: rec, 3: rec } } });
  page.next();
  page.choose("secondary");
  // Act
  page.next();
  page.next();
  // Assert
  const lines = [...page.body.innerHTML.matchAll(/<strong>(Secondary \d)<\/strong>\s*<span>([^<]*)/g)].map(([, name, line]) => `${name}: ${line}`);
  assert.match(lines.find((line) => line.startsWith("Secondary 1")), /Example · Girls · /);
  assert.doesNotMatch(lines.filter((line) => !line.startsWith("Secondary 1")).join(), /Mixed|null|Girls/);
  page.close();
});

test("the nation a family names belongs to that home: the next one is asked about again", () => {
  // Arrange
  const page = guide({ home: { lat: 55.9, lon: -4, label: "your pin" } });
  page.next();
  page.lives("Scotland");
  page.next();
  // Act
  setHome({ lat: 54.6, lon: -5.9, label: "your pin" });
  // Assert
  assert.equal(state.livesIn, "");
  page.next(); // the guide starts again
  assert.equal(page.label(), "Step 2 of 6");
  assert.equal(page.field("#helpme-nation").value, "");
  page.lives("Wales");
  setHome({ ...state.home }); // the same place again
  assert.equal(state.livesIn, "Wales");
  page.close();
});

test("a home that doesn't say its nation starts another nation's guide again, and asks", () => {
  // Arrange
  const page = guide({ home: { lat: 55.9, lon: -4, country: "Scotland" }, schools: [primary(1)] });
  page.next();
  page.choose("secondary");
  page.next();
  page.close();
  // Act
  setHome({ lat: 55.91, lon: -4, label: "your pin" });
  page.open();
  // Assert
  assert.equal(page.label(), "Step 1 of 6");
  page.next();
  assert.match(page.body.innerHTML, /Where in the UK do you live\?/);
  page.close();
});

test("the front page doesn't promise every nation the same steps and dates", async () => {
  // Arrange
  const { readFile } = await import("node:fs/promises");
  // Act
  const note = (await readFile(new URL("../index.html", import.meta.url), "utf8")).match(/plan-cta-note">([^<]*)/)[1];
  // Assert
  assert.doesNotMatch(note, /six|your dates/i);
});

test("closing the guide leaves no birth date behind", () => {
  // Arrange
  const page = guide({ home: ENGLISH_HOME });
  page.next();
  page.born("4", "2023");
  // Act
  page.close();
  page.open();
  // Assert
  assert.deepEqual([page.field("#helpme-month").value, page.field("#helpme-year").value], ["", ""]);
  page.close();
});

test("a Scottish council that failed to load is named beside the schools that did", () => {
  // Arrange
  const page = guide({ home: { ...ENGLISH_HOME, country: "Scotland" }, schools: [primary(1)], status: "failed" });
  // Act
  page.next();
  page.next();
  // Assert
  assert.match(page.body.innerHTML, /Try again<\/button>.*Primary 1/s);
  page.close();
});

test("a school we can't estimate isn't said to lack figures", () => {
  // Arrange
  const rec = { years: { 2025: { max_distance: 2 }, 2026: { max_distance: 2 } } };
  const drawn = { years: { 2026: { allocation: "random_by_zone" } } };
  const page = guide({ home: ENGLISH_HOME, schools: [primary(1), primary(2)], admissions: { primary: { 1: rec, 2: drawn } } });
  // Act
  for (let i = 0; i < 3; i++) page.next();
  // Assert
  assert.match(page.body.innerHTML, /or their places don't go by distance alone/);
  assert.doesNotMatch(page.body.innerHTML, /We don't have figures for these|nearly every past offer day|usually name six schools/);
  page.close();
});

test("after offer day the last step no longer announces it", (t) => {
  // Arrange
  t.after(() => { globalThis.Date = FixedDate; });
  const FixedDate = Date;
  globalThis.Date = class extends FixedDate { constructor(...args) { super(...(args.length ? args : [2027, 4, 10])); } };
  const page = guide({ home: ENGLISH_HOME });
  page.next();
  page.born("4", "2023");
  // Act
  for (let i = 0; i < 4; i++) page.next();
  // Assert
  assert.match(page.body.innerHTML, /If you haven't applied yet/);
  assert.doesNotMatch(page.body.innerHTML, /National Offer Day/);
  page.close();
});

test("offer day has a sentence of its own, and only from the next day is it over", (t) => {
  // Arrange
  const FixedDate = Date;
  t.after(() => { globalThis.Date = FixedDate; });
  const lastStep = (day) => {
    globalThis.Date = class extends FixedDate { constructor(...args) { super(...(args.length ? args : [2027, 3, day, 0, 30])); } };
    const page = guide({ home: ENGLISH_HOME });
    page.next();
    page.born("4", "2023");
    for (let i = 0; i < 4; i++) page.next();
    page.close();
    return page.body.innerHTML;
  };
  // Act
  const [before, day, after] = [15, 16, 17].map(lastStep);
  // Assert
  assert.match(before, /National Offer Day, /);
  assert.match(day, /Today is National Offer Day/);
  assert.doesNotMatch(before + after, /Today is National Offer Day/);
  assert.match(after, /If you haven't applied yet/);
});

