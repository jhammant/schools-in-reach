import { hasClosed, offerDay } from "./deadlines.js";
import { esc } from "./util.js";

const d = (y, m, day) => new Date(y, m - 1, day);

/** The intake being applied for: councils open the next one on 1 September, for both phases. */
const entryYearFor = (today) => today.getFullYear() + (today >= d(today.getFullYear(), 9, 1) ? 1 : 0);

const after = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const fmtDay = (date) => date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

const WAITING = "Places still come up after offer day, some as late as the autumn. Some councils put your child on the lists for you, others only if you ask, so check that first. Then ask for your child's position now and then.";
const APPEAL = "You can appeal for any school you were refused. You get at least 20 school days, and your letter gives the exact date. Lodging an appeal is free and doesn't affect waiting lists.";
const ACCEPT = "Accept the offer by the date your council gives. Accepting doesn't hurt your waiting-list chances at schools you ranked higher: if you'd still like one, ask now whether your child is on its list.";

const lateTodo = (offerDay) => `The deadline has passed. If you applied on time, offers come on ${offerDay}. If you missed it, apply late now through your council. Late applications are usually considered after the on-time ones, so don't wait.`;

/**
 * The application journey for a school place starting in September `entryYear`,
 * as dated steps for secondary and reception entry. Every date is generated
 * from the year, so the timeline rolls forward on its own. Each step has a
 * `start` Date; its "current" window runs until the next step starts. The closing
 * steps change their advice once the closing day is over. A step to be done "by" a day is current before
 * that day, `until` keeps a step from looking over while it still goes on beside the next ones, and
 * `alongside` highlights one from that day, before its own turn comes.
 */
export function buildTimeline(entryYear, today = new Date()) {
  const y = entryYear;
  const year7 = offerDay("secondary", y);
  const infants = offerDay("primary", y);
  const secondary = [
    { key: "open", start: d(y - 1, 9, 1), label: "Applications open", when: `1 September ${y - 1}`, todo: "You can start your council application online. List schools in your true order of preference — your plan above is the working draft." },
    { key: "tests", start: d(y - 1, 9, 15), label: "Banding or entrance tests", when: `September–October ${y - 1}`, todo: "Some schools ask children to sit a banding or entrance test. Your primary school or the council confirms the dates; put them in the calendar now." },
    { key: "closing", start: d(y - 1, 10, 31), label: "Closing date", when: `31 October ${y - 1}`, todo: hasClosed(d(y - 1, 10, 31), today) ? lateTodo(fmtDay(year7)) : `The big one: submit your application by the end of 31 October ${y - 1}. Six preferences is the usual number for London secondaries. After this date changes are harder.` },
    { key: "offer", start: year7, label: "National Offer Day", when: fmtDay(year7), todo: "Offers arrive, usually by email in the evening. You'll get the highest school on your list that can offer your child a place." },
    { key: "accept", start: after(year7, 1), until: after(year7, 29), label: "Accept or decline", when: `by about ${fmtDay(after(year7, 14))}`, todo: ACCEPT },
    { key: "appeals", start: after(year7, 15), until: d(y, 7, 1), label: "Appeals", when: `lodge by about ${fmtDay(after(year7, 28))}; hearings usually by June ${y}`, todo: APPEAL },
    { key: "waiting", start: after(year7, 29), alongside: year7, label: "Waiting lists move", when: "from offer day, some until the autumn", todo: WAITING },
    { key: "start", start: d(y, 9, 1), label: "Starting secondary school", when: `early September ${y}`, todo: "First day. Whatever happened along the way, your child walks in with a fresh start." },
  ];
  const reception = [
    { key: "open", start: d(y - 1, 9, 1), label: "Applications open", when: `around 1 September ${y - 1} (some councils differ)`, todo: `Primary applications open, and they close on 15 January ${y}. Apply through your own council. The number of preferences varies by council, so check yours.` },
    { key: "closing", start: d(y, 1, 15), label: "Closing date", when: `15 January ${y}`, todo: hasClosed(d(y, 1, 15), today) ? lateTodo(fmtDay(infants)) : `Submit your reception application by the end of 15 January ${y}. List schools in your true order of preference.` },
    { key: "offer", start: infants, label: "National Offer Day", when: fmtDay(infants), todo: "Offers arrive. You'll get the highest school on your list that can offer your child a place." },
    { key: "accept", start: after(infants, 1), until: after(infants, 32), label: "Accept or decline", when: `by about ${fmtDay(after(infants, 14))}`, todo: ACCEPT },
    { key: "appeals", start: after(infants, 15), until: d(y, 8, 1), label: "Appeals", when: `lodge by about mid-May ${y}; hearings usually by July ${y}`, todo: APPEAL },
    { key: "waiting", start: after(infants, 32), alongside: infants, label: "Waiting lists move", when: "from offer day, some until the autumn", todo: WAITING },
    { key: "start", start: d(y, 9, 1), label: "Starting reception", when: `early September ${y}`, todo: "First day of school — a big step, and it comes round faster than you think." },
  ];
  // Windows: each step is "current" until the next one starts.
  [secondary, reception].forEach((steps) => {
    steps.forEach((s, i) => { s.end = i + 1 < steps.length ? steps[i + 1].start : null; });
  });
  return { secondary, reception };
}

