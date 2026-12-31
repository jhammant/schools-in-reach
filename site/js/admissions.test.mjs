// What a school's figures may and may not be made to say: on its page, in its chance, on the map and in the widget.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./fixed-clock.mjs";
import { state, classify } from "./state.js";
import * as admissions from "./admissions.js";
import { chanceLine } from "./embed-core.js";
import { initMap } from "./map.js";
import { initCatchments, catchmentFor, renderCatchments, setCatchmentPhase } from "./catchments.js";

const { chanceModel, chanceAt, reachStatus, reachPill, renderAdmissions } = admissions;
const HOME = { lat: 51.5, lon: 0 };

globalThis.document = { documentElement: {} };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#123456" });

function school(urn, extra = {}) {
  const s = { urn, name: `School ${urn}`, phase: "Primary", age_low: 4, age_high: 11, lat: 51.5, lon: 0, _la: "999", _dist: 1, ...extra };
  s._class = classify(s);
  return s;
}

/** A school's admissions tab, with its chart and what it drew on the map. */
function page(rec, s = school(1)) {
  const svg = {};
  const chart = { querySelector: () => svg, querySelectorAll: () => [] };
  const root = { querySelector: (sel) => (sel === ".chart-wrap" ? chart : null), querySelectorAll: () => [] };
  let rings = [];
  state.home = HOME;
  renderAdmissions(root, s, rec, { showRings: (_, drawn) => { rings = drawn; }, clearRings() {} }, []);
  state.home = null;
  return { html: root.innerHTML, chart: svg.innerHTML || "", rings };
}

const stat = (html, label) => html.match(new RegExp(`<b>([^<]*)</b><span>${label}`))[1];

test("places on distance are found under the council's own name for them", () => {
  for (const label of ["Any Other Applicant", "All other children", "Other Applicants"]) {
    // Arrange
    const rec = { years: { 2026: { allocation: "distance", max_distance: 0.5, criteria: [{ label: "Siblings", total: 20 }, { label, total: 31 }] } } };
    // Act
    const { html } = page(rec);
    // Assert
    assert.equal(stat(html, "places on distance"), "31");
    assert.match(html, /Could the waiting list help\?/);
  }
});

test("a school where distance alone doesn't settle it gets no sum worked out from distance alone", () => {
  // Arrange
  const rec = (allocation) => ({ years: { 2026: { allocation, max_distance: 0.5, criteria: [{ label: "Distance", total: 30 }] } } });
  // Act
  const [plain, catchment] = [page(rec("distance")).html, page(rec("catchment_then_distance")).html];
  // Assert
  assert.match(plain, /Places needed/);
  assert.match(catchment, /Catchment area applies/);
  assert.doesNotMatch(catchment, /Places needed|Could the waiting list/);
});

test("a chance from figures two or more years old names their years, whatever the school's own last year is", () => {
  // Arrange
  const rec = { years: { 2023: { max_distance: 1 }, 2024: { max_distance: 1 } } };
  // Act and assert
  assert.equal(chanceModel(rec).basis, "from 2023 and 2024 offers");
  assert.equal(chanceModel(rec, null, new Date(2025, 5, 1)).basis, "");
  // It turns on the phase's own next offer day, not on New Year's Day; 1 March 2026 is a Sunday.
  for (const [phase, before, on] of [["secondary", new Date(2026, 2, 1), new Date(2026, 2, 2)], ["primary", new Date(2026, 3, 15), new Date(2026, 3, 16)]]) {
    assert.equal(chanceModel({ ...rec, phase }, null, new Date(2026, 0, 1)).basis, "");
    assert.equal(chanceModel({ ...rec, phase }, null, before).basis, "", phase);
    assert.equal(chanceModel({ ...rec, phase }, null, on).basis, "from 2023 and 2024 offers", phase);
  }
});

