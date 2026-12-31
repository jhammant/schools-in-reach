// A slow, hanging or broken connection: nothing waits for good, and nothing that failed to load is told as missing.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { getJSON, timeLimit } from "./util.js";
import { state, loadLaIndex, ensureLas, homeNation, toggleShortlist } from "./state.js";
import { councilNotice } from "./admissions.js";
import { renderLeague } from "./league.js";
import { initMap } from "./map.js";
import { renderSchool } from "./school.js";
import { renderArea } from "./area.js";
import { renderShortlist } from "./shortlist.js";
import { initList, renderList } from "./list.js";

const nextTurn = () => new Promise(setImmediate);
const settle = async () => { for (let i = 0; i < 5; i++) await nextTurn(); };

test("a file that never answers fails after a while instead of being waited for", async (t) => {
  // Arrange
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  globalThis.fetch = (_, options) => { signal = options?.signal; return new Promise(() => {}); };
  let error;
  getJSON("data/slow.json").catch((err) => { error = err; });
  // Act
  t.mock.timers.tick(14999);
  await settle();
  const early = error;
  t.mock.timers.tick(1);
  await settle();
  // Assert
  assert.equal(early, undefined);
  assert.match(error?.message || "", /data\/slow\.json → no answer/);
  assert.equal(signal.aborted, true);
});

test("a slow file that keeps coming is not cut off", async (t) => {
  // Arrange
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let source;
  const body = new ReadableStream({ start(controller) { source = controller; } });
  globalThis.fetch = async () => ({ ok: true, body });
  const file = getJSON("data/large.json");
  // Act: forty seconds in all, never more than ten without a piece.
  for (const piece of ['{"name":', '"Ex', 'ample', '"}']) {
    source.enqueue(new TextEncoder().encode(piece));
    await settle();
    t.mock.timers.tick(10000);
  }
  source.close();
  // Assert
  assert.deepEqual(await file, { name: "Example" });
});

test("one hanging council list doesn't hold up the others", async (t) => {
  // Arrange
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.fetch = (url) => url.includes("scotland") ? new Promise(() => {})
    : Promise.resolve({ ok: true, json: async () => ({ las: url.includes("england/las.json") ? [{ la_code: "931", name: "Example" }] : [] }) });
  let las;
  loadLaIndex().then((list) => { las = list; });
  await settle();
  // Act
  t.mock.timers.tick(15000);
  await settle();
  // Assert
  assert.deepEqual(las?.map((la) => la.name), ["Example"]);
});

test("a time limit is set where the browser can, and an older browser still asks", (t) => {
  // Arrange
  const { timeout } = AbortSignal;
  t.after(() => { AbortSignal.timeout = timeout; });
  // Act and assert
  assert.equal(timeLimit(10000) instanceof AbortSignal, true);
  AbortSignal.timeout = undefined;
  assert.equal(timeLimit(10000), undefined);
});