/** The step happening now: the one whose window contains `today`, else the next upcoming step. */
function nowIndex(steps, today) {
  const i = steps.findIndex((s) => today >= s.start && (!s.end || today < s.end));
  if (i >= 0) return i;
  return steps.findIndex((s) => s.start > today);
}

/**
 * Render a calm vertical timeline per phase into `root`.
 * `planNote` maps a phase and a step key (e.g. primary, "offer") to one short sentence about what the plan means there.
 */
export function renderTimeline(root, { today = new Date(), planNote = {} } = {}) {
  const entryYear = entryYearFor(today);
  const { secondary, reception } = buildTimeline(entryYear, today);
  const phase = (title, steps, notes = {}) => {
    const now = nowIndex(steps, today);
    const alongside = (s) => s.alongside && today >= s.alongside && today < s.start;
    return `
      <h4 class="tl-phase">${esc(title)}</h4>
      <ol class="tl">
        ${steps.map((s, i) => `
          <li class="tl-step${i === now || alongside(s) ? " tl-now" : ""}${s.end && today >= (s.until || s.end) ? " tl-past" : ""}">
            <span class="tl-dot" aria-hidden="true"></span>
            <div class="tl-body">
              <strong>${esc(s.label)}</strong> <span class="tl-when">${esc(s.when)}</span>
              ${i === now ? `<span class="tl-here">You are here</span>` : alongside(s) ? `<span class="tl-here">Open now too</span>` : ""}
              <p>${esc(s.todo)}${notes[s.key] ? ` <em>${esc(notes[s.key])}</em>` : ""}</p>
            </div>
          </li>`).join("")}
      </ol>`;
  };
  // From 1 September the steps are for next year's children. Councils keep this year's lists until 31 December (School Admissions Code 2.15).
  const lastYear = entryYear - 1;
  const stillWaiting = today >= d(lastYear, 9, 1) && !hasClosed(d(lastYear, 12, 31), today)
    ? `<p class="note"><strong>Still waiting for a place from September ${lastYear}?</strong> Councils must keep each waiting list until at least 31 December ${lastYear}, and places can still come up. Ask for your child's position, and whether you have to ask again to stay on the list next year.</p>` : "";
  root.innerHTML = `
    ${stillWaiting}
    ${phase(`Secondary entry, September ${entryYear}`, secondary, planNote.secondary)}
    ${phase(`Reception entry, September ${entryYear}`, reception, planNote.primary)}
    <p class="note">Starting a year later, in September ${entryYear + 1}? Applications open around 1 September ${entryYear}. Secondary closes on 31 October ${entryYear} and Reception on 15 January ${entryYear + 1}. For a school with an entrance test, register sooner: that often closes in the spring or summer before applications open.</p>`;
}
