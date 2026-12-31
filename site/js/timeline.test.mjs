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
      now: step.includes("You are here"),
      lit: step.startsWith(" tl-now"),
      past: /^[^"]*tl-past/.test(step),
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
  assert.equal(secondary.step("National Offer Day").when, "1 March 2027");
  assert.equal(secondary.now.label, "Accept or decline");
  assert.equal(secondary.now.when, "by about 15 March 2027");
  assert.match(reception.now.todo, /deadline has passed/);
});

await test("16 April 2027: Reception offers are out for the same intake", () => {
  const { secondary, reception } = at(2027, 4, 16);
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

await test("each step to be done by a day is current before that day, not from the day after", () => {
  // Arrange
  const days = [[3, 1, "National Offer Day"], [3, 2, "Accept or decline"], [3, 15, "Accept or decline"], [3, 16, "Appeals"], [3, 29, "Appeals"], [3, 30, "Waiting lists move"], [8, 31, "Waiting lists move"]];
  // Act
  const seen = days.map(([month, day]) => at(2027, month, day).secondary.now.label);
  // Assert
  assert.deepEqual(seen, days.map(([, , label]) => label));
  assert.match(at(2027, 3, 16).secondary.now.when, /lodge by about 29 March 2027/);
});

await test("waiting lists never look over while places still come up, nor do appeals still being heard", () => {
  for (const [month, day] of [[3, 30], [6, 1], [8, 31]]) {
    const { secondary, reception } = at(2027, month, day);
    for (const phase of [secondary, reception]) assert.equal(phase.step("Waiting lists move").past, false, `${day}/${month}`);
  }
  assert.equal(at(2027, 6, 1).secondary.step("Appeals").past, false);
  assert.equal(at(2027, 7, 1).secondary.step("Appeals").past, true);
});

await test("waiting lists are highlighted from offer day itself, beside the step a family is on", () => {
  for (const [phase, eve, days] of [["secondary", [2, 28], [[3, 1], [3, 2], [3, 20], [3, 30], [8, 31]]], ["reception", [4, 15], [[4, 16], [4, 17], [5, 5], [6, 1]]]]) {
    assert.equal(at(2027, ...eve)[phase].step("Waiting lists move").lit, false);
    for (const day of days) {
      const seen = at(2027, ...day)[phase];
      assert.equal(seen.step("Waiting lists move").lit, true, `${phase} ${day}`);
      assert.equal(seen.now.lit, true);
    }
  }
});

await test("some councils put a child on the lists only when asked, and the steps say so", () => {
  const { secondary, reception } = at(2027, 4, 1);
  for (const phase of [secondary, reception]) assert.match(phase.step("Waiting lists move").todo, /others only if you ask/);
});

await test("a family is told to see to the waiting lists as soon as the offer is there, and accepting looks over only weeks after the date it gives", () => {
  // Act
  const { secondary, reception } = at(2027, 3, 20);
  const infants = at(2027, 5, 3).reception;
  // Assert
  for (const phase of [secondary, reception]) {
    assert.match(phase.step("Accept or decline").todo, /ask now whether your child is on its list/);
    assert.match(phase.step("Waiting lists move").when, /^from offer day/);
  }
  assert.equal(secondary.step("Accept or decline").past, false);
  for (const phase of ["secondary", "reception"]) assert.equal(at(2027, 6, 1)[phase].step("Accept or decline").past, true); // months after the date it gives
  assert.equal(infants.step("Accept or decline").past, false);
});

await test("a test that closes before applications open is mentioned in time", () => {
  assert.match(at(2027, 2, 1).html, /For a school with an entrance test, register sooner/);
});

await test("Reception has its own steps for accepting the offer and for appeals", () => {
  // Act
  const { reception } = at(2027, 4, 20);
  // Assert
  assert.equal(reception.now.label, "Accept or decline");
  assert.equal(reception.now.when, "by about 30 April 2027");
  assert.match(reception.step("Appeals").when, /mid-May 2027/);
  assert.equal(at(2027, 5, 10).reception.now.label, "Appeals");
  assert.equal(at(2027, 6, 1).reception.now.label, "Waiting lists move");
});

await test("offer days move off weekends and the Easter bank holidays", async () => {
  // Arrange
  const { offerDay } = await import("./deadlines.js");
  const day = (phase, year) => offerDay(phase, year).toDateString();
  // Assert: 16 April 2028 is Easter Sunday and the 17th a bank holiday (https://www.gov.uk/bank-holidays).
  assert.equal(day("primary", 2027), "Fri Apr 16 2027");
  assert.equal(day("primary", 2028), "Tue Apr 18 2028");
  assert.equal(day("primary", 2033), "Tue Apr 19 2033"); // Saturday, Easter Sunday, Easter Monday
  assert.equal(day("primary", 2025), "Wed Apr 16 2025");
  assert.equal(day("secondary", 2026), "Mon Mar 02 2026");
  assert.equal(day("secondary", 2028), "Wed Mar 01 2028");
  assert.match(at(2027, 9, 1).reception.step("National Offer Day").when, /^18 April 2028$/);
  assert.match(at(2028, 1, 16).reception.now.todo, /offers come on 18 April 2028/);
});

await test("from 1 September to 31 December a family still waiting finds a line about its own year", () => {
  for (const [month, day] of [[9, 1], [12, 31]]) {
    assert.match(at(2027, month, day).html, /Still waiting for a place from September 2027\?.*until at least 31 December 2027/);
  }
  assert.doesNotMatch(at(2027, 8, 31).html, /Still waiting/);
  assert.doesNotMatch(at(2028, 1, 1).html, /Still waiting/);
});

console.log(`${count} timeline tests passed`);
