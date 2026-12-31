// The "Your application" box on the How to apply page, run as the page runs it: which schools go on the council's form.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import "./fixed-clock.mjs";

const page = await readFile(new URL("../apply.html", import.meta.url), "utf8");
const script = page.match(/<script type="module">([^]*?)<\/script>/)[1]
  .replace(/"\.\/js\/(\w+\.js)"/g, (_, file) => JSON.stringify(new URL(file, import.meta.url).href));

const SCHOOLS = [
  { urn: 1, name: "Church Lane Primary", phase: "Primary", type_group: "Academies" },
  { urn: 2, name: "Hill Special", phase: "Not applicable", type_group: "Special schools" },
  { urn: 3, name: "Park Sixth Form", phase: "16 plus", type_group: "Academies" },
  { urn: 4, name: "Mill Secondary", phase: "Secondary", type_group: "Academies" },
  { urn: 5, name: "Hall All-through", phase: "All-through", type_group: "Academies" },
  { urn: 6, name: "Vale Middle", phase: "Middle deemed secondary", type_group: "Academies" },
  { urn: 7, name: "Ash Academy", phase: "Secondary", type_group: "Academies" }, // its council publishes Reception figures too
];

/** The box for a family with these schools in their plan. */
let visit = 0;
async function box(plan, extra = {}, answer = () => undefined) {
  const kept = { home: { lat: 51, lon: 0, label: "EX1 1AA", districtCode: "E1" }, plan, planLa: Object.fromEntries(plan.map((urn) => [urn, "950"])), ...extra };
  globalThis.localStorage = { getItem: (key) => (key in kept ? JSON.stringify(kept[key]) : null), setItem() {} };
  const parts = new Map();
  globalThis.window = { isSecureContext: false };
  globalThis.document = {
    querySelectorAll: () => [],
    getElementById: (id) => parts.get(id) ?? parts.set(id, { innerHTML: "", textContent: "", hidden: true }).get(id),
  };
  globalThis.fetch = async (url) => answer(url) ?? ({ ok: true, json: async () => (url.endsWith("england/las.json") ? { las: [{ la_code: "950", name: "Example", lad_codes: ["E1"] }] } : url.endsWith("schools.json") ? { schools: SCHOOLS } : url.endsWith("admissions.json") ? { primary: { 7: {} }, secondary: { 7: {} } } : {}) });
  await import(`data:text/javascript,${encodeURIComponent(script)}//${++visit}`);
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  assert.equal(parts.get("yours").hidden, !kept.home);
  const html = parts.get("yours-body").innerHTML;
  return { html, line: parts.get("deadline-line").textContent, form: [...(html.match(/<ol class="plan-list">.*?<\/ol>/s)?.[0] ?? "").matchAll(/<strong>([^<]*)/g)].map(([, name]) => name) };
}

