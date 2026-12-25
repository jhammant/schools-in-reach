import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

// A made-up spot in a made-up council, so the tests need no data and no network.
const HERE = { latitude: 52.123456, longitude: -1.654321, accuracy: 25 };
const POSTCODE = { postcode: "ZZ1 1ZZ", admin_district: "Exampleshire", country: "England", codes: { admin_district: "E99000001" } };
const NEXT_DOOR = { postcode: "ZZ2 2ZZ", admin_district: "Otherham", country: "England", codes: { admin_district: "E99000002" } };
const square = (la_code, west, south) => ({ type: "Feature", properties: { la_code }, geometry: { type: "Polygon", coordinates: [[[west, south], [west + 1, south], [west + 1, south + 1], [west, south + 1], [west, south]]] } });
const COUNCIL = square("999", -2, 52), OTHERHAM = square("998", -1, 52), WALES = square("997", -3, 52);

const saved = new Map();
const logged = [];
const requests = [];
let asked = [];
let lookup;
const boundaries = [];
let drawn = ["uk", "england"]; // whose boundaries the site can load

globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)) };
for (const level of ["log", "info", "warn", "error"]) {
  const real = console[level].bind(console);
  console[level] = (...args) => { logged.push(args.join(" ")); real(...args); };
}
const geolocation = { getCurrentPosition: (ok, fail, options) => asked.push({ ok: (coords = HERE) => ok({ coords }), fail: (code) => fail({ code, message: "" }), options }) };
globalThis.window = { isSecureContext: true };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { geolocation } });
globalThis.location = { href: "https://schools.example/" };
/** The look-up's answer to one place: these postcodes, nearest first. */
const answer = (...postcodes) => ({ result: [{ result: postcodes.length ? postcodes : null }] });
globalThis.fetch = async (url, { body = "" } = {}) => {
  requests.push(`${url} ${body}`);
  const reply = (json, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => json });
  if (String(url).startsWith("https://api.postcodes.io/")) return lookup(reply, JSON.parse(body).geolocations[0]);
  if (String(url).includes("la_boundaries_lite")) return reply({ features: drawn.some((where) => String(url).includes(`/${where}/`)) ? boundaries : [] }, drawn.length > 0);
  if (String(url).endsWith("uk/wales_las.json")) return reply({ las: [{ la_code: "997", name: "Llanexample", nation: "Wales", lad_codes: [], bbox: [-3, 52, -2, 53], centroid: [52.5, -2.5] }] });
  if (String(url).endsWith("england/las.json")) return reply({ las: [
    { la_code: "999", name: "Exampleshire County", lad_codes: ["E99000001", "E99000003"], bbox: [-2, 52, -1, 53], centroid: [52.5, -1.5] },
    { la_code: "998", name: "Otherham", lad_codes: ["E99000002"], bbox: [-1, 52, 0, 53], centroid: [52.5, -0.5] },
  ] });
  return reply({});
};

const { wireLocate, dropLocation, rememberHome, savedHome } = await import("./locate.js");

class Control extends EventTarget {
  hidden = false;
  textContent = "Use my location";
  attributes = new Map();
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  press() { this.dispatchEvent(new Event("click")); }
  type() { this.dispatchEvent(new Event("input")); }
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };

/** A button beside a field, as a page wires it. */
function wired(options = {}) {
  const button = new Control(), input = new Control(), homes = [], said = [];
  wireLocate(button, { input, say: (text) => said.push(text), use: async (home) => { homes.push(home); }, ...options });
  return { button, input, homes, said };
}

beforeEach(() => {
  asked = [];
  requests.length = logged.length = 0;
  saved.clear();
  window.isSecureContext = true;
  navigator.geolocation = geolocation;
  lookup = (reply) => reply(answer(POSTCODE));
  boundaries.splice(0, 9, COUNCIL, OTHERHAM, WALES);
});

