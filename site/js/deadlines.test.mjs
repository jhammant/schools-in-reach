// Offline checks for deadlines.js, and for the hand-written pages that carry wording for both sides of a deadline.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { hasClosed, showByDate } from "./deadlines.js";
import { nextDeadline } from "./welcome.js";

let count = 0;
async function test(name, run) { await run(); count++; console.log(`PASS ${name}`); }

const CLOSING_NIGHT = new Date(2027, 0, 15, 23, 59);
const NEXT_MORNING = new Date(2027, 0, 16, 0, 0);
const MARKED = /<(\w+)([^>]*?) data-(before|after)-close="([\d-]+)"( hidden)?>(.*?)<\/\1>/gs;

/** The text a reader sees in <body> at `today`, after running showByDate on the marked elements. */
async function visibleText(page, today) {
  const source = (await readFile(new URL(`../${page}`, import.meta.url), "utf8")).split("<body")[1]
    .replace(/<!--.*?-->|<script.*?<\/script>/gs, "");
  const elements = [...source.matchAll(MARKED)].map(([, , , side, date, hidden]) => ({ dataset: { [`${side}Close`]: date }, hidden: Boolean(hidden) }));
  assert.equal(elements.length, source.match(/data-(before|after)-close/g).length, `${page}: every marked element is read`);
  elements.forEach((el) => assert.equal(el.hidden, "afterClose" in el.dataset, `${page}: only the "after" wording starts hidden`));
  showByDate({ querySelectorAll: () => elements }, today);
  let i = 0;
  return source.replace(MARKED, (all, tag, attributes, side, date, hidden, inner) => (elements[i++].hidden ? "" : inner))
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,:;])/g, "$1");
}

await test("a deadline passes at midnight after the closing day", () => {
  const closes = new Date(2027, 0, 15);
  assert.equal(hasClosed(closes, new Date(2027, 0, 14, 12)), false);
  assert.equal(hasClosed(closes, CLOSING_NIGHT), false);
  assert.equal(hasClosed(closes, NEXT_MORNING), true);
  assert.equal(hasClosed(new Date(2026, 9, 31), new Date(2026, 10, 1)), true);
});

await test("the welcome screen names today's deadline on the closing day, then the next one", () => {
  assert.deepEqual(nextDeadline(CLOSING_NIGHT), { phase: "reception", entryYear: 2027, date: new Date(2027, 0, 15) });
  assert.deepEqual(nextDeadline(NEXT_MORNING), { phase: "secondary", entryYear: 2028, date: new Date(2027, 9, 31) });
  assert.equal(nextDeadline(new Date(2027, 9, 31, 10)).phase, "secondary");
});

await test("the Help me! guide leaves the closing-day rule to hasClosed", async () => {
  const guide = await readFile(new URL("helpme.js", import.meta.url), "utf8");
  assert.equal(guide.match(/hasClosed\((primary|entry|e)\.deadline, today\)/g).length, 3);
  assert.doesNotMatch(guide, /\.deadline\s*[<>]/);
});

const PAGES = {
  "index.html": { before: /applications in England close on 15 January 2027/, after: /deadline in England was 15 January 2027/ },
  "primary.html": { before: /Primary school applications: apply by 15 January 2027/, after: /the 15 January deadline has passed, but you can still apply/ },
  "apply.html": { before: /Primary \(Reception\): apply by 15 January 2027/, after: /Primary \(Reception\): the 15 January deadline has passed/ },
};
for (const [page, { before, after }] of Object.entries(PAGES)) {
  await test(`${page} asks parents to apply by 15 January up to the end of that day`, async () => {
    const text = await visibleText(page, CLOSING_NIGHT);
    assert.match(text, before);
    assert.doesNotMatch(text, after);
  });
  await test(`${page} says the deadline has passed and to apply late from 16 January`, async () => {
    const text = await visibleText(page, NEXT_MORNING);
    assert.match(text, after);
    assert.match(text, /still apply/);
    assert.match(text, /16 April 2027/);
    assert.doesNotMatch(text, /by 15 January 2027|close on (Friday )?15 January/);
  });
  await test(`${page} runs the switch`, async () => {
    assert.match(await readFile(new URL(`../${page}`, import.meta.url), "utf8"), /\n\s*showByDate\(\);\n/);
  });
}

console.log(`${count} deadline tests passed`);
