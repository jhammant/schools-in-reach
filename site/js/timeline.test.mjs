// Offline checks for the My plan timeline (timeline.js) at fixed dates around each deadline.
import assert from "node:assert/strict";
import { renderTimeline } from "./timeline.js";

let count = 0;
async function test(name, run) { await run(); count++; console.log(`PASS ${name}`); }

/** Render at 10:30 on a day and read back each phase's heading, steps and current step. */
function at(year, month, day) {
  const root = {};
  renderTimeline(root, { today: new Date(year, month - 1, day, 10, 30) });
  const phases = root.innerHTML.split('<h4 class="tl-phase">').slice(1).map((html) => {
    const steps = html.split('<li class="tl-step').slice(1).map((step) => ({
      now: step.startsWith(" tl-now"),
      label: step.match(/<strong>(.*?)<\/strong>/)[1],
      when: step.match(/class="tl-when">(.*?)</)[1],
      todo: step.match(/<p>(.*?)<\/p>/)[1],
    }));
    assert.equal(steps.filter((s) => s.now).length, 1);
    return { title: html.split("<")[0], now: steps.find((s) => s.now), step: (label) => steps.find((s) => s.label === label) };
  });
  return { secondary: phases[0], reception: phases[1], html: root.innerHTML };
}

await test("22 December 2026: both phases show September 2027, with Reception open until 15 January 2027", () => {
  const { secondary, reception } = at(2026, 12, 22);
  assert.equal(secondary.title, "Secondary entry, September 2027");
  assert.equal(secondary.now.label, "Closing date");
  assert.match(secondary.now.todo, /deadline has passed.*1 March 2027.*apply late now through your council/);
  assert.equal(reception.title, "Reception entry, September 2027");
  assert.equal(reception.now.label, "Applications open");
  assert.match(reception.now.todo, /close on 15 January 2027/);
  assert.equal(reception.step("Closing date").when, "15 January 2027");
});

await test("14 January 2027: Reception applications are still open", () => {
  const { reception } = at(2027, 1, 14);
  assert.equal(reception.title, "Reception entry, September 2027");
  assert.equal(reception.now.label, "Applications open");
  assert.doesNotMatch(reception.step("Closing date").todo, /passed/);
});

await test("15 January 2027: the closing day itself still counts as open", () => {
  const { reception } = at(2027, 1, 15);
  assert.equal(reception.now.label, "Closing date");
  assert.match(reception.now.todo, /Submit your reception application by the end of 15 January 2027/);
  assert.doesNotMatch(reception.now.todo, /passed/);
});

await test("16 January 2027: Reception has closed, so apply late through the council", () => {
  const { reception } = at(2027, 1, 16);
  assert.equal(reception.title, "Reception entry, September 2027");
  assert.equal(reception.now.label, "Closing date");
  assert.match(reception.now.todo, /deadline has passed.*16 April 2027.*apply late now through your council/);
  assert.doesNotMatch(reception.now.todo, /Submit/);
});

await test("2 March 2027: secondary offers are out, Reception is waiting for April", () => {
  const { secondary, reception } = at(2027, 3, 2);
  assert.equal(secondary.title, "Secondary entry, September 2027");
  assert.equal(secondary.now.label, "National Offer Day");
  assert.equal(secondary.now.when, "1 March 2027");
  assert.match(reception.now.todo, /deadline has passed/);
});

await test("17 April 2027: Reception offers are out for the same intake", () => {
  const { secondary, reception } = at(2027, 4, 17);
  assert.equal(secondary.title, "Secondary entry, September 2027");
  assert.equal(reception.title, "Reception entry, September 2027");
  assert.equal(reception.now.label, "National Offer Day");
  assert.equal(reception.now.when, "16 April 2027");
});

await test("the intake moves on on 1 September, not the day before", () => {
  assert.equal(at(2027, 8, 31).reception.title, "Reception entry, September 2027");
  const { secondary, reception } = at(2027, 9, 1);
  assert.equal(secondary.title, "Secondary entry, September 2028");
  assert.equal(secondary.now.label, "Applications open");
  assert.equal(reception.title, "Reception entry, September 2028");
  assert.match(reception.now.todo, /close on 15 January 2028/);
});

await test("31 October is open and 1 November 2027 is late, for the same secondary intake", () => {
  const lastDay = at(2027, 10, 31).secondary;
  assert.equal(lastDay.now.label, "Closing date");
  assert.match(lastDay.now.todo, /by the end of 31 October 2027/);
  const { secondary, reception } = at(2027, 11, 1);
  assert.equal(secondary.title, "Secondary entry, September 2028");
  assert.match(secondary.now.todo, /deadline has passed.*1 March 2028/);
  assert.equal(reception.title, "Reception entry, September 2028");
  assert.equal(reception.now.label, "Applications open");
});

await test("families a year behind get their own dates in one line", () => {
  assert.match(at(2026, 12, 22).html, /in September 2028\? Applications open around 1 September 2027\. Secondary closes on 31 October 2027 and Reception on 15 January 2028\./);
});

await test("waiting lists have no end date and appeals stay current through the summer", () => {
  // Arrange
  const words = "Places still come up after offer day, some as late as the autumn. Ask the council for your child&#39;s position and check in now and then.";
  // Act
  const { secondary, reception } = at(2027, 3, 29);
  // Assert
  assert.equal(secondary.now.when, "from late March");
  assert.equal(secondary.now.todo, words);
  assert.equal(reception.step("Waiting lists move").when, "from late April");
  assert.equal(reception.step("Waiting lists move").todo, words);
  assert.equal(at(2027, 3, 30).secondary.now.label, "Appeals");
  assert.equal(at(2027, 6, 1).secondary.now.label, "Appeals");
  assert.doesNotMatch(at(2027, 9, 1).html, /Still waiting|31 December/);
});

console.log(`${count} timeline tests passed`);