test("nothing is asked until the button is pressed, and one press asks once", async () => {
  // Arrange
  const { button, homes, said } = wired();
  await settle();
  const onLoading = asked.length;

  // Act
  button.press();
  button.press();
  const waiting = [button.textContent, button.attributes.get("aria-disabled")];
  asked[0].ok();
  await settle();

  // Assert
  assert.equal(onLoading, 0);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].options.timeout, 10000);
  assert.equal(asked[0].options.maximumAge, 0, "where they are now, not where they were a minute ago");
  assert.deepEqual(waiting, ["Finding your location…", "true"]);
  assert.deepEqual([button.textContent, button.attributes.has("aria-disabled")], ["Use my location", false]);
  assert.equal(homes.length, 1);
  assert.deepEqual([homes[0].lat, homes[0].lon, homes[0].district], [52.1235, -1.6543, "Exampleshire"], "rounded to about ten metres");
  assert.deepEqual(said, [""]);
});

test("when it fails, one sentence says what to do and the button works again", async () => {
  const outside = { ...POSTCODE, country: "Isle of Man" };
  const cases = [
    ["refused", (ask) => ask.fail(1), /isn't sharing your location/],
    ["switched off", (ask) => ask.fail(2), /couldn't find your location/],
    ["too slow", (ask) => ask.fail(3), /took too long/],
    ["too rough", (ask) => ask.ok({ ...HERE, accuracy: 5000 }), /only tell roughly/],
    ["outside the UK, near a postcode", (ask) => ask.ok(), /outside the UK/, () => { lookup = (reply) => reply(answer(outside)); }],
    ["far from any postcode and council", (ask) => ask.ok({ ...HERE, latitude: 40 }), /found no postcode near you/, () => { lookup = (reply) => reply(answer()); }],
    ["far from any council, and the look-up is down", (ask) => ask.ok({ ...HERE, latitude: 40 }), /couldn't look up your location/, () => { lookup = () => { throw new Error("offline"); }; }],
  ];
  for (const [name, answer, words, arrange] of cases) {
    // Arrange
    asked = [];
    arrange?.();
    const { button, homes, said } = wired();

    // Act
    button.press();
    answer(asked[0]);
    await settle();

    // Assert
    assert.match(said.at(-1), words, name);
    assert.match(said.at(-1), /, so please type a postcode instead\.$/, name);
    assert.equal(homes.length, 0, name);
    assert.equal(button.attributes.has("aria-disabled"), false, name);
    button.press();
    assert.equal(asked.length, 2, `${name}: it can be pressed again`);
    dropLocation();
  }
});

test("typing while it waits wins, and the late position is dropped", async () => {
  // Arrange
  const { button, input, homes, said } = wired();

  // Act
  button.press();
  input.type();
  const free = !button.attributes.has("aria-disabled");
  asked[0].ok();
  await settle();

  // Assert
  assert.ok(free, "the button stops waiting at once");
  assert.deepEqual(homes, []);
  assert.deepEqual(said, [""]);
  assert.deepEqual(requests, [], "a dropped position is not looked up");
});

test("typing during the look-up wins too, and so does a newer press elsewhere on the page", async () => {
  // Arrange
  let found;
  lookup = (reply) => new Promise((done) => { found = () => done(reply(answer(POSTCODE))); });
  const first = wired(), second = wired();

  // Act
  first.button.press();
  asked[0].ok();
  await settle();
  first.input.type();
  found();
  await settle();
  lookup = (reply) => reply(answer(POSTCODE));
  first.button.press();
  second.button.press();
  asked[1].ok();
  asked[2].ok();
  await settle();

  // Assert
  assert.deepEqual(first.homes, []);
  assert.equal(second.homes.length, 1);
});

test("with something else to answer first, nothing is asked", () => {
  // Arrange
  const { button } = wired({ ready: () => false });

  // Act
  button.press();

  // Assert
  assert.equal(asked.length, 0);
});

test("without geolocation, or without https, the button isn't there", () => {
  // Arrange, Act
  navigator.geolocation = undefined;
  const none = wired().button.hidden;
  navigator.geolocation = geolocation;
  window.isSecureContext = false;
  const insecure = wired().button.hidden;

  // Assert
  assert.deepEqual([none, insecure], [true, true]);
});

test("when the postcode look-up is down, the map still gets its place, without a council's name", async () => {
  // Arrange
  lookup = () => { throw new Error("offline"); };
  const { button, homes } = wired();

  // Act
  button.press();
  asked[0].ok();
  await settle();

  // Assert
  assert.deepEqual([homes[0].lat, homes[0].country, homes[0].district, homes[0].districtCode], [52.1235, undefined, undefined, undefined]);
});

test("the council is named only when postcodes and boundaries agree beyond doubt", async () => {
  const unsure = /can't be sure which council you're in, so please/;
  const countryside = (postcode) => (reply, place) => reply(place.radius === 2000 ? answer(postcode) : answer());
  const welsh = { ...POSTCODE, country: "Wales", admin_district: "Llanexample", codes: { admin_district: "W99000001" } };
  const irish = { ...POSTCODE, country: "Northern Ireland", codes: { admin_district: "N99000001" } };
  const cases = [
    // name, the world, then: may the how-to-apply page use it, the council that is named, the nation that is named
    ["in town", {}, true, "Exampleshire", "England"],
    ["two districts of one county", { lookup: (reply) => reply(answer(POSTCODE, { ...NEXT_DOOR, codes: { admin_district: "E99000003" } })) }, true, "Exampleshire", "England"],
    ["at the seaside", { coords: { ...HERE, latitude: 52.0005 } }, true, "Exampleshire", "England"],
    ["both sides of a border are near", { lookup: (reply) => reply(answer(POSTCODE, NEXT_DOOR)) }, false, undefined, "England"],
    ["every postcode near is over the border", { lookup: (reply) => reply(answer(NEXT_DOOR, NEXT_DOOR)) }, false, undefined, "England"],
    ["every postcode is right, but the border may be nearer than our lines say", { coords: { ...HERE, longitude: -1.002 } }, false],
    ["the browser is a few streets out", { coords: { ...HERE, accuracy: 600 } }, false],
    ["countryside, and the nearest postcode is over the border", { lookup: countryside(NEXT_DOOR) }, false],
    ["countryside, whatever our own boundaries say", { lookup: countryside(POSTCODE) }, false],
    ["an answer without codes", { lookup: (reply) => reply(answer({ postcode: "ZZ1 1ZZ", country: "England" })) }, false, undefined, "England"],
    ["just outside every council, near a UK postcode", { lookup: (reply) => reply(answer(irish)), coords: { ...HERE, latitude: 40 } }, false],
    ["the look-up is down", { lookup: () => { throw new Error("offline"); } }, false],
    ["Wales", { lookup: (reply) => reply(answer(welsh)), coords: { ...HERE, longitude: -2.5 } }, true, "Llanexample", "Wales"],
    ["Wales, close to land that is on no map of ours", { lookup: (reply) => reply(answer(welsh)), coords: { ...HERE, longitude: -2.5, latitude: 52.0005 } }, false],
    ["Wales, close to another council", { lookup: (reply) => reply(answer(welsh, { ...welsh, admin_district: "Aberexample" })), coords: { ...HERE, longitude: -2.5 } }, true, undefined, "Wales"],
  ];
  for (const [name, world, fits, council, nation] of cases) {
    // Arrange
    asked = [];
    lookup = world.lookup ?? ((reply) => reply(answer(POSTCODE)));
    const page = wired({ council: true }), map = wired();

    // Act
    page.button.press();
    asked[0].ok(world.coords);
    await settle();
    map.button.press();
    asked[1].ok(world.coords);
    await settle();

    // Assert
    assert.equal(page.homes.length, fits ? 1 : 0, name);
    if (!fits) assert.match(page.said.at(-1), unsure, name);
    assert.equal(map.homes.length, 1, `${name}: distances on the map work all the same`);
    assert.deepEqual([map.homes[0].district, map.homes[0].country], [council, nation], name);
    assert.equal(Boolean(map.homes[0].districtCode), Boolean(council), name);
  }
});

test("a location that an earlier version kept is forgotten, a typed postcode is not", () => {
  // Arrange
  const typed = { lat: 52.5, lon: -1.5, label: "ZZ1 1ZZ", precision: "postcode" };
  saved.set("home", JSON.stringify({ lat: 52.123456, lon: -1.654321, label: "your location", precision: "pin" }));

  // Act
  const kept = savedHome(), left = saved.get("home");
  rememberHome(typed);

  // Assert
  assert.deepEqual([kept, left], [null, "null"]);
  assert.deepEqual(savedHome(), typed);
});

test("a browser may still hold yesterday's util.js and state.js, so nothing new is imported from them", async () => {
  // Arrange: what those two offered before this button came.
  const before = {
    "./util.js": ["SITE", "$", "$$", "esc", "store"],
    "./state.js": ["state", "load", "lasAtPoints", "ringPoints", "loadLaIndex", "laForDistrict", "nationOf"],
  };

  // Act
  const text = await readFile(new URL("locate.js", import.meta.url), "utf8");
  const wanted = [...text.matchAll(/^import \{ ([^}]*) \} from "([^"]*)";$/gm)];

  // Assert
  assert.equal(wanted.length, 2);
  for (const [, names, from] of wanted) for (const name of names.split(", ")) assert.ok(before[from].includes(name), `${name} from ${from}`);
});

test("a position never reaches storage, a log, this site's requests or the page address", async () => {
  // Arrange
  const { button, homes } = wired({ use: async (home) => { homes.push(home); rememberHome(home); } });
  const typed = { lat: 52.5, lon: -1.5, label: "ZZ1 1ZZ", precision: "postcode" };
  const traces = (text) => /52\.12|1\.654/.test(text);

  // Act
  button.press();
  asked[0].ok();
  await settle();
  const stored = JSON.stringify([...saved]);
  rememberHome(typed);

  // Assert
  assert.equal(homes.length, 1);
  assert.equal(saved.has("home"), true);
  assert.ok(!traces(stored), stored);
  assert.ok(!traces(logged.join("\n")));
  const told = requests.filter(traces).map((request) => request.split(" ")[0]);
  assert.deepEqual(told, ["https://api.postcodes.io/postcodes"], "only the postcode look-up is told, and not in its address");
  assert.ok(!requests.some((request) => /52\.1234|1\.6543\d/.test(request)), "and only rounded");
  assert.equal(location.href, "https://schools.example/");
  assert.deepEqual(JSON.parse(saved.get("home")), typed, "a searched postcode is still remembered");
});

test("every place that asks for a home postcode has the button, and only locate.js asks the browser", async () => {
  // Arrange
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const scripts = (await readdir(new URL(".", import.meta.url))).filter((name) => /^[^.]+\.js$/.test(name));

  // Act
  const askers = [];
  for (const name of scripts) if (/geolocation/.test(await read(name))) askers.push(name);
  const places = await Promise.all(["../index.html", "../apply.html", "welcome.js", "helpme.js"].map(read));

  // Assert
  assert.deepEqual(askers, ["locate.js"]);
  for (const place of places) {
    const button = place.match(/<button type="button" class="btn secondary locate-btn"[^>]*>([^<]*)<|<button type="button" id="locate" class="btn secondary locate-btn" hidden>([^<]*)</);
    assert.match(button?.[1] ?? button?.[2] ?? "", /Use my location$/);
  }
  assert.doesNotMatch(await read("app.js"), /store\.set\("home"/, "homes are saved through rememberHome only");
});

test("without the drawn boundaries of the whole UK no council is named", async () => {
  // Arrange: a copy of the page's code for each world, because the boundaries are read once
  const here = (name) => new URL(name, import.meta.url).href;
  const text = await readFile(new URL("locate.js", import.meta.url), "utf8");
  for (const [name, have] of [["neither file", []], ["England's alone", ["england"]], ["both files empty", ["nowhere"]]]) {
    drawn = have;
    asked = [];
    const own = `./state.js?${encodeURIComponent(name)}`;
    const source = text.replace(/"\.\/state\.js"/, JSON.stringify(here(own))).replace(/"\.\/(\w+\.js)"/g, (_, file) => JSON.stringify(here(`./${file}`)));
    const { wireLocate: wire } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
    const { lasAtPoints } = await import(own);
    lookup = (reply) => reply(answer(POSTCODE));
    const button = new Control();
    const homes = [];

    // Act
    wire(button, { say: () => {}, use: async (home) => { homes.push(home); } });
    button.press();
    asked[0].ok();
    await settle();

    // Assert
    assert.deepEqual(await lasAtPoints([{ lat: 52.1235, lon: -1.6543 }]), ["999"], `${name}: the rest of the site would name one`);
    assert.deepEqual([homes[0].lat, homes[0].district, homes[0].country], [52.1235, undefined, undefined], name);
  }
});