test("years without a figure are never named", () => {
  // Arrange
  const figure = { max_distance: 1 };
  const rec = { years: { 2020: figure, 2021: {}, 2022: figure, 2023: figure, 2024: figure, 2025: {} } };
  const s = school(1);
  // Act
  const texts = [reachPill(rec, 0.5, s), page(rec).html.match(/The shading on the map.*?<\/p>/)[0], chanceLine(rec, 0.5, s).text];
  // Assert
  for (const text of texts) {
    assert.match(text, /2020 and 2022 to 2024/);
    assert.doesNotMatch(text, /2020–|2020 to/);
  }
});

test("a share of past years is not told as a share of families", () => {
  // Arrange
  const years = Object.fromEntries([2022, 2023, 2024, 2025, 2026].map((y) => [y, { max_distance: y === 2022 ? 0.5 : 2 }]));
  // Act
  const texts = [page({ years }).html, reachPill({ years }, 1, school(1))];
  // Assert
  for (const text of texts) assert.doesNotMatch(text, /in 10 families|families at your distance/);
});

test("where everybody got a place nothing says that places stopped closer", () => {
  // Arrange: the furthest child lived 0.4 miles away, and nobody was refused.
  const rec = { years: { 2026: { allocation: "distance", max_distance: { A: 0.4, B: 0.3 }, all_offered: ["A"], criteria: [{ label: "Distance", total: 60, counts: { A: 30, B: 30 } }] } } };
  // Act
  const { html, chart } = page(rec);
  // Assert
  assert.match(chart, /2026 · A: 0\.4 mi · everyone got a place/);
  assert.match(chart, /2026 · B: 0\.3 mi · places stopped 0\.70 mi closer/);
  const waiting = html.split("Could the waiting list help?")[1];
  assert.match(html, /everyone who applied in A could have a place\. In the other groups places reached families up to 0\.300 mi away/);
  assert.match(waiting, /<td>B<\/td>/);
  assert.doesNotMatch(waiting, /<td>A<\/td>/);
});