test("special schools and sixth forms are told apart from the schools on the council's form", async () => {
  // Act
  const { html, form } = await box([2, 1, 3, 4]);
  // Assert
  assert.deepEqual(form, ["Church Lane Primary", "Mill Secondary"]);
  assert.match(html, /Not on the council's form: <strong>Hill Special<\/strong> \(Example, your 1st choice\), <strong>Park Sixth Form<\/strong> \(Example, your 3rd choice\)\. Ask each of these schools how to apply\./);
  assert.match(html, /You apply through <strong>Example<\/strong>/);
});

test("a plan without such schools reads as it did, one with nothing else has no form to fill in", async () => {
  // Act
  const [usual, only] = [await box([1, 4, 99]), await box([2])];
  // Assert
  assert.deepEqual(usual.form, ["Church Lane Primary", "Mill Secondary", "School 99"]); // one we can't name stays on the list
  assert.doesNotMatch(usual.html, /Not on the council's form/);
  assert.match(only.html, /Hill Special<\/strong> \(Example, your 1st choice\)\. Ask this school how to apply\./);
  assert.doesNotMatch(only.html, /You apply through|<ol|Application submitted/);
});

test("primary and secondary schools in one plan get a word about one form for each child", async () => {
  // Arrange
  const note = /both primary and secondary schools\. If they're for two children, each child needs a form of their own\.<\/p>/;
  // Act
  const [both, one, own] = [await box([1, 4]), await box([4, 99]), await box([2, 4])];
  // Assert
  assert.match(both.html, note);
  assert.deepEqual(both.form, ["Church Lane Primary", "Mill Secondary"]); // the family sorts them out
  for (const { html } of [one, own]) assert.doesNotMatch(html, /two children/);
});

test("the council's own offer is told as the usual one", async () => {
  // Arrange
  const faq = await readFile(new URL("../faq.html", import.meta.url), "utf8");
  // Assert
  assert.match(page, /the council usually allocates the nearest school with space/);
  assert.match(faq, /your council usually offers you the nearest school with a space/);
});

// The clock stands at 10 December 2026: the secondary deadline has passed, the primary one is to come.
const LATE = "if you haven't applied, apply now";
const PRIMARY = "<strong>Example</strong> by <strong>15 January 2027</strong>, listing these";
const SECONDARY = `<strong>Example</strong> (the deadline was <strong>31 October 2026</strong>: ${LATE}), listing these`;
// Side by side and in the same bold, the overdue one first, and neither told as theirs.
const BOTH = `<li>For secondary places it was <strong>31 October 2026</strong>: ${LATE}.</li><li>For primary places it is <strong>15 January 2027</strong>.</li></ul>`;
const BOTH_LINE = /^Your deadline in England depends on the place your child needs\. For secondary places it was 31 October 2026: if you haven't applied, apply now .* 1 March 2027\. For primary places it is 15 January 2027, and offers come on 16 April 2027\.$/;
for (const [name, plan, when, line] of [
  ["only primary schools", [1], PRIMARY, /^You're looking at primary places, so your deadline is 15 January 2027 and offers come on 16 April 2027\.$/],
  ["a primary and a special school", [1, 2], PRIMARY, /^You're looking at primary places, /],
  ["only secondary schools", [4], SECONDARY, /^You're looking at secondary places\. The deadline was 31 October 2026: if you haven't applied, apply now .* Offers come on 1 March 2027\.$/],
  ["both", [1, 4], BOTH, BOTH_LINE],
  ["an all-through school", [5], BOTH, BOTH_LINE],
  ["a middle school", [6], BOTH, BOTH_LINE],
  ["secondary schools and an all-through school", [4, 7, 5], BOTH, BOTH_LINE],
  ["secondary schools and a middle school", [4, 6], BOTH, BOTH_LINE],
  ["a primary and an all-through school", [1, 5], BOTH, BOTH_LINE],
  ["a school with figures for both intakes", [7], BOTH, BOTH_LINE],
  ["a school that didn't load", [99], BOTH, BOTH_LINE],
]) {
  test(`the deadline follows the schools in the plan, whatever the map last showed: ${name}`, async () => {
    for (const phase of ["primary", "secondary"]) {
      // Act
      const page = await box(plan, { phase });
      // Assert
      assert.match(page.html, /You apply through <strong>Example<\/strong>/);
      assert.ok(page.html.includes(when), page.html);
      assert.doesNotMatch(page.html + page.line, /will be late/); // a family that applied on time reads this too
      assert.match(page.line, line);
      assert.match((await box(plan, { phase, home: null })).line, line); // the line needs no postcode
    }
  });
}

test("an empty plan names both deadlines, and says which has passed", async () => {
  for (const phase of ["primary", "secondary"]) {
    // Act
    const { line } = await box([], { phase });
    // Assert
    assert.match(line, BOTH_LINE);
  }
});

/** Runs `act` as if it were that day. */
async function on(day, act) {
  const Clock = globalThis.Date;
  globalThis.Date = class extends Clock { constructor(...args) { super(...(args.length ? args : [...day, 9])); } };
  try { return await act(); } finally { globalThis.Date = Clock; }
}

test("from 16 January the primary deadline is told as passed", async () => {
  // Act
  const [one, both] = await on([2027, 0, 16], async () => [await box([1]), await box([1, 4])]);
  // Assert
  assert.match(one.html, /\(the deadline was <strong>15 January 2027<\/strong>: if you haven't applied, apply now\)/);
  assert.match(both.html, /For primary places it was <strong>15 January 2027<\/strong>: if you haven't applied, apply now\./);
  for (const { html, line } of [one, both]) {
    assert.match(line, /was 15 January 2027/);
    assert.doesNotMatch(html + line, /by <strong>|(deadline|it) is/);
  }
});

const ENGLISH_DATE = /15 January|31 October|16 April|1 March/;
const NATIONS = [["Wales", "681", "W06000015", "Cardiff"], ["Scotland", "S12000036", "S12000036", "City of Edinburgh"], ["Northern Ireland", "N09000003", "N09000003", "Belfast"]];
for (const [nation, code, districtCode, district] of NATIONS) {
  const theEA = nation === "Northern Ireland" && "the Education Authority";
  test(`a home in ${nation} without an English school gets none of England's dates`, async () => {
    for (const country of [nation, undefined]) { // a home saved without its nation is known by its council
      const home = { lat: 51, lon: 0, label: "XX1 1XX", districtCode, district, country };
      for (const [plan, la] of [[[1, 4], code], [[], code]]) {
        // Act
        const { html, line, form } = await box(plan, { home, planLa: Object.fromEntries(plan.map((urn) => [urn, la])) });
        // Assert
        assert.doesNotMatch(html + line, ENGLISH_DATE);
        assert.equal(line, `${nation} has its own dates, not England's: ask ${theEA || "your council"} for them.`);
        assert.equal(form.length, plan.length); // the list stays
        if (plan.length) assert.ok(html.includes(`${nation} has its own dates and forms, not England's. Ask ${theEA || `your council (<strong>${district}</strong>)`} when and how to apply.`), html);
      }
    }
  });

  test(`a home in ${nation} reads an English school's closing date as that school's`, async () => {
    // Arrange
    const home = { lat: 51, lon: 0, label: "XX1 1XX", districtCode, district };
    // Act
    const one = await box([4, 1], { home, planLa: { 4: code, 1: "950" } });
    const two = await box([1, 4], { home });
    // Assert
    assert.ok(one.html.includes("<p>For <strong>Church Lane Primary</strong> in England the closing date is <strong>15 January 2027</strong> for primary places.</p>"), one.html);
    assert.match(one.html, /has its own dates and forms, not England's\. Ask .* when and how to apply\./);
    assert.match(one.html, /<li><strong>Church Lane Primary<\/strong> — Example<\/li>/);
    assert.match(one.line, /^.* has its own dates, not England's: ask .* for them\. For the school in England the closing date is 15 January 2027 for primary places\.$/);
    assert.match(two.line, /For the schools in England the closing date was 31 October 2026 for secondary places \(if you haven't applied, apply now\) and is 15 January 2027 for primary places\.$/);
    for (const { html, line } of [one, two]) assert.doesNotMatch(html + line, /your deadline|You apply through/i);
  });

  test(`schools in ${nation} get none of England's dates, and those in England keep theirs`, async () => {
    // Act
    const only = await box([1, 4], { planLa: { 1: code, 4: code } });
    const noHome = await box([1], { planLa: { 1: code }, home: null });
    const mixed = await box([1, 4], { planLa: { 1: "950", 4: code } });
    // Assert
    const ask = `ask ${theEA || "the council there"}`;
    assert.doesNotMatch(only.html + only.line + noHome.line, ENGLISH_DATE);
    for (const { line } of [only, noHome]) assert.equal(line, `${nation} has its own dates, not England's: ${ask} for them.`);
    assert.ok(only.html.includes(`In ${nation}: <strong>Church Lane Primary</strong> (your 1st choice), <strong>Mill Secondary</strong> (your 2nd choice). ${nation} has its own dates and forms, not England's: ${ask} when and how to apply.`), only.html);
    assert.ok(mixed.html.includes(PRIMARY) && mixed.html.includes(`In ${nation}: <strong>Mill Secondary</strong> (your 2nd choice).`), mixed.html);
    assert.deepEqual(mixed.form, ["Church Lane Primary"]);
    assert.match(mixed.line, /own dates, not England's: .* You're looking at primary places, so your deadline is 15 January 2027/);
  });
}

test("the box shows while the councils' figures are on their way, and its date follows", async () => {
  // Arrange
  let arrive; // files are fetched once, so a council of its own
  const figures = new Promise((resolve) => { arrive = resolve; });
  // Act
  const early = await box([1], { planLa: { 1: "952" } }, (url) => (url.endsWith("admissions.json") ? figures : undefined)); // box() checks that it is visible
  const part = globalThis.document.getElementById("yours-body");
  const line = globalThis.document.getElementById("deadline-line");
  arrive({ ok: true, json: async () => ({}) });
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  // Assert
  assert.deepEqual(early.form, ["Church Lane Primary"]);
  assert.match(early.html, /You apply through <strong>Example<\/strong>\. Looking up your deadline…/);
  assert.equal(early.line, "Looking up your deadline…");
  assert.doesNotMatch(early.html, ENGLISH_DATE);
  assert.match(line.textContent, /^You're looking at primary places/);
  assert.ok(part.innerHTML.includes(PRIMARY), part.innerHTML);
});

test("without the councils' figures we can't tell whom a school takes, so both dates show", async (t) => {
  // Arrange
  t.mock.method(console, "warn", () => {});
  // Act
  const { html, line } = await box([7], { planLa: { 7: "953" } }, (url) => (url.endsWith("admissions.json") ? { ok: false, status: 500 } : undefined));
  // Assert
  assert.ok(html.includes(BOTH), html);
  assert.match(line, BOTH_LINE);
});

test("without the councils' figures a plan of primary schools keeps its one date", async (t) => {
  // Arrange
  t.mock.method(console, "warn", () => {});
  // Act
  const { html, line } = await box([1], { planLa: { 1: "954" } }, (url) => (url.endsWith("admissions.json") ? { ok: false, status: 500 } : undefined));
  // Assert
  assert.ok(html.includes(PRIMARY), html);
  assert.match(line, /^You're looking at primary places/);
});

test("a school whose council isn't known gives a home outside England no English date", async () => {
  // Arrange
  const home = { lat: 51, lon: 0, label: "XX1 1XX", districtCode: "W06000015", district: "Cardiff" };
  // Act
  const { html, line, form } = await box([1], { home, planLa: {} });
  // Assert
  assert.doesNotMatch(html + line, ENGLISH_DATE);
  assert.doesNotMatch(html + line, /in England/);
  assert.deepEqual(form, ["School 1"]);
});

test("a schools file of the wrong shape doesn't leave step 7 looking", async () => {
  // Act
  const { html, line } = await box([1], { planLa: { 1: "955" } }, (url) => (url.endsWith("schools.json") ? { ok: true, json: async () => ({ schools: {} }) } : undefined));
  // Assert
  assert.match(line, BOTH_LINE);
  assert.ok(html.includes(BOTH), html);
});

test("the primary guide doesn't call every application late after the deadline", async () => {
  // Act
  const guide = await readFile(new URL("../primary.html", import.meta.url), "utf8");
  // Assert
  assert.doesNotMatch(guide, /your application will be late/);
});

test("offers come until offer day and came after it", async () => {
  // Act
  const [day, after] = [await on([2027, 2, 1], () => box([4])), await on([2027, 2, 2], () => box([1, 4]))];
  // Assert
  assert.match(day.line, /Offers come on 1 March 2027/);
  assert.match(after.line, /Offers came on 1 March 2027\..*Offers come on 16 April 2027/);
});

test("after the last offer day the page asks for new dates and names no old ones", async () => {
  // Arrange
  const body = page.split("<main")[1].split("<script")[0].replace(/<!--[^]*?-->/g, "");
  const dated = [/<div class="now" id="now">[^]*?<\/div>/, /<span id="dates">For .*?<strong>31 October 2026<\/strong>\.<\/span>(?=<span id="dates-over" hidden>)/];
  const hidden = () => ["now", "dates", "now-over", "dates-over"].map((id) => globalThis.document.getElementById(id).hidden);
  // Act
  const last = await on([2027, 3, 16], async () => ({ ...await box([1, 4]), hidden: hidden() }));
  const over = await on([2027, 3, 17], async () => ({ ...await box([1, 4]), hidden: hidden() }));
  // Assert
  assert.match(last.html, /15 January 2027/);
  assert.match(over.html, /You apply through <strong>Example<\/strong>\. The dates for September 2028 aren't on this page yet: ask your council\./);
  assert.equal(over.form.length, 2);
  assert.doesNotMatch(over.html + over.line, ENGLISH_DATE);
  assert.deepEqual([last.hidden, over.hidden], [[false, false, true, true], [true, true, false, false]]);
  assert.match(body, /<div class="now" id="now-over" hidden>\s*<h2>This page needs the dates for September 2028<\/h2>/);
  for (const part of dated) assert.match(body, part);
  assert.doesNotMatch(dated.reduce((rest, part) => rest.replace(part, ""), body), /(January|October|April|March) 20\d\d/); // nothing dated is left outside them
});

test("a plan with only special schools or sixth forms sends the family to the schools for their dates", async () => {
  // Act
  const { html, line } = await box([2, 3]);
  // Assert
  assert.equal(line, "Schools that aren't on the council's form have their own dates: ask each of them.");
  assert.doesNotMatch(html + line, ENGLISH_DATE);
});

test("an empty value kept for the plan's councils doesn't stop the page", async () => {
  // Act
  const { html, line } = await box([1], { planLa: null });
  // Assert
  assert.match(html, /You apply through <strong>Example<\/strong>/);
  assert.match(line, BOTH_LINE);
});

test("schools that didn't load are tried again with the next look-up", async (t) => {
  // Arrange: the connection is down while the page opens, then the family uses its location.
  const kept = { plan: [1], planLa: { 1: "951" } };
  globalThis.localStorage = { getItem: (key) => (key in kept ? JSON.stringify(kept[key]) : null), setItem() {} };
  const parts = new Map();
  const part = (id) => parts.get(id) ?? parts.set(id, Object.assign(new EventTarget(), { innerHTML: "", textContent: "", hidden: true, removeAttribute() {}, setAttribute() {} })).get(id);
  globalThis.document = { querySelectorAll: () => [], getElementById: part };
  let up = false;
  t.mock.method(console, "warn", () => {});
  globalThis.fetch = async (url) => {
    if (!up) throw new Error("offline");
    return { ok: true, json: async () => (url.endsWith("schools.json") ? { schools: SCHOOLS } : {}) };
  };
  let use;
  globalThis.takeFill = (options) => { use = options.use; };
  const opened = script.replace(/import \{ wireLocate, savedHome \} from [^\n]*/, "const wireLocate = (_, options) => globalThis.takeFill(options), savedHome = () => null;");
  // Act
  await import(`data:text/javascript,${encodeURIComponent(opened)}//${++visit}`);
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  const before = part("deadline-line").textContent;
  up = true;
  await use({ lat: 51, lon: 0, located: true, district: "Example", districtCode: "E1" });
  // Assert
  assert.match(before, BOTH_LINE);
  assert.match(part("yours-body").innerHTML, /Church Lane Primary/);
  assert.match(part("deadline-line").textContent, /^You're looking at primary places/);
});
