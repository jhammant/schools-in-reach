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
];

/** The box for a family with these schools in their plan. */
let visit = 0;
async function box(plan) {
  const kept = { home: { lat: 51, lon: 0, label: "EX1 1AA", districtCode: "E1" }, plan, planLa: Object.fromEntries(plan.map((urn) => [urn, "950"])) };
  globalThis.localStorage = { getItem: (key) => (key in kept ? JSON.stringify(kept[key]) : null), setItem() {} };
  const parts = new Map();
  globalThis.document = {
    querySelectorAll: () => [],
    getElementById: (id) => parts.get(id) ?? parts.set(id, { innerHTML: "", textContent: "", hidden: true }).get(id),
  };
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url.endsWith("england/las.json") ? { las: [{ la_code: "950", name: "Example", lad_codes: ["E1"] }] } : url.endsWith("schools.json") ? { schools: SCHOOLS } : {}) });
  await import(`data:text/javascript,${encodeURIComponent(script)}//${++visit}`);
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  assert.equal(parts.get("yours").hidden, false);
  const html = parts.get("yours-body").innerHTML;
  return { html, form: [...(html.match(/<ol class="plan-list">.*?<\/ol>/s)?.[0] ?? "").matchAll(/<strong>([^<]*)/g)].map(([, name]) => name) };
}

test("special schools and sixth forms are told apart from the schools on the council's form", async () => {
  // Act
  const { html, form } = await box([2, 1, 3, 4]);
  // Assert
  assert.deepEqual(form, ["Church Lane Primary", "Mill Secondary"]);
  assert.match(html, /Not on the council's form: <strong>Hill Special, Park Sixth Form<\/strong>\. Ask each of these schools how to apply\./);
  assert.match(html, /You apply through <strong>Example<\/strong>/);
});

test("a plan without such schools reads as it did, one with nothing else has no form to fill in", async () => {
  // Act
  const [usual, only] = [await box([1, 4, 99]), await box([2])];
  // Assert
  assert.deepEqual(usual.form, ["Church Lane Primary", "Mill Secondary", "School 99"]); // one we can't name stays on the list
  assert.doesNotMatch(usual.html, /Not on the council's form/);
  assert.match(only.html, /Hill Special<\/strong>\. Ask this school how to apply\./);
  assert.doesNotMatch(only.html, /You apply through|<ol|Application submitted/);
});

test("primary and secondary schools in one plan get a word about one form for each child", async () => {
  // Arrange
  const note = /both primary and secondary schools\. If they're for two children, each child needs a form of their own\. The date here is for secondary places\./;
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