test("a school missing from the figures isn't said to take everybody", () => {
  for (const phase of ["Primary", "Secondary", "All-through"]) {
    // Arrange
    state.laData.set("999", { admissions: { primary: { 5: {} }, secondary: { 6: {} } } });
    // Act
    const { html } = page(null, school(2, { phase }));
    // Assert
    assert.match(html, /isn&#39;t in the figures we have for this council\. That doesn&#39;t tell us whether it had room for everyone/);
    assert.doesNotMatch(html, /usually means|may well have had a place/);
  }
});

const church = { years: {
  2025: { allocation: "faith_then_distance", max_distance: { "Church of England": 2.5, Open: 0.4 } },
  2026: { allocation: "faith_then_distance", max_distance: { "Church of England": 2.2, Open: 0.6 }, criteria: [{ label: "Distance", total: 40, counts: { "Church of England": 20, Open: 20 } }] },
} };

test("a church school's page leaves its faith places out of the distance, the history, the chart and the rings", () => {
  // Act
  const { html, chart, rings } = page(church);
  // Assert
  assert.match(html, /In 2026, places open to everyone reached families up to 0\.600 mi away/);
  assert.match(html, /places reached your distance in 0 of 2/);
  assert.doesNotMatch(chart, /Church of England/);
  assert.equal(chart.match(/data-tip/g).length, 2);
  assert.deepEqual(rings.map((r) => r.miles), [0.6]);
  assert.match(html, />Open to everyone<\/button>/); // its faith places are a tap away
});

test("the map's rings and the widget leave a church school's faith places out too", () => {
  // Arrange
  const s = school(11);
  state.byUrn.set(11, s);
  state.laData.set("999", { admissions: { primary: { 11: church } } });
  setCatchmentPhase("primary");
  // Act and assert
  assert.equal(catchmentFor(s).outer, 0.6);
  assert.match(chanceLine(church, 1, s).text, /^Places open to everyone reached this distance in 0 of 2 published years/);
});

test("figures for faith places alone give a family no chance of a place", () => {
  // Arrange: some groups name the faith, others only what else counts among its families.
  const rec = { years: {
    2024: { max_distance: { "Living in Example Deanery": 0.9, "Living outside named Deaneries": 1.1 } },
    2025: { max_distance: { "With a sibling": 1.2, "Living in Example Deanery": 0.5 } },
  } };
  // Act
  const model = chanceModel(rec);
  const { html } = page(rec);
  // Assert
  assert.equal(model.kind, "unknown");
  assert.equal(chanceAt(model, 0.3), null);
  assert.equal(reachStatus(rec, 0.3).status, "unknown");
  assert.match(html, /published distances only for this school's faith places/);
  assert.match(html, />All its faith places<\/button>/); // they can still be looked at
  assert.doesNotMatch(html, />Open to everyone<\/button>/);
  const single = page({ years: { 2026: { max_distance: { Catholic: 1.7 } } } });
  assert.match(single.chart, /1\.7 mi/);
  assert.match(single.html, /<td class="num">1\.7<\/td>/);
  assert.match(single.html, /places for families of a faith \(Catholic\)/);
  assert.doesNotMatch(html, /chance-big/);
});

test("a school of a religious character has a grey dot and is called a faith school, and nothing more is said", () => {
  // Arrange
  const faithFirst = { years: { 2026: { allocation: "faith_then_distance", max_distance: 2 } } };
  const silent = { years: { 2026: { max_distance: 2 } } };
  const christian = { religious_character: "Church of England" };
  for (const [rec, register, grey] of [[faithFirst, christian, true], [silent, christian, true], [silent, {}, false], [faithFirst, {}, false]]) {
    // Act
    const s = school(1, register);
    const pill = reachPill(rec, 1, s);
    const { html } = page(rec, s);
    // Assert
    assert.equal(/--dot: var\(--neutral\).*· 99%\+ · faith school</.test(pill), grey);
    assert.match(html, /99%\+ <span>estimated chance of a place, based on distance<\/span>/);
    assert.match(html, /class="callout" style="--dot: var\(--good\)"/);
    assert.doesNotMatch(pill + html, /faith rules/);
  }
});

test("a chart of open places shows no year that has only faith places, unless the family chooses them", () => {
  // Arrange
  const open = { max_distance: { Open: 0.4 } };
  const faith = { max_distance: { Catholic: 2 } };
  for (const years of [{ 2025: faith, 2026: open }, { 2025: open, 2026: faith }]) {
    // Act
    const { html, chart, rings } = page({ years });
    // Assert
    assert.equal(chart.match(/data-tip/g).length, 1);
    assert.doesNotMatch(chart, /reached you|: 2 mi/);
    assert.doesNotMatch(html, /All its faith places|its places for families of a faith/);
    assert.ok(rings.every((r) => r.miles === 0.4));
  }
});

test("a year with only faith places says how to see it, and choosing its group shows that group alone", () => {
  // Arrange
  const years = { 2024: { max_distance: { Open: 0.4, Catholic: 1.5 } }, 2025: { max_distance: { Catholic: 2 } }, 2026: { max_distance: { Open: 0.4 } } };
  const press = {};
  const chip = (dataset) => ({ dataset, addEventListener(_, run) { press[Object.values(dataset)[0]] = run; } });
  const svg = {};
  const chart = { querySelector: () => svg, querySelectorAll: () => [] };
  const root = {
    querySelector: (sel) => (sel === ".chart-wrap" ? chart : null),
    querySelectorAll: (sel) => [...root.innerHTML.matchAll(sel.includes("years") ? /class="chip" data-(year)="([^"]*)"/g : /class="chip" data-(group)="([^"]*)"/g)].map(([, key, value]) => chip({ [key]: value })),
  };
  renderAdmissions(root, school(1), { years }, { showRings() {}, clearRings() {} }, []);
  assert.match(root.innerHTML, /For 2025 we have no distance for places open to everyone: choose the year above, then its group/);
  // Act
  press["2025"]();
  assert.match(root.innerHTML, /data-group="Catholic"/);
  press.Catholic();
  // Assert
  assert.match(root.innerHTML, /Each dot is the furthest family that got a place on distance in the group you chose \(Catholic\)/);
  assert.deepEqual([...svg.innerHTML.matchAll(/data-tip="(\d+)(?: · (\w+))?/g)].map(([, yr]) => yr), ["2024", "2025"]);
  assert.doesNotMatch(svg.innerHTML, /Open/);
  // Act: a year without that group goes back to the open places.
  const wrap = { getBoundingClientRect: () => ({}) };
  press["2026"](wrap);
  assert.doesNotMatch(root.innerHTML, /in the group you chose/);
  assert.match(svg.innerHTML, /Open/);
});

test("a year without a figure doesn't undo the one before it", () => {
  // Arrange
  const rec = { years: { 2025: { max_distance: 1.5 }, 2026: { max_distance: null } } };
  // Act and assert
  assert.deepEqual([reachStatus(rec, 1).status, reachStatus(rec, 1).year], ["in", 2025]);
  const s = school(31);
  state.byUrn.set(31, s);
  state.laData.set("999", { admissions: { primary: { 31: rec } } });
  setCatchmentPhase("primary");
  assert.equal(catchmentFor(s).outer, 1.5); // the map says the same
});

test("a label longer than a phone is wide can wrap", async () => {
  // Arrange
  const { readFile } = await import("node:fs/promises");
  // Act
  const pill = (await readFile(new URL("../css/app.css", import.meta.url), "utf8")).match(/^\.pill \{.*$/m)[0];
  // Assert
  assert.doesNotMatch(pill, /nowrap/);
});

/** Leaflet, as far as the catchment layer needs it. */
function fakeMap() {
  const layer = () => ({ addTo() { return this; }, clearLayers() {}, remove() {}, bringToFront() {}, bindTooltip(text) { tips.push(text); return this; }, on() { return this; }, setStyle() {} });
  const tips = [];
  const panel = { classList: { contains: () => false, add() {} }, addEventListener(type, run) { this[type] = run; } };
  const readout = { querySelectorAll: () => [] };
  const canvas = { getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8Array(w * h * 4) }), putImageData() {} }), toDataURL: () => "" };
  Object.assign(document, { createElement: () => canvas, getElementById: () => readout });
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  const stop = () => {};
  globalThis.L = {
    map: () => ({ setView() { return this; }, createPane: () => ({ style: {} }), on() {}, getCenter: () => ({ lat: 51.5, lng: 0 }) }),
    control: () => ({ addTo() { this.div = this.onAdd(); return this; }, getContainer() { return this.div; } }),
    DomUtil: { create: () => panel }, DomEvent: { disableClickPropagation: stop, disableScrollPropagation: stop },
    canvas: layer, layerGroup: layer, imageOverlay: layer, circle: layer, marker: layer, circleMarker: layer, divIcon: stop,
  };
  globalThis.protomapsL = { leafletLayer: layer };
  initMap();
  initCatchments(() => {});
  const show = (view) => panel.click({ target: { closest: (sel) => (sel === "[data-view-mode]" ? { dataset: { viewMode: view } } : null) } });
  return { panel, readout, show, tips };
}

test("the map gives each chance its own years, and doesn't promise room for everyone beyond three miles", () => {
  // Arrange
  const near = school(21, { lat: 51.503, name: "Near Primary School" });
  const far = school(22, { lat: 51.49, name: "Far Primary School" });
  const bands = school(23, { lat: 51.49, name: "Two Bands School" });
  state.schools = [near, far, bands];
  for (const s of state.schools) state.byUrn.set(s.urn, s);
  state.laData.set("999", { admissions: { primary: {
    21: { years: { 2023: { max_distance: 1 }, 2025: { max_distance: 1 } } },
    22: { years: { 2026: { max_distance: 5.4 } } },
    23: { years: { 2026: { max_distance: { A: 0.4, B: 5 } } } },
  } } });
  state.home = HOME;
  setCatchmentPhase("primary");
  const { panel, readout, show } = fakeMap();
  // Act
  renderCatchments();
  const heat = panel.innerHTML;
  const spot = readout.innerHTML;
  show("lines");
  const lines = panel.innerHTML;
  show("heat");
  state.home = null;
  // Assert
  assert.match(spot, /Near <small class="muted">2023 and 2025<\/small><\/span><b>99%\+<\/b>/);
  assert.match(spot, /Usually had a place for everyone within 3 miles: .*Far/);
  assert.doesNotMatch(heat + spot, /space for everyone|offers a place to everyone who applies/);
  assert.match(heat, /places reached in 2023 and 2025/);
  assert.match(lines, /No ring means a school had room for everyone, reached further than 3 miles, went by random draw, a catchment area or a fixed point, or has no figure here/);
  assert.equal(catchmentFor(far).kind, "far");
  assert.deepEqual([catchmentFor(bands).outer, catchmentFor(bands).furthest], [0.4, 5]);
});

test("a map ring reaches no further than the school's places did", () => {
  // Arrange: one band reached 5 miles, further than any ring is drawn.
  const s = school(41, { lat: 51.587, name: "Six Miles School" });
  state.schools = [s];
  state.byUrn.set(41, s);
  state.laData.set("999", { admissions: { primary: { 41: { years: { 2026: { max_distance: { A: 0.4, B: 5 } } } } } } });
  state.home = HOME;
  const { panel, show, tips } = fakeMap();
  // Act and assert
  panel.click({ target: { closest: (sel) => (sel === "[data-lines-scope]" ? { dataset: { linesScope: "all" } } : null) } });
  for (const [miles, words] of [[6, "1.00 mi further than its places reached in 2026"], [4, "inside for some bands"]]) {
    s._dist = miles;
    tips.length = 0;
    show("lines");
    assert.ok(tips.some((tip) => tip.includes(words)), `${miles} miles: ${words}`);
  }
  state.schools = [];
  show("lines");
  assert.match(panel.innerHTML, /No school here has a distance we can draw/);
  assert.doesNotMatch(panel.innerHTML, /null|undefined/);
  show("heat");
  state.home = null;
});

test("a school with a catchment area or a fixed point has no ring on the map, one with some places by test keeps it", () => {
  // Arrange: each school's rule stands in its newest year, for the last one in a year without a figure.
  const rules = ["catchment_then_distance", "nodal_point"];
  const records = [...rules.map((allocation) => ({ 2026: { allocation, max_distance: 0.4 } })),
    { 2025: { max_distance: 0.4 }, 2026: { allocation: "nodal_point" } },
    { 2026: { allocation: "selective", max_distance: { Selective: 1.2, "Non-selective": 0.4 } } }, { 2026: { max_distance: 0.4 } }];
  state.schools = records.map((_, i) => school(51 + i, { name: `Ring ${i}` }));
  for (const s of state.schools) state.byUrn.set(s.urn, s);
  state.laData.set("999", { admissions: { primary: Object.fromEntries(records.map((years, i) => [51 + i, { years }])) } });
  setCatchmentPhase("primary");
  const { show, tips } = fakeMap();
  // Act
  show("lines");
  const drawn = tips.map((tip) => tip.match(/Ring \d/)[0]);
  show("heat");
  state.schools = [];
  // Assert
  assert.deepEqual(drawn.sort(), ["Ring 3", "Ring 4"]);
});

test("an area where every school's places reached far still has its map key and names them", () => {
  // Arrange
  const far = school(42, { name: "Far Primary School" });
  state.schools = [far];
  state.byUrn.set(42, far);
  state.laData.set("999", { admissions: { primary: { 42: { years: { 2026: { max_distance: 5 } } } } } });
  state.home = HOME;
  const { panel, readout } = fakeMap();
  // Act
  renderCatchments();
  state.home = null;
  // Assert
  assert.doesNotMatch(panel.innerHTML, /We don't have past admissions figures/);
  assert.match(readout.innerHTML, /Usually had a place for everyone within 3 miles: .*Far/);
  assert.doesNotMatch(readout.innerHTML, /busy/); // there are none here
});

test("where the colours stop before a school's furthest places, the map doesn't say that it has no figures", () => {
  // Arrange: a third of the places reached five miles, the others less than half a mile.
  const figures = { long: { A: 0.4, B: 0.4, C: 5 }, short: { A: 0.4, B: 0.4, C: 0.4 } };
  const s = school(43, { lat: 51.5 + 1 / 69.05 }); // a mile from home
  state.schools = [s];
  state.byUrn.set(43, s);
  state.home = HOME;
  setCatchmentPhase("primary");
  const { panel, readout } = fakeMap();
  const say = (max_distance) => {
    state.laData.set("999", { admissions: { primary: { 43: { years: { 2026: { max_distance } } } } } });
    renderCatchments();
    return readout.innerHTML;
  };
  // Act
  const [long, short] = [say(figures.long), say(figures.short)];
  state.home = null;
  state.schools = [];
  // Assert
  assert.match(long, /The colours stop before this spot, but places at a school nearby have reached this far/);
  assert.doesNotMatch(long, /We don't have past admissions figures/);
  assert.match(short, /We don't have past admissions figures for this area yet/);
  assert.match(panel.innerHTML, /No colour: no figures, or further out than we colour/);
});

test("the About page names offer day as the code works it out", async () => {
  const { readFile } = await import("node:fs/promises");
  const about = await readFile(new URL("../about.html", import.meta.url), "utf8");
  const dates = [...about.matchAll(/[^.]*(?:1 March|16 April|mid-April)[^.]*\./g)].map(([sentence]) => sentence);
  assert.ok(dates.length >= 4);
  for (const sentence of dates) assert.match(sentence, /or the next working day/);
});

test("open and faith-first figures from different years are never mixed", () => {
  // Arrange
  const separate = { years: { 2025: { max_distance: { Faith: 2 } }, 2026: { max_distance: { Open: 0.4 } } } };
  const later = { years: { 2025: { max_distance: { Faith: 2, Open: 0.4 } }, 2026: { allocation: "faith_then_distance", max_distance: 2 } } };
  // Act and assert
  assert.deepEqual([chanceAt(chanceModel(separate), 0.3), chanceAt(chanceModel(separate), 1)], [1, 0]);
  assert.equal(chanceAt(chanceModel(later), 1), 0);
});

test("a year that didn't go by distance is no evidence about distance", () => {
  // Arrange
  const rec = { years: { 2025: { allocation: "nodal_point", max_distance: 0.2 }, 2026: { allocation: "distance", max_distance: 1.5 } } };
  // Act and assert
  assert.deepEqual(chanceModel(rec).years, [2026]);
  assert.match(page(rec).html, /in 1 of 1 years/);
});

test("a history of bands is counted band by band, in plain words, whichever year is chosen", () => {
  const rec = { years: { 2025: { max_distance: { A: 2, B: 2 } }, 2026: { max_distance: 2 } } };
  const { html } = page(rec);
  assert.match(html, /in 3 of 3 cases, counting each band in each year separately \(2025 A, 2025 B, 2026\)\./);
  assert.doesNotMatch(html, /band-year/);
});

test("a waiting-list sum that needs more places than anyone applied for isn't shown", () => {
  // Arrange
  const rec = (applications) => ({ years: { 2026: { applications, max_distance: 0.2, criteria: [{ label: "Distance", total: 30 }] } } });
  // Act and assert
  assert.doesNotMatch(page(rec(90)).html, /Places needed/);
  assert.match(page(rec(900)).html, /Places needed/);
});