test("every request to another service has a time limit", async () => {
  // Arrange
  const here = new URL("./", import.meta.url);
  const names = (await readdir(here)).filter((name) => name.endsWith(".js"));
  // Act
  const unlimited = [];
  for (const name of names) {
    const source = await readFile(new URL(name, here), "utf8");
    for (const { index } of source.matchAll(/\bfetch\([`"]https:/g)) {
      if (!source.slice(index, index + 420).match(/\b(timeLimit|AbortSignal\.timeout)\(/)) unlimited.push(name);
    }
  }
  // Assert
  assert.deepEqual(unlimited, []);
});

/** A page with one view in it. */
function view() {
  const button = new EventTarget();
  const root = { innerHTML: "", hidden: false, querySelector: () => button, querySelectorAll: () => [] };
  const body = { innerHTML: "", querySelectorAll: () => [], querySelector: () => null };
  globalThis.document = { querySelector: (sel) => (sel.includes("not([hidden])") ? null : sel === "#school-body" ? body : root) };
  return { root, button };
}

/** A map without anything on it, for a school page to clear and centre. */
function emptyMap() {
  const layer = { addTo() { return this; }, clearLayers() {} };
  const map = { setView() { return this; }, createPane: () => ({ style: {} }), panTo() {}, getCenter: () => ({ lat: 51.5, lng: 0 }), getBounds: () => ({ pad: () => ({ contains: () => true }) }) };
  globalThis.L = { map: () => map, canvas() {}, layerGroup: () => layer, control: () => layer };
  globalThis.protomapsL = { leafletLayer: () => layer };
  globalThis.window ??= { matchMedia: () => ({ matches: false }) };
  globalThis.document.documentElement = { dataset: {} };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  initMap();
}

test("a league table that didn't arrive offers another try, and only a missing one is called missing", async () => {
  // Arrange
  const { root, button } = view();
  state.laByCode.set("932", { name: "Example" });
  state.laData = new Map([["932", {}]]);
  let answer = { ok: false, status: 503 };
  globalThis.fetch = async () => answer;
  // Act
  await renderLeague(() => {});
  const broken = root.innerHTML;
  answer = { ok: false, status: 404 };
  button.dispatchEvent(new Event("click"));
  await settle();
  // Assert
  assert.match(broken, /We couldn't load the league table for Example\. <button [^>]*>Try again<\/button>/);
  assert.match(root.innerHTML, /We don't have league table data for Example yet/);
});

test("a linked school whose council didn't load isn't called unknown, and opens once it arrives", async () => {
  // Arrange
  const { root } = view();
  emptyMap();
  globalThis.location = { hash: "#school=93301&la=933" };
  state.laByCode.set("933", { name: "Example" });
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  await ensureLas(["933"]);
  // Act
  await renderSchool(93301);
  const broken = root.innerHTML;
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url.endsWith("/schools.json") ? { schools: [{ urn: 93301, name: "The linked school", phase: "Primary" }] } : {}) });
  await ensureLas(["933"], { retry: true });
  // Assert
  assert.match(broken, /We couldn't load the figures\. <button [^>]*data-retry-la="933"[^>]*>Try again<\/button>/);
  assert.doesNotMatch(broken, /couldn't find that school/);
  assert.match(root.innerHTML, /<h2>The linked school<\/h2>/);
});

test("a linked school that isn't in its council's list once that arrives is called unknown", async () => {
  // Arrange
  const { root } = view();
  globalThis.location = { hash: "#school=93401&la=934" };
  state.laByCode.set("934", { name: "Example" });
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  await ensureLas(["934"]);
  await renderSchool(93401);
  assert.doesNotMatch(root.innerHTML, /couldn't find that school/);
  // Act
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url.endsWith("/schools.json") ? { schools: [{ urn: 93402, name: "Another school", phase: "Primary" }] } : {}) });
  await ensureLas(["934"], { retry: true });
  // Assert
  assert.match(root.innerHTML, /We couldn't find that school/);
});

test("a home's nation comes from its country, else its district, else it isn't known", () => {
  assert.deepEqual([{ country: "Wales" }, { districtCode: "S12000045" }, { lat: 51, lon: 0 }, null].map((home) => homeNation(home)), ["Wales", "Scotland", null, null]);
});

/** The search functions of the app itself, with everything around them stubbed. */
async function search() {
  const source = await readFile(new URL("app.js", import.meta.url), "utf8");
  const start = source.search(/(\/\*\*[^\n]*\n)?let homeTurn|async function lookupPostcode/);
  const answers = new Map();
  const saved = [];
  const pin = {};
  const asked = [];
  const said = [];
  const views = [];
  let schools = Promise.resolve();
  const nothing = () => {};
  const context = vm.createContext({
    timeLimit, UK_NATIONS: ["England", "Scotland"], activeView: "schools", esc: String, console,
    state: {}, setHome(home) { context.state.home = home; }, rememberHome: (home) => saved.push(home?.label),
    fetch: (url, options) => { asked.push(options); const reply = Promise.withResolvers(); answers.set(url.split("/").at(-1), reply); return reply.promise; },
    mapApi: { setHome(_, moved) { pin.moved = moved; }, panTo: nothing },
    nearestPostcode: () => { pin.looked = Promise.withResolvers(); return pin.looked.promise; },
    laForDistrict: () => null, lasAtPoints: async () => [], ringPoints: () => [], ensureLas: () => schools, councilNotice: nothing,
    $: () => ({ set innerHTML(text) { said.push(text); }, classList: { toggle: nothing } }), sayLocate: nothing, dropLocation: () => { pin.dropped = true; }, track: nothing,
    showView(name) { context.activeView = name; views.push(name); },
  });
  const status = source.match(/(let namesHome[^\n]*\n\n)?function status\([^]*?\n}\n/)[0];
  vm.runInContext(status + source.slice(start, source.indexOf("let loadTimer")), context);
  const answer = (postcode) => answers.get(postcode).resolve({ ok: true, json: async () => ({ result: { postcode, latitude: 51, longitude: 0, country: "England" } }) });
  const slow = () => { const arrive = Promise.withResolvers(); schools = arrive.promise; return arrive; };
  return { context, saved, pin, answer, answers, asked, said, views, slow };
}

test("the newest postcode searched is the home, whichever answer comes first", async () => {
  // Arrange
  const { context, saved, answer } = await search();
  const [first, second] = [context.applyPostcode("EX1 1AA"), context.applyPostcode("EX2 2BB")];
  // Act
  answer("EX22BB");
  assert.equal(await second, true);
  answer("EX11AA");
  // Assert
  assert.equal(await first, null);
  assert.deepEqual(saved, ["EX22BB"]);
});

test("a postcode searched after the pin was moved wins over the pin's late answer", async () => {
  // Arrange
  const { context, saved, pin, answer } = await search();
  const first = context.applyPostcode("EX1 1AA");
  answer("EX11AA");
  await first;
  const moved = pin.moved({ lat: 51.1, lon: 0 });
  const { looked } = pin;
  // Act
  const second = context.applyPostcode("EX2 2BB");
  answer("EX22BB");
  await second;
  looked.resolve(null);
  await moved;
  // Assert
  assert.deepEqual(saved, ["EX11AA", "EX22BB"]);
});

test("a moved pin is saved once its lookup has answered, even when a wrong postcode is typed meanwhile", async () => {
  // Arrange
  const { context, saved, pin, answer, answers, said } = await search();
  const first = context.applyPostcode("EX1 1AA");
  answer("EX11AA");
  await first;
  pin.dropped = false;
  // Act
  pin.moved({ lat: 51.1, lon: 0 });
  const wrong = context.applyPostcode("EX9 9ZZ");
  answers.get("EX99ZZ").resolve({ ok: false, status: 404 });
  await nextTurn();
  answers.get("EX99ZZ").resolve({ ok: false, status: 404 });
  await wrong;
  // Assert
  assert.equal(pin.dropped, true); // a location still being looked up doesn't replace the pin
  assert.deepEqual(saved, ["EX11AA"]); // closing the page now keeps the complete home
  pin.looked.resolve({ postcode: "EH1 1AA", admin_district: "Edinburgh", codes: { admin_district: "S12000036" }, country: "Scotland" });
  await settle();
  assert.deepEqual([context.state.home.lat, context.state.home.country, context.state.home.districtCode], [51.1, "Scotland", "S12000036"]);
  assert.deepEqual(saved, ["EX11AA", "pin near EH1 1AA"]);
  assert.match(said.at(-1), /Couldn't find/); // the family still reads that the postcode was wrong
});

test("the status line names the moved pin, even when an older postcode's schools and a wrong postcode came between", async () => {
  // Arrange
  const { context, pin, answer, answers, said, slow } = await search();
  const arrive = slow();
  const first = context.applyPostcode("EX1 1AA");
  answer("EX11AA");
  await settle();
  // Act
  pin.moved({ lat: 51.1, lon: 0 });
  const wrong = context.applyPostcode("EX9 9ZZ");
  answers.get("EX99ZZ").resolve({ ok: false, status: 404 });
  await nextTurn();
  answers.get("EX99ZZ").resolve({ ok: false, status: 404 });
  await wrong;
  arrive.resolve();
  await first;
  pin.looked.resolve({ postcode: "EX5 5EE", admin_district: "East", codes: {}, country: "England" });
  await settle();
  // Assert
  assert.equal(context.state.home.label, "pin near EX5 5EE");
  assert.match(said.at(-1), /Showing distances from <strong>pin near EX5 5EE<\/strong>/);
});

test("a pin moved twice ends where it was last put, whichever answer comes first", async () => {
  for (const order of [[0, 1], [1, 0]]) {
    // Arrange
    const { context, saved, pin, answer } = await search();
    const first = context.applyPostcode("EX1 1AA");
    answer("EX11AA");
    await first;
    const looked = [51.1, 51.2].map((lat) => { pin.moved({ lat, lon: 0 }); return pin.looked; });
    // Act
    for (const i of order) {
      looked[i].resolve(null);
      await settle();
    }
    // Assert
    assert.equal(context.state.home.lat, 51.2);
    assert.deepEqual(saved, ["EX11AA", "your pin"]);
  }
});

test("a pin's late council doesn't drop the postcode being searched", async () => {
  // Arrange
  const { context, pin, answer } = await search();
  const first = context.applyPostcode("EX1 1AA");
  answer("EX11AA");
  await first;
  pin.moved({ lat: 51.1, lon: 0 });
  // Act
  const second = context.applyPostcode("EX2 2BB");
  pin.looked.resolve({ postcode: "EX3 3CC", admin_district: "East", codes: {}, country: "England" });
  await settle();
  answer("EX22BB");
  // Assert
  assert.equal(await second, true);
  assert.equal(context.state.home.label, "EX22BB");
});

test("a search whose schools arrive late doesn't take the family away from what they opened since", async () => {
  // Arrange
  const { context, views, answer, slow } = await search();
  const arrive = slow();
  const search1 = context.applyPostcode("EX1 1AA");
  answer("EX11AA");
  await settle();
  // Act
  context.activeView = "plan";
  arrive.resolve();
  await search1;
  // Assert
  assert.deepEqual(views, []);
});

test("a first search finished by a second one says nothing and opens nothing", async () => {
  // Arrange
  const { context, views, answer, slow } = await search();
  const arrive = slow();
  const first = context.applyPostcode("EX1 1AA");
  answer("EX11AA");
  await settle();
  context.applyPostcode("EX2 2BB");
  // Act
  arrive.resolve();
  // Assert
  assert.equal(await first, null);
  assert.deepEqual(views, []);
});

test("a home that can't be shown is reported, and a postcode without a place on the map isn't used", async () => {
  // Arrange
  const { context, said, saved, answer, answers, asked } = await search();
  context.console = { warn() {} };
  const placeless = context.applyPostcode("EX3 3CC");
  answers.get("EX33CC").resolve({ ok: true, json: async () => ({ result: { postcode: "EX3 3CC", latitude: null, longitude: null } }) });
  // Act and assert
  assert.equal(await placeless, false);
  assert.deepEqual(saved, []);
  assert.ok(asked[0].signal instanceof AbortSignal);
  context.mapApi.setHome = () => { throw new Error("No map"); };
  const broken = context.applyPostcode("EX1 1AA");
  answer("EX11AA");
  assert.equal(await broken, false);
  assert.match(said.at(-1), /Please try again/);
});

test("a postcode district across several councils or nations doesn't name one as the family's", async () => {
  // Arrange
  const { context, answers } = await search();
  const searching = context.lookupPostcode("EX5");
  answers.get("EX5").resolve({ ok: false, status: 404 });
  await nextTurn();
  // Act
  answers.get("EX5").resolve({ ok: true, json: async () => ({ result: { outcode: "EX5", latitude: 51, longitude: 0, admin_district: ["East", "West"], country: ["England", "Wales"] } }) });
  const home = await searching;
  // Assert
  assert.deepEqual([home.district, home.country], [undefined, undefined]);
});

test("a shared link keeps its council in the address while the school hasn't loaded", async () => {
  // Arrange
  const source = await readFile(new URL("app.js", import.meta.url), "utf8");
  const start = source.indexOf("function selectSchool(");
  const went = [];
  const nothing = () => {};
  const context = vm.createContext({
    URLSearchParams, location: { hash: "#school=93301&la=933" }, state: { byUrn: new Map() }, window: { scrollY: 0 }, listScroll: 0,
    showView: nothing, scrollPanelIntoView: nothing, preferredTab: () => null, admissionsFor: () => null, setCatchmentsVisible: nothing,
    go: (hash) => went.push(hash), renderSchool: nothing, track: nothing,
  });
  vm.runInContext(source.slice(start, source.indexOf("\n}\n", start) + 3), context);
  // Act
  context.selectSchool(93301);
  context.selectSchool(1); // another school, whose council the link says nothing about
  // Assert
  assert.deepEqual(went, ["school=93301&la=933&tab=overview", "school=1&tab=overview"]);
});

test("a league table chosen later isn't replaced by an earlier one, and the councils stay on offer", async () => {
  // Arrange
  const { root } = view();
  state.laByCode.set("935", { name: "Slow" });
  state.laByCode.set("936", { name: "Quick" });
  state.laData = new Map([["935", {}], ["936", {}]]);
  const slow = Promise.withResolvers();
  globalThis.fetch = async (url) => (url.includes("/935/") ? slow.promise : { ok: false, status: 404 });
  const first = renderLeague(() => {});
  state.laData = new Map([["936", {}], ["935", {}]]);
  // Act
  await renderLeague(() => {});
  slow.resolve({ ok: false, status: 503 });
  await first;
  // Assert
  assert.match(root.innerHTML, /<select id="league-la".*Slow.*We don't have league table data for Quick yet/s);
});

test("a shortlist changed in another tab keeps both changes, and what couldn't be saved stays here", (t) => {
  // Arrange
  const kept = new Map([["shortlist", "[1]"]]);
  let broken = false;
  globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem(key, value) { if (broken) throw new Error("Storage unavailable"); kept.set(key, value); } };
  t.after(() => { delete globalThis.localStorage; });
  state.shortlist = new Set([1]);
  kept.set("shortlist", "[1,2]"); // the other tab
  // Act and assert
  toggleShortlist(3);
  assert.equal(kept.get("shortlist"), "[1,2,3]");
  broken = true;
  toggleShortlist(4);
  toggleShortlist(5);
  assert.deepEqual([...state.shortlist], [1, 2, 3, 4, 5]);
});

test("a retry button in the status line isn't cut off on a phone", async () => {
  // Arrange
  const [css, source] = await Promise.all(["../css/app.css", "app.js"].map((file) => readFile(new URL(file, import.meta.url), "utf8")));
  const line = { classList: new Map() };
  line.classList.toggle = line.classList.set;
  const context = vm.createContext({ $: () => line });
  state.laData.set("937", { status: "failed" });
  const start = source.indexOf("function status(");
  vm.runInContext(source.slice(start, source.indexOf("\n}\n", start) + 3), context);
  // Act and assert: the class needs no newer browser, and its rule comes after the one that cuts the line short.
  context.status(`Showing distances. ${councilNotice("937")}`);
  assert.equal(line.classList.get("has-button"), true);
  context.status("Looking up postcode…");
  assert.equal(line.classList.get("has-button"), false);
  assert.match(css, /\.search-status:not\(:empty\) \{[^}]*nowrap[^}]*\}\s*\.search-status\.has-button \{ white-space: normal; \}/);
});

test("the notice that a council has no figures isn't cut off on a phone", async () => {
  // Arrange
  const source = await readFile(new URL("app.js", import.meta.url), "utf8");
  const cut = (name) => { const start = source.indexOf(`function ${name}(`); return source.slice(start, source.indexOf("\n}\n", start) + 3); };
  const line = { classList: new Map() };
  line.classList.toggle = line.classList.set;
  let notice = "We haven't added Example council's admissions cut-offs yet, so chances aren't shown for its schools.";
  const context = vm.createContext({ $: () => line, esc: String, councilNotice: () => notice });
  vm.runInContext(cut("status") + cut("showHomeStatus"), context);
  const wraps = () => {
    context.showHomeStatus({ label: "EX1 1AA" }, { la_code: "1", name: "Example" });
    return line.classList.get("has-button");
  };
  // Act and assert
  assert.equal(wraps(), true);
  assert.match(line.innerHTML, /We haven't added Example/);
  notice = "";
  assert.equal(wraps(), false); // without a notice the line stays short
});

test("a postcode service that is down is told as that, a postcode that doesn't exist as a wrong one", async () => {
  for (const [replies, blamed] of [[[503, 503], false], [[500, 404], false], [["offline"], false], [[404, 404], true]]) {
    // Arrange
    const { context, answers, said } = await search();
    const reasons = [];
    // Act
    const looking = context.applyPostcode("EX1 1AA", (why) => reasons.push(why));
    for (const status of replies) {
      const reply = answers.get("EX11AA");
      if (status === "offline") reply.reject(new Error("offline"));
      else reply.resolve({ ok: false, status });
      await nextTurn();
    }
    // Assert
    assert.equal(await looking, false);
    assert.match(said.at(-1), blamed ? /Check the postcode/ : /^The postcode service didn't respond\. Please try again\.$/);
    assert.deepEqual(reasons, blamed ? [] : [said.at(-1)]);
  }
});

test("when no council list arrives the page says so, and Try again works as often as it is needed", async () => {
  // Arrange
  const source = await readFile(new URL("app.js", import.meta.url), "utf8");
  const start = source.indexOf("  const las = await loadLaIndex();");
  const said = [];
  const waiting = [];
  const index = { las: [], laIndexFailed: true, arrives: [] };
  let button;
  const context = vm.createContext({
    state: index,
    status(html) { said.push(html); button = html.includes("<button") ? new EventTarget() : null; },
    $: () => button,
    on: (_, heard) => waiting.push(heard),
    async loadLaIndex() { index.las = index.arrives; waiting.forEach((heard) => heard()); return index.las; },
  });
  let started = false;
  vm.runInContext(`(async () => {${source.slice(start, source.indexOf('  on("home"', start))}})()`, context).then(() => { started = true; });
  await settle();
  // Act
  const first = said.at(-1);
  button?.dispatchEvent(new Event("click"));
  await settle();
  const second = said.at(-1);
  const early = started;
  index.laIndexFailed = false; // the lists arrived, with nothing in them
  waiting.forEach((heard) => heard());
  await settle();
  const empty = said.at(-1);
  index.laIndexFailed = true;
  waiting.forEach((heard) => heard());
  await settle();
  index.arrives = [{ la_code: "1" }];
  button?.dispatchEvent(new Event("click"));
  await settle();
  // Assert
  for (const words of [first, second]) assert.match(words, /We couldn't load the list of councils\. Check your connection\. <button [^>]*>Try again<\/button>/);
  assert.equal(empty, "School data is still being prepared. Please check back shortly.");
  assert.equal(early, false);
  assert.equal(started, true);
  assert.equal(said.at(-1), "");
});

test("a link on the shortlist names the school's council", () => {
  // Arrange
  const { root } = view();
  state.laByCode.set("938", { name: "Example" });
  state.byUrn.set(93801, { urn: 93801, name: "The starred school", _la: "938", _class: { group: "primary" } });
  state.shortlist = new Set([93801]);
  // Act
  renderShortlist(() => {});
  state.shortlist = new Set();
  // Assert
  assert.equal(new URLSearchParams(root.innerHTML.match(/href="#([^"]*)"/)[1]).get("la"), "938");
});

test("the Area page never shows the council a family has moved on from", async () => {
  // Arrange
  const { root } = view();
  emptyMap();
  const other = { classList: { remove() {} } }; // the parts filled in later
  document.querySelector = (selector) => (selector === "#view-area" ? root : other);
  for (const [code, name] of [["939", "Before"], ["940", "After"]]) {
    state.laByCode.set(code, { la_code: code, name });
    state.laByDistrict.set(`D${code}`, code);
  }
  const slow = Promise.withResolvers();
  globalThis.fetch = async (url) => {
    if (url.includes("/939/")) await slow.promise;
    return { ok: false, status: 404 };
  };
  root.innerHTML = "The council before";
  // Act
  state.home = { lat: 51, lon: 0, districtCode: "D939" };
  const before = renderArea();
  const meanwhile = root.innerHTML;
  state.home = { lat: 52, lon: 0, districtCode: "D940" };
  await renderArea();
  const after = root.innerHTML;
  slow.resolve();
  await before;
  await settle();
  state.home = null;
  // Assert
  assert.match(meanwhile, /Loading…/);
  assert.match(after, />After</);
  assert.equal(root.innerHTML, after);
});

test("a list that the filters leave empty doesn't say that schools are still loading", () => {
  // Arrange
  view();
  emptyMap();
  const parts = new Map();
  document.querySelector = (selector) => {
    if (!parts.has(selector)) parts.set(selector, new EventTarget());
    return parts.get(selector);
  };
  const away = { contains: ([lat]) => lat > 52, getCenter: () => ({ lat: 53, lng: 0 }) };
  const plain = L.map;
  L.map = () => Object.assign(plain(), { getBounds: () => away });
  initMap();
  initList(() => {});
  const { schools } = state;
  state.home = { lat: 51, lon: 0, label: "EX1 1AA" };
  state.schools = [{ urn: 94101, name: "The school in view", lat: 53, lon: 0, _la: "941", _class: { group: "primary" } }];
  const reach = document.querySelector("#filter-reach");
  const summary = () => document.querySelector("#list-summary").innerHTML;
  // Act
  reach.value = "reach";
  reach.dispatchEvent(new Event("input"));
  const filtered = summary();
  state.schools = [];
  renderList(() => {});
  const loading = summary();
  reach.value = "";
  reach.dispatchEvent(new Event("input"));
  Object.assign(state, { schools, home: null });
  // Assert
  assert.match(filtered, /None of the schools we've loaded here match your filters\./);
  assert.doesNotMatch(filtered, /Still loading/);
  assert.match(loading, /Still loading schools for this area/);
});

/** The part of a school's page that a tab fills: what is put in it, its last element, and its year buttons. */
class Tab {
  #html = "";
  #inner = null;
  buttons = [];
  get innerHTML() { return this.#inner ? this.#html.replace(/<div><\/div>$/, () => `<div>${this.#inner.innerHTML}</div>`) : this.#html; }
  set innerHTML(html) { this.#html = html; this.#inner = html.endsWith("<div></div>") ? new Tab() : null; }
  get lastElementChild() { return this.#inner; }
  insertAdjacentHTML(_, html) { this.#html = html + this.#html; }
  querySelector() { return null; }
  querySelectorAll(selector) {
    if (!selector.includes("years")) return [];
    this.buttons = [...this.#html.matchAll(/data-year="(\d+)"/g)].map(([, year]) => Object.assign(new EventTarget(), { dataset: { year } }));
    return this.buttons;
  }
}

/** The admissions tab of a school run by the council "Next door", for a home in "Example". */
async function acrossTheBorder(home) {
  const { root } = view();
  emptyMap();
  const tab = new Tab();
  document.querySelector = (selector) => (selector === "#school-body" ? tab : root);
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  for (const [code, name] of [["942", "Example"], ["943", "Next door"]]) {
    state.laByCode.set(code, { la_code: code, name });
    state.laByDistrict.set(`D${code}`, code);
  }
  const drawn = { allocation: "random_by_zone" };
  state.laData.set("943", { admissions: { primary: { 94301: { years: { 2025: drawn, 2026: drawn } } } } });
  state.byUrn.set(94301, { urn: 94301, name: "The school next door", _la: "943", _class: { group: "primary" } });
  state.home = { lat: 51, lon: 0, districtCode: "D942", ...home };
  await renderSchool(94301, { tab: "admissions" });
  await settle();
  state.home = null;
  return tab;
}

test("choosing another year keeps the note about which council to apply through", async () => {
  // Arrange
  const tab = await acrossTheBorder({ precision: "postcode" });
  const figures = tab.lastElementChild || tab;
  assert.match(tab.innerHTML, /You apply through <strong>Example<\/strong>.*Who was offered a place in 2026/s);
  // Act
  figures.buttons.find((button) => button.dataset.year === "2025").dispatchEvent(new Event("click"));
  // Assert
  assert.match(tab.innerHTML, /You apply through <strong>Example<\/strong>.*Who was offered a place in 2025/s);
});

test("a council taken from the postcode nearest a pin is given as one to check", async () => {
  // Act
  const [pin, postcode, located] = [await acrossTheBorder({ precision: "pin" }), await acrossTheBorder({ precision: "postcode" }), await acrossTheBorder({ precision: "pin", located: true })];
  // Assert
  assert.match(pin.innerHTML, /We took Example from the postcode nearest your pin\. If you live close to a border, check that it is your council before you apply\./);
  for (const { innerHTML } of [postcode, located]) {
    assert.match(innerHTML, /You apply through <strong>Example/);
    assert.doesNotMatch(innerHTML, /nearest your pin/);
  }
});
