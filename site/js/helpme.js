import { $, $$, esc, fmt } from "./util.js";
import { state, on, matchesPhase, outsideIntake, admissionsFor, laForDistrict, homeNation, intakeLabels, isFaithSchool, hasAdmissionsData, laName, isSelectiveSchool } from "./state.js";
import { chanceModel, chanceAt, percentage, datesAdvice, councilNotice, basisText, RULE_CAVEATS } from "./admissions.js";
import { addToPlan, isInPlan, planFull } from "./planner.js";
import { hasClosed, offerDay } from "./deadlines.js";
import { UK_NATIONS, wireLocate, dropLocation } from "./locate.js";

const fmtDate = (d) => d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const fmtDateShort = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

export function initHelpMe({ selectSchool, applyPostcode, applyHome }) {
  const thisYear = new Date().getFullYear();
  let step = 0;
  let entry = null; // { phase, entryYear, applyFrom, deadline, offerDay }
  // What the family has told us, kept while the guide redraws or they step back.
  const NOTHING = { phase: "primary", byHand: false, month: "", year: "" };
  let told = { ...NOTHING };

  /* ---------- DOM ---------- */

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "helpme-btn";
  btn.textContent = "Help me!";
  btn.setAttribute("aria-haspopup", "dialog");

  const backdrop = document.createElement("div");
  backdrop.className = "helpme-backdrop";
  backdrop.hidden = true;

  const sheet = document.createElement("div");
  sheet.className = "helpme-sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", "Help me find a school");
  sheet.innerHTML = `
    <div class="helpme-head">
      <button type="button" class="helpme-x" aria-label="Close guide">✕</button>
      <h2 class="helpme-title">Help me find a school</h2>
      <div class="helpme-progress" aria-hidden="true"><div class="helpme-progress-bar"></div></div>
      <p class="helpme-step-label"></p>
    </div>
    <div class="helpme-body"></div>
    <div class="helpme-foot">
      <button type="button" class="btn secondary" id="helpme-back">Back</button>
      <span class="helpme-foot-right">
        <button type="button" class="btn secondary" id="helpme-plan" hidden>Open My plan</button>
        <button type="button" class="btn" id="helpme-next">Next</button>
      </span>
    </div>`;

  document.body.appendChild(btn);
  document.body.appendChild(backdrop);
  document.body.appendChild(sheet);

  const body = $(".helpme-body", sheet);
  const bar = $(".helpme-progress-bar", sheet);
  const label = $(".helpme-step-label", sheet);
  const backBtn = $("#helpme-back", sheet);
  const nextBtn = $("#helpme-next", sheet);
  const planBtn = $("#helpme-plan", sheet);

  /* ---------- shared helpers ---------- */

  const phase = () => told.phase;

  // Schools from other councils may still be loaded in the map view, so keep suggestions local:
  // 6 miles is a normal school run; widen only when a rural area has too few.
  const NEAR_MILES = [6, 15, 30];

  function phaseSchools() {
    // "Other types" in the DfE register covers secure units and similar: not schools a family applies to.
    const all = state.schools.filter((s) => s.lat != null && !s._class.independent && !/other types/i.test(s.type_group || "")
      && matchesPhase(s, phase()) && !outsideIntake(s, phase()));
    if (!state.home) return all;
    for (const miles of NEAR_MILES) {
      const near = all.filter((s) => s._dist != null && s._dist <= miles);
      if (near.length >= 6) return near;
    }
    return all.filter((s) => s._dist != null && s._dist <= NEAR_MILES[NEAR_MILES.length - 1]);
  }

  function chanceFor(s) {
    const rec = admissionsFor(s.urn, phase());
    const model = rec && chanceModel(rec);
    return model?.kind === "distance" && s._dist != null ? chanceAt(model, s._dist) : null;
  }

  const modelOf = (s) => chanceModel(admissionsFor(s.urn, phase()));
  /** Whether places reached the family's distance in one year only, however high the chance. */
  const reachedOnce = (s) => new Set(modelOf(s).points.filter((p) => p.cutoff >= s._dist).map((p) => p.yr)).size === 1;

  function basisFor(s) {
    const words = basisText(modelOf(s));
    return words && ` ${words}`;
  }

  function schoolRow(s, chance) {
    const inPlan = isInPlan(s.urn);
    const disabled = inPlan || planFull();
    return `<div class="helpme-school">
      <div class="helpme-school-main">
        <strong>${esc(s.name)}</strong>
        <span>${esc(laName(s._la))}${["Girls", "Boys"].includes(s.gender) ? ` · ${s.gender}` : ""}${s._dist != null ? ` · ${fmt.mi(s._dist)}` : ""}${chance != null ? ` · ${percentage(chance)} chance${basisFor(s)}` : ""}</span>
      </div>
      <div class="helpme-school-actions">
        <button type="button" data-select="${s.urn}">View</button>
        <button type="button" data-add="${s.urn}" ${disabled ? "disabled" : ""}>${inPlan ? "In plan" : "Add to my plan"}</button>
      </div>
    </div>`;
  }

  /* ---------- step renderers ---------- */

  function stepOneHtml() {
    const h = state.home;
    const la = h?.districtCode ? laForDistrict(h.districtCode) : null;
    const council = la?.name || h?.district || "";
    return `
      <h3>Where do you live?</h3>
      <p>Tell us your postcode so we can show schools near you and explain how to apply.</p>
      ${h ? `<div class="helpme-card"><b>Your home</b><p>You've already set a pin${council ? ` in ${esc(council)}` : ""}. Everything is measured from there.</p></div>` : ""}
      <form class="helpme-inline" id="helpme-form">
        <input id="helpme-postcode" placeholder="Postcode, e.g. E8 1DY" autocapitalize="characters" inputmode="text" aria-label="Postcode">
        <button type="submit">Find schools</button>
      </form>
      <p class="helpme-msg" id="helpme-msg" role="status"></p>
      <p><button type="button" class="btn secondary locate-btn" id="helpme-locate">Use my location</button></p>
      ${h ? `<p><button type="button" class="btn secondary" id="helpme-use-pin">Use the pin I already set</button></p>` : ""}`;
  }

  function computeEntry(month, year, ph) {
    const receptionYear = month >= 8 ? year + 5 : year + 4; // September (0-indexed 8) after the 4th birthday
    const secondaryYear = receptionYear + 7;
    if (ph === "primary") {
      const entryYear = receptionYear;
      return { phase: "primary", entryYear, applyFrom: new Date(entryYear - 1, 8, 1), deadline: new Date(entryYear, 0, 15), offerDay: offerDay("primary", entryYear) };
    }
    const entryYear = secondaryYear;
    return { phase: "secondary", entryYear, applyFrom: new Date(entryYear - 1, 8, 1), deadline: new Date(entryYear - 1, 9, 31), offerDay: offerDay("secondary", entryYear) };
  }

  function homeCouncil() {
    const { districtCode, district, country } = state.home || {};
    // Welsh councils use school codes, so the postcode's district code may be absent from the index.
    const council = (districtCode && laForDistrict(districtCode))
      || (country === "Wales" && state.las.find((la) => la.nation === country && la.name === district));
    const code = String(council?.la_code || districtCode || "");
    const known = homeNation(state.home);
    return { code, name: council?.name || district || "", nation: known || state.livesIn || "England", known: Boolean(known) };
  }

  const unanswered = () => !homeCouncil().known && !state.livesIn;

  function stepTwoHtml() {
    const { name, nation, known } = homeCouncil();
    const advice = datesAdvice(nation, name);
    // Each nation has its own dates, so never pass England's off as theirs.
    const ask = known ? "" : `<p><label for="helpme-nation">Where in the UK do you live?</label></p>
      <div class="helpme-inline"><select id="helpme-nation"><option value="">Choose</option>${UK_NATIONS.map((n) => `<option${n === state.livesIn ? " selected" : ""}>${n}</option>`).join("")}</select></div>`;
    if (unanswered()) return `<h3>Where do you live?</h3>${ask}<p>Each nation has its own dates and rules. Choose yours, then press Next.</p>`;
    const labels = intakeLabels({ nation });
    const options = Object.entries(labels).map(([phase, label]) => {
      const name = phase === "primary" ? "Primary" : "Secondary";
      const suffix = !advice || nation === "Scotland" ? ` (${label})` : "";
      return `<label><input type="radio" name="helpme-phase" value="${phase}" ${phase === told.phase ? "checked" : ""}> ${name}${suffix}</label>`;
    });
    const phases = `<div class="helpme-phase" role="radiogroup" aria-label="School phase">${options.join("")}</div>`;
    if (advice) return `<h3>Which schools are you looking for?</h3>${ask}${advice}${phases}`;
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const years = [];
    for (let y = thisYear - 16; y <= thisYear; y++) years.push(y);
    return `
      <h3>When was your child born?</h3>
      ${ask}
      <p>We'll use their month and year of birth to work out when they start school and when to apply.</p>
      <div class="helpme-inline">
        <select id="helpme-month" aria-label="Birth month"><option value="">Month</option>${months.map((m, i) => `<option value="${i}"${told.month === String(i) ? " selected" : ""}>${m}</option>`).join("")}</select>
        <select id="helpme-year" aria-label="Birth year"><option value="">Year</option>${years.reverse().map((y) => `<option value="${y}"${told.year === String(y) ? " selected" : ""}>${y}</option>`).join("")}</select>
      </div>
      ${phases}
      <div id="helpme-entry"></div>`;
  }

  function stepThreeHtml() {
    const ph = phase();
    const govLink = ph === "secondary" ? "https://www.gov.uk/apply-for-secondary-school-place" : "https://www.gov.uk/apply-for-primary-school-place";
    const london = state.home?.districtCode && laForDistrict(state.home.districtCode)?.region === "London";
    return `
      <h3>How to apply</h3>
      <p>You apply through your home council, even for schools in another borough. The council co-ordinates everything with you.</p>
      <ul class="helpme-list">
        <li>Start on GOV.UK — <a href="${govLink}" target="_blank" rel="noopener">${govLink}</a> — it routes you to your council's form.</li>
        ${london ? `<li>London families apply through <a href="https://www.eadmissions.org.uk" target="_blank" rel="noopener">eAdmissions</a>.</li>` : ""}
        <li>You can usually list up to 6 schools in London, and 3 to 6 elsewhere — check your council.</li>
        <li>List schools in the order you truly want them. Ranking a school lower never hurts your chances at it: every school treats your application as if it were your first choice.</li>
      </ul>`;
  }

  function stepFourHtml() {
    const ph = phase();
    if (!state.home) {
      return `<h3>Schools near you</h3><p>We need to know where you live to show the schools near you. Go back to the first step and give your postcode.</p>`;
    }
    const { code, nation } = homeCouncil();
    // A file that didn't arrive looks like a council without figures, so say which it is.
    const loaded = state.laData.get(code);
    const failed = ["failed", "retrying"].includes(loaded?.status) ? `<p>${councilNotice(code)}</p>`
      : !loaded && state.laByCode.has(code) ? "<p>Loading the schools near you…</p>" : "";
    if (nation !== "England") {
      const nearest = phaseSchools().sort((a, b) => a._dist - b._dist).slice(0, 6);
      return `<h3>Nearby ${ph} schools</h3>${failed}${nearest.map((s) => schoolRow(s, null)).join("") || (failed ? "" : "<p>We haven't found schools nearby yet. Try the map.</p>")}`;
    }
    const cands = phaseSchools();
    if (!cands.length) {
      return `<h3>Schools where you have a good chance</h3>${failed || `<p>We haven't found ${ph} schools near you yet. Search a postcode or zoom the map.</p>`}`;
    }
    const scored = cands.map((s) => ({ s, chance: chanceFor(s) })).sort((a, b) => (b.chance ?? -1) - (a.chance ?? -1));
    const hasChance = scored.some((x) => x.chance != null);
    if (!hasChance) {
      const nearest = cands.slice().sort((a, b) => (a._dist ?? Infinity) - (b._dist ?? Infinity)).slice(0, 6);
      const why = failed || (cands.some(hasAdmissionsData)
        ? "<p>The schools near you don't share out their places by distance alone, or have no distance figures, so we can't estimate chances.</p>"
        : "<p>We don't have past cut-off figures for your council yet, so we can't estimate chances.</p>");
      return `<h3>Schools near you</h3>
        ${why}<p>These are your nearest ${ph} schools instead.</p>
        ${nearest.map((s) => schoolRow(s, null)).join("")}`;
    }
    const byDist = (a, b) => (a.s._dist ?? Infinity) - (b.s._dist ?? Infinity);
    const high = scored.filter((x) => x.chance >= 0.8).sort(byDist);
    const likely = high.filter((x) => !reachedOnce(x.s)).slice(0, 4);
    const once = high.filter((x) => reachedOnce(x.s)).slice(0, 4); // one good year is nothing to fall back on
    const good = scored.filter((x) => x.chance >= 0.6 && x.chance < 0.8).sort(byDist).slice(0, 4);
    const worth = scored.filter((x) => x.chance >= 0.2 && x.chance < 0.6).sort(byDist).slice(0, 4);
    const longer = scored.filter((x) => x.chance != null && x.chance < 0.2).sort(byDist).slice(0, 4);
    const unknown = scored.filter((x) => x.chance == null).sort(byDist).slice(0, 3);
    const group = (list, title, note) => (list.length ? `<p class="helpme-msg"><b>${title}</b> — ${note}</p>` + list.map((x) => schoolRow(x.s, x.chance)).join("") : "");
    return `<h3>Schools you could put on your list</h3>
      <p>Based on past offer days${state.home ? ", measured from your home" : ""}. Chances are estimates, not promises. You can usually name three to six schools, depending on your council, and ranking one higher never hurts your chances at the others, so it's worth mixing likely ones with those you'd love.</p>
      ${failed}
      ${group(likely, "Very likely", "we estimate 80% or more. One of these is a good safety net.")}
      ${group(once, "Good chance, going by one year", "we estimate 80% or more, but places reached you in one year only. Don't count on any one of these alone.")}
      ${group(good, "Good chance", "we estimate 60% to 80%.")}
      ${group(worth, "Worth a try", "we estimate 20% to 60%.")}
      ${group(longer, "A long shot, but you can still list them", "we estimate under 20%. Waiting lists do move over the summer.")}
      ${group(unknown, "No estimate for these", "we have no distance figures for them, or their places don't go by distance alone. Their own pages show results, Ofsted and more.")}
      ${!high.length && !good.length && !worth.length && !longer.length && !unknown.length ? `<p>We couldn't find schools to suggest near you. Try the map, and see the next step for what else can help.</p>` : ""}`;
  }

  function stepFiveHtml() {
    const cands = phaseSchools();
    const models = cands.map((s) => chanceModel(admissionsFor(s.urn, phase()))).filter(Boolean);
    const hasSelective = models.some((m) => m.kind === "rule" && m.rule === RULE_CAVEATS.selective) || phaseSchools().some(isSelectiveSchool);
    const hasCatchment = models.some((m) => m.kind === "rule" && (m.rule === RULE_CAVEATS.catchment_then_distance || m.rule === RULE_CAVEATS.nodal_point));
    const hasFaith = cands.some(isFaithSchool);
    const chips = [
      `<div class="helpme-chip"><b>Siblings</b>If an older brother or sister already goes to a school, your child usually gets priority there. It's the single biggest boost to your chances.</div>`,
      `<div class="helpme-chip"><b>Looked-after children</b>Children who are looked after (or were) get top priority at most schools. If this applies to you, the school and council will tell you what to provide.</div>`,
    ];
    if (hasFaith) chips.push(`<div class="helpme-chip"><b>Faith schools</b>Some schools give priority to families of a particular faith. Check the school's admissions policy for what evidence they need, and note the deadline for faith forms.</div>`);
    if (hasSelective) {
      chips.push(`<div class="helpme-chip"><b>Banding tests</b>Some areas test all children in the autumn of Year 6 and spread places across ability bands. You don't need to prepare — the band, not the score, decides which group you're in.</div>`);
      chips.push(`<div class="helpme-chip"><b>Selective school tests</b>Grammar and other selective schools set their own test. Registration is usually May to July of Year 5, with the test that September of Year 6. Register on time — late entries often can't sit it.</div>`);
    }
    if (hasCatchment) chips.push(`<div class="helpme-chip"><b>Catchment areas and nodal points</b>Some schools give priority to homes inside a catchment area, or measure distance from a fixed point instead of the school gate. Check the council's catchment map to see which side of the line you're on.</div>`);
    return `<h3>Things that can change your chances</h3>
      <p>These are the ones that could matter near you. Every school also explains its own rules in its admissions policy.</p>
      ${chips.join("")}`;
  }

  function stepSixHtml() {
    const e = entry;
    const items = [];
    const today = new Date();
    if (e && new Date(e.entryYear, 8, 1) < today) {
      items.push(`<li><b>Contact your council's admissions team</b> to ask which schools near you have space right now.</li>`);
      items.push(`<li><b>Make an in-year application</b>. You can do this at any time of year.</li>`);
      items.push(`<li><b>Ask to join waiting lists</b> for the schools you'd love. Places often come up during the year.</li>`);
    } else if (e && today >= e.offerDay && !hasClosed(e.offerDay, today)) {
      items.push(`<li><b>Today is National Offer Day</b>. If you applied on time, your council tells you today which school has a place for your child, often in the evening. If you haven't applied yet, apply now.</li>`);
    } else if (e && today >= e.offerDay) {
      items.push(`<li><b>If you haven't applied yet</b>, apply now through your council. Late applications are still considered.</li>`);
    } else if (e && hasClosed(e.deadline, today)) {
      items.push(`<li><b>Apply as soon as you can</b> through your council. Late applications are still considered.</li>`);
      items.push(`<li><b>National Offer Day, ${fmtDate(e.offerDay)}</b>: on-time applications hear first, and late ones follow.</li>`);
    } else if (e) {
      items.push(`<li><b>Visit open days</b> — usually September and October before you apply.</li>`);
      items.push(`<li><b>Register for any tests</b> the schools near you need (see the previous step).</li>`);
      items.push(`<li><b>Apply by ${fmtDate(e.deadline)}</b> through your council.</li>`);
      items.push(`<li><b>National Offer Day, ${fmtDate(e.offerDay)}</b> — you'll hear which school offered a place.</li>`);
    } else {
      items.push(`<li><b>Visit open days</b> — usually September and October before you apply.</li>`);
      items.push(`<li><b>Apply by the deadline</b> — 31 October for secondary, 15 January for Reception.</li>`);
      items.push(`<li><b>National Offer Day</b> — 1 March for secondary, 16 April for Reception, or the next working day.</li>`);
    }
    items.push(`<li><b>Accept your place</b> by the date in your offer.</li>`);
    items.push(`<li><b>Join waiting lists</b> for any school you'd prefer — accepting your offer doesn't hurt your place on them.</li>`);
    items.push(`<li><b>Appeal</b> if you're unhappy — the council will tell you how.</li>`);
    return `<h3>Your next steps</h3>
      <p>A short list, in order. We'll keep the dates handy.</p>
      <ul class="helpme-list">${items.join("")}</ul>
      <p>Ready to rank schools? Open My plan and add the ones you like.</p>`;
  }

  const englishGuide = [stepOneHtml, stepTwoHtml, stepThreeHtml, stepFourHtml, stepFiveHtml, stepSixHtml];
  const localGuide = [stepOneHtml, stepTwoHtml, stepFourHtml];
  const guide = () => homeCouncil().nation === "England" ? englishGuide : localGuide;

  function bindStep(page) {
    if (page === stepOneHtml) {
      const msg = $("#helpme-msg", body);
      const form = $("#helpme-form", body);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const value = $("#helpme-postcode", body).value.trim();
        if (!value) { msg.textContent = "Type a postcode first."; return; }
        msg.textContent = "Looking it up…";
        let why = "We couldn't find that postcode. Check it and try again.";
        const ok = await applyPostcode(value, (text) => { why = text; });
        if (ok) { if (step === 0) { step = 1; render(); } } // the family may have moved on while the schools loaded
        else if (ok === false) { msg.textContent = why; }
      });
      wireLocate($("#helpme-locate", body), {
        input: $("#helpme-postcode", body),
        say: (text) => { msg.textContent = text; },
        use: async (home) => {
          await applyHome(home);
          if (step === 0) { step = 1; render(); }
        },
      });
      const usePin = $("#helpme-use-pin", body);
      if (usePin) usePin.addEventListener("click", () => { step = 1; render(); });
    }
    if (page === stepTwoHtml) {
      const radios = $$('input[name="helpme-phase"]', body);
      $("#helpme-nation", body)?.addEventListener("change", (e) => { state.livesIn = e.target.value; guideNation = homeCouncil().nation; render(); });
      if (unanswered()) return;
      radios.forEach((radio) => radio.addEventListener("change", () => { told.phase = radio.value; told.byHand = true; }));
      if (homeCouncil().nation !== "England") {
        entry = null;
        return;
      }
      const month = $("#helpme-month", body);
      const year = $("#helpme-year", body);
      const update = () => {
        Object.assign(told, { month: month.value, year: year.value });
        const box = $("#helpme-entry", body);
        if (month.value === "" || year.value === "") {
          entry = null;
          box.innerHTML = `<p class="helpme-msg">Choose your child's birth month and year and we'll work out your dates.</p>`;
          return;
        }
        const today = new Date();
        // Guess the move the family is most likely planning, unless they chose one themselves:
        // Reception while its deadline is ahead, secondary from about Year 4, otherwise a move within their current phase.
        if (!told.byHand) {
          const primary = computeEntry(Number(month.value), Number(year.value), "primary");
          const secondaryStart = new Date(computeEntry(Number(month.value), Number(year.value), "secondary").entryYear, 8, 1);
          const threeYears = 3 * 365 * 864e5;
          told.phase = !hasClosed(primary.deadline, today) ? "primary" : secondaryStart - today < threeYears ? "secondary" : "primary";
          radios.forEach((r) => { r.checked = r.value === told.phase; });
        }
        entry = computeEntry(Number(month.value), Number(year.value), told.phase);
        const starts = new Date(entry.entryYear, 8, 1);
        let note = "";
        if (starts < today) note = `<p>That start date has already passed. If your child is already at school and you'd like them to move, you can make an <strong>in-year application</strong> to your council at any time. Schools with space can offer a place straight away.</p>`;
        else if (hasClosed(entry.deadline, today)) note = `<p>The on-time deadline has passed, but you can still apply. Your council will explain how late applications are handled, and it's worth applying as soon as you can.</p>`;
        box.innerHTML = `<div class="helpme-card">
          <b>Your child ${starts < today ? "started" : "starts"} ${entry.phase === "primary" ? "Reception" : "secondary school"} in September ${entry.entryYear}.</b>
          ${note || `<p>Applications open around ${fmtDateShort(entry.applyFrom)} and close on <strong>${fmtDate(entry.deadline)}</strong>.</p>
          <p>National Offer Day, when you hear which school offered a place, is <strong>${fmtDate(entry.offerDay)}</strong>.</p>`}
        </div>`;
      };
      [month, year, ...radios].forEach((el) => el.addEventListener("change", update));
      update();
    }
    if (page === stepFourHtml) {
      $$("[data-select]", body).forEach((b) => b.addEventListener("click", () => { closeGuide({ keepHistory: true }); selectSchool(Number(b.dataset.select)); }));
      $$("[data-add]", body).forEach((b) => b.addEventListener("click", () => { addToPlan(Number(b.dataset.add)); render(); }));
    }
  }

  function render() {
    dropLocation();
    const pages = guide();
    step = Math.min(step, pages.length - 1);
    body.innerHTML = pages[step]();
    bar.style.width = `${((step + 1) / pages.length) * 100}%`;
    label.textContent = `Step ${step + 1} of ${pages.length}`;
    backBtn.disabled = step === 0;
    nextBtn.textContent = step === pages.length - 1 ? "Close" : "Next";
    planBtn.hidden = step !== pages.length - 1;
    bindStep(pages[step]);
    body.scrollTop = 0;
  }

  /* ---------- open / close ---------- */

  // A history entry per opening, so Back closes the guide instead of leaving the site.
  let pushed = false;

  function openGuide() {
    if (sheet.classList.contains("open")) return;
    if (!pushed) { history.pushState({ overlay: "helpme" }, "", location.href); pushed = true; }
    document.body.classList.add("helpme-open");
    sheet.classList.add("open");
    backdrop.hidden = false;
    render();
    requestAnimationFrame(() => nextBtn.focus({ preventScroll: true }));
  }

  function closeGuide({ fromPop = false, keepHistory = false } = {}) {
    if (!sheet.classList.contains("open")) return;
    told.month = told.year = ""; // a child's birth date doesn't stay behind for whoever uses this page next
    dropLocation();
    sheet.classList.remove("open");
    backdrop.hidden = true;
    document.body.classList.remove("helpme-open");
    btn.focus({ preventScroll: true });
    const hadEntry = pushed;
    pushed = false;
    if (hadEntry && !fromPop && !keepHistory) history.back();
  }

  window.addEventListener("popstate", () => { if (sheet.classList.contains("open")) closeGuide({ fromPop: true }); });

  btn.addEventListener("click", openGuide);
  // The same guide, offered at the top of the schools list.
  document.querySelector("#plan-cta")?.addEventListener("click", openGuide);
  $(".helpme-x", sheet).addEventListener("click", () => closeGuide());
  backdrop.addEventListener("click", () => closeGuide());

  nextBtn.addEventListener("click", () => {
    if (guide()[step] === stepTwoHtml && unanswered()) { $("#helpme-nation", body).focus(); return; }
    if (step === guide().length - 1) { closeGuide(); return; }
    step += 1;
    render();
  });
  backBtn.addEventListener("click", () => { step -= 1; render(); });

  planBtn.addEventListener("click", () => {
    closeGuide({ keepHistory: true });
    document.querySelector('.tabs [data-view="plan"]')?.click();
  });

  sheet.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeGuide(); return; }
    if (e.key !== "Tab") return;
    const focusables = [...sheet.querySelectorAll('button, input, select, a[href]')].filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // Keep the guide current as schools and home load or change.
  on("schools", () => { if (sheet.classList.contains("open") && [stepFourHtml, stepFiveHtml].includes(guide()[step])) render(); });
  let guideNation = homeCouncil().nation;
  on("home", () => {
    const { nation } = homeCouncil();
    if (nation !== guideNation) {   // another nation has another guide
      step = 0;
      entry = null;
      told = { ...NOTHING };
    }
    guideNation = nation;
    if (sheet.classList.contains("open")) render();
  });
}
