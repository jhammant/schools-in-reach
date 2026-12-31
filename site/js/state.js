import { SITE, getJSON, milesBetween, store, pointInGeometry } from "./util.js";

const cache = new Map();

/** Fetch a data file once. Optional files resolve to null so a missing dataset hides its section instead of breaking the page. */
export function load(name, retry = false) {
  const cached = cache.get(name);
  if (cached && !(retry && cached.resolve)) return cached.promise;

  // Existing callers follow the new request. A late answer cannot replace it.
  const entry = {};
  entry.promise = new Promise((resolve) => { entry.resolve = resolve; });
  cache.set(name, entry);
  cached?.resolve(entry.promise);
  getJSON(SITE.dataBase + name).catch((err) => {
    if (err.status === 404 && /\/(admissions|league_tables)\.json$/.test(name)) return {};
    console.warn(`[data] ${err.message}`);
    return null;
  }).then((data) => {
    if (cache.get(name) !== entry) return;
    if (data == null) cache.delete(name);
    entry.resolve(data);
    delete entry.resolve;
  });
  return entry.promise;
}

/** A file inside one local authority's folder, e.g. laFile("204", "ofsted.json"). */
export const laFile = (laCode, name) => load(`la/${laCode}/${name}`);

export const state = {
  livesIn: "", // the nation the family named, for a home that doesn't say
  las: [], // index of English local authorities
  laIndexLoaded: false,
  laIndexFailed: false,
  laByCode: new Map(),
  laByDistrict: new Map(), // ONS district code -> DfE LA code, from the official lookup
  laData: new Map(), // la_code -> { admissions, ofsted, schoolCount, status }
  schools: [],
  byUrn: new Map(),
  home: null, // { lat, lon, label, postcode?, district? }
  shortlist: new Set(store.get("shortlist", [])),
  // urn -> la_code, so a shortlisted school can be reloaded after a refresh anywhere on the map.
  shortlistLa: store.get("shortlistLa", {}),
};

const listeners = new Map();
export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
}
export function emit(event, payload) {
  (listeners.get(event) || []).forEach((fn) => fn(payload));
}

export async function loadLaIndex({ retry = false } = {}) {
  state.laIndexLoaded = false;
  const [index, geometry, ...nations] = await Promise.all([
    load("england/las.json", retry),
    load("england/la_geometry.json", retry),
    // Each nation ships its own council index; a missing one just means it isn't built yet.
    load("uk/wales_las.json", retry),
    load("uk/scotland_las.json", retry),
    load("uk/northern_ireland_las.json", retry),
  ]);
  state.las = [...(index?.las || [])];
  nations.forEach((n) => (n?.las || []).forEach((la) => state.las.push({ ...la, nation: la.nation || la.region })));
  state.las.forEach((la) => state.laByCode.set(String(la.la_code), la));
  // School-derived district lists include schools a council runs outside its own borders, so prefer the ONS mapping.
  Object.entries(geometry?.las || {}).forEach(([code, g]) => (g.lad_codes || []).forEach((lad) => state.laByDistrict.set(lad, code)));
  // Outside England a council's own ONS code is the district code.
  state.las.forEach((la) => (la.lad_codes || []).forEach((lad) => { if (!state.laByDistrict.has(lad)) state.laByDistrict.set(lad, String(la.la_code)); }));
  state.laIndexFailed = !index || nations.includes(null);
  state.laIndexLoaded = true;
  emit("laIndex");
  return state.las;
}

/** "England", "Wales", "Scotland" or "Northern Ireland" for a council code. */
export function nationOf(code) {
  const nation = state.laByCode.get(String(code))?.nation;
  if (nation) return nation;
  // Saved plans can open before the index loads. Wales uses DfE codes 660–681.
  if (/^S\d{8}$/.test(code)) return "Scotland";
  if (/^N\d{8}$/.test(code)) return "Northern Ireland";
  if (/^W\d{8}$/.test(code) || (code >= 660 && code <= 681)) return "Wales";
  return "England";
}

/** The nation a home is in, or null when nothing about it says so. */
export const homeNation = (home) => home?.country || (home?.districtCode ? nationOf(home.districtCode) : null);

/** Local authorities whose school bounding box overlaps a lat/lon box, nearest first. */
export function lasInBounds(south, west, north, east, centre) {
  const hits = state.las.filter((la) => {
    const [w, s, e, n] = la.bbox || [];
    return la.bbox && w <= east && e >= west && s <= north && n >= south;
  });
  if (centre) hits.sort((a, b) => milesBetween(centre, { lat: a.centroid[0], lon: a.centroid[1] }) - milesBetween(centre, { lat: b.centroid[0], lon: b.centroid[1] }));
  return hits.map((la) => String(la.la_code));
}

export function lasNear(point, miles = 3) {
  const dLat = miles / 69.05;
  const dLon = miles / (Math.cos((point.lat * Math.PI) / 180) * 69.17);
  return lasInBounds(point.lat - dLat, point.lon - dLon, point.lat + dLat, point.lon + dLon, point);
}

let boundaries = null;

/** Simplified council boundaries with a bounding box per feature, for point-in-council lookups. */
async function loadBoundaries() {
  if (!boundaries) {
    boundaries = load("uk/la_boundaries_lite.geojson")
      .then((fc) => fc || load("england/la_boundaries_lite.geojson"))
      .then((fc) =>
      (fc?.features || []).map((f) => {
        let w = 180, s = 90, e = -180, n = -90;
        const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
        walk(f.geometry.coordinates);
        return { code: String(f.properties.la_code), geometry: f.geometry, bbox: [w, s, e, n] };
      }),
      );
  }
  return boundaries;
}

/** Councils containing any of these points, in order of first hit. Falls back to school bounding boxes if boundaries are unavailable. */
export async function lasAtPoints(points) {
  const shapes = await loadBoundaries();
  if (!shapes.length) {
    const p = points[0];
    return p ? lasNear(p, 1) : [];
  }
  const found = [];
  points.forEach(({ lat, lon }) => {
    const hit = shapes.find((b) => lon >= b.bbox[0] && lon <= b.bbox[2] && lat >= b.bbox[1] && lat <= b.bbox[3] && pointInGeometry(lon, lat, b.geometry));
    if (hit && !found.includes(hit.code)) found.push(hit.code);
  });
  return found;
}

/** The point itself plus a ring of points `miles` away: which councils matter for someone living here. */
export function ringPoints(point, miles, steps = 8) {
  const dLat = miles / 69.05;
  const dLon = miles / (Math.cos((point.lat * Math.PI) / 180) * 69.17);
  return [point, ...Array.from({ length: steps }, (_, i) => {
    const a = (i * 2 * Math.PI) / steps;
    return { lat: point.lat + dLat * Math.cos(a), lon: point.lon + dLon * Math.sin(a) };
  })];
}

/** The council of the loaded school nearest a point: a cheap stand-in for "which council is this". */
export function nearestLoadedLa(point) {
  let best = null;
  let bestD = Infinity;
  for (const s of state.schools) {
    if (s.lat == null) continue;
    const d = (s.lat - point.lat) ** 2 + ((s.lon - point.lon) * Math.cos((point.lat * Math.PI) / 180)) ** 2;
    if (d < bestD) { bestD = d; best = s._la; }
  }
  return best;
}

export const laForDistrict = (ladCode) => {
  const code = state.laByDistrict.get(ladCode);
  if (code) return state.laByCode.get(code) || null;
  return state.las.find((la) => (la.lad_codes || []).includes(ladCode)) || null;
};

const inflight = new Map();

/** Load schools, admissions and Ofsted for these local authorities (once each) and merge them into state. */
export async function ensureLas(codes, { retry = false } = {}) {
  // A schools event can itself request schools. Only retry failed files on request.
  const wanted = [...new Set(codes.map(String))].filter((c) =>
    state.laByCode.has(c) && (!state.laData.has(c) || (retry && state.laData.get(c).status === "failed") || inflight.has(c)));
  if (!wanted.length) return false;
  await Promise.all(wanted.map((code) => {
    if (!retry && inflight.has(code)) return inflight.get(code);
    if (state.laData.has(code)) state.laData.get(code).status = "retrying";
    const files = ["schools.json", "admissions.json", "ofsted.json"].map((file) => load(`la/${code}/${file}`, retry));
    const request = Promise.all(files).then(([schools, admissions, ofsted]) => {
      if (inflight.get(code) !== request) return inflight.get(code);
      const rows = Array.isArray(schools) ? schools : schools?.schools || [];
      // Check the whole file before putting any of its schools on the map.
      const prepared = rows.map((s) => {
        const urn = Number(s?.urn);
        if (!Number.isSafeInteger(urn) || urn <= 0) throw new Error(`Invalid school in ${code}`);
        return { ...s, urn, _la: code, _class: classify(s) };
      });
      for (const s of prepared) {
        if (s._class.hidden || state.byUrn.has(s.urn)) continue;
        if (state.home && s.lat != null) s._dist = milesBetween(state.home, s);
        state.byUrn.set(s.urn, s);
        state.schools.push(s);
      }
      const hasRows = admissions && (Object.keys(admissions.secondary || {}).length || Object.keys(admissions.primary || {}).length);
      const status = schools == null || admissions == null ? "failed" : "ready";
      state.laData.set(code, { admissions: hasRows ? admissions : null, ofsted, schoolCount: rows.length, status });
    }).catch((err) => {
      cache.delete(`la/${code}/schools.json`);
      console.warn(`[data] ${err.message}`);
      state.laData.set(code, { status: "failed" });
    }).finally(() => {
      if (inflight.get(code) === request) inflight.delete(code);
    });
    inflight.set(code, request);
    return request;
  }));
  emit("schools", wanted);
  return true;
}

export function setHome(home) {
  // The nation a family named is that of the home it was asked about, not of the next one.
  if (home?.lat !== state.home?.lat || home?.lon !== state.home?.lon) state.livesIn = "";
  state.home = home;
  state.schools.forEach((s) => {
    s._dist = home && s.lat != null ? milesBetween(home, s) : null;
  });
  emit("home", home);
}

let shortlistSaved = true;

export function toggleShortlist(urn) {
  const key = Number(urn);
  const remove = state.shortlist.has(key);
  if (shortlistSaved) { // another tab may have changed it since
    state.shortlist = new Set(store.get("shortlist", []));
    state.shortlistLa = store.get("shortlistLa", {});
  }
  if (remove) {
    state.shortlist.delete(key);
    delete state.shortlistLa[key];
  } else {
    state.shortlist.add(key);
    const la = state.byUrn.get(key)?._la;
    if (la) state.shortlistLa[key] = la;
  }
  shortlistSaved = [store.set("shortlistLa", state.shortlistLa), store.set("shortlist", [...state.shortlist])].every(Boolean);
  emit("shortlist", state.shortlist);
}

/** Classify a school for filters, colours and which results to show. */
export function classify(s) {
  const phase = (s.phase || "").toLowerCase();
  const typeGroup = (s.type_group || "").toLowerCase();
  const type = (s.type || "").toLowerCase();
  const cityTechnology = type === "city technology college";
  const independent = !cityTechnology && typeGroup.includes("independent");
  const typeLabel = cityTechnology ? s.type : independent ? "Independent" : s.type_group;
  let group;
  if (typeGroup.includes("special") || type.includes("special") || type.includes("pupil referral") || type.includes("alternative provision")) group = "special";
  else if (phase === "nursery") group = "nursery";
  else if (phase.includes("primary")) group = "primary";
  else if (phase.includes("secondary")) group = "secondary";
  else if (phase.includes("all-through") || phase.includes("all through")) group = "allthrough";
  else if (phase.includes("16")) group = "post16";
  else {
    const lo = Number(s.age_low);
    const hi = Number(s.age_high);
    if (hi && hi <= 11) group = "primary";
    else if (lo >= 16) group = "post16";
    else if (lo >= 10) group = "secondary";
    else if (hi >= 16) group = "allthrough";
    else group = "primary";
  }
  const hasSixth = s.sixth_form === true || /has a sixth form/i.test(String(s.sixth_form || "")) || Number(s.age_high) >= 18;
  // Not schools a parent is choosing between: universities, online providers and other odd register entries.
  const hidden = typeGroup.includes("universities") || /higher education|online provider|miscellaneous|other government department|offshore|overseas|service children/.test(type);
  // FE colleges only appear when looking for sixth form / 16+ options.
  const college = typeGroup.includes("colleges");
  if (college) group = "post16";
  return { group, independent, typeLabel, hasSixth, hidden, college };
}

export const GROUP_META = {
  primary: { label: "Primary", color: "--s1" },
  secondary: { label: "Secondary", color: "--s2" },
  allthrough: { label: "All-through", color: "--s3" },
  post16: { label: "Sixth form / 16+", color: "--s3" },
  nursery: { label: "Nursery school", color: "--s3" },
  special: { label: "Special school", color: "--s3" },
};

/** Faith schools usually rank faith criteria before distance, so a distance-only chance can mislead. */
/**
 * State grammar schools: they admit on an entrance test (the 11+), per the DfE register.
 * Independent schools also test, but they charge fees and run their own process, so they
 * are left out here and described on their own pages instead.
 */
export const isSelectiveSchool = (s) =>
  /selective/i.test(s?.admissions_policy || "") &&
  !/non.selective/i.test(s?.admissions_policy || "") &&
  !s?._class?.independent;

export const isFaithSchool = (s) => Boolean(s?.religious_character) && !/does not apply|^none$|not applicable/i.test(s.religious_character);

export function matchesPhase(s, wanted) {
  if (!wanted) return true;
  const { group, hasSixth } = s._class;
  // The register can be behind: a "Secondary" whose council publishes Reception figures takes Reception children too.
  if (INTAKES[wanted]) return group === wanted || group === "allthrough" || admissionsRecords(s.urn, wanted).length > 0;
  if (wanted === "post16") return group === "post16" || hasSixth;
  return group === wanted;
}

/** What each phase's admissions figures are for, in the words families use. */
export const INTAKES = { primary: "Reception", secondary: "Year 7" };
const SCOTTISH_INTAKES = { primary: "P1", secondary: "S1" };
export const schoolNation = (s) => s.nation || nationOf(s._la);
export const isScottish = (s) => schoolNation(s) === "Scotland";
export const intakeLabels = (s) => isScottish(s) ? SCOTTISH_INTAKES : INTAKES;

/**
 * Every admissions record a school has. An all-through school can have two, Reception and Year 7, with
 * very different cut-offs, so a view that knows the phase asks for that intake only.
 */
export function admissionsRecords(urn, phase) {
  const s = state.byUrn.get(Number(urn));
  const a = s && state.laData.get(s._la)?.admissions;
  if (!a) return [];
  const key = String(urn);
  return (INTAKES[phase] ? [phase] : Object.keys(INTAKES)).filter((p) => a[p]?.[key]).map((p) => ({ phase: p, ...a[p][key] }));
}

/**
 * One admissions record, or null. With "primary" or "secondary" it is that intake's or nothing, never the
 * other intake's figures. Without a phase, use admissionsRecords wherever a school with both matters.
 */
export const admissionsFor = (urn, phase) => admissionsRecords(urn, phase).at(-1) || null;

/** Published intakes override register ages. Some Reception classes are registered from five. */
export function outsideIntake(s, phase, record = admissionsFor(s.urn, phase)) {
  if (isScottish(s)) return s._class.group !== "allthrough" && s._class.group !== phase;
  if (record) return false;
  return phase === "primary"
    ? s.age_low >= 7 || s._class.group === "nursery" || s._class.group === "post16"
    : s.age_low >= 12 || (s.age_high > 0 && s.age_high <= 11);
}

/** Whether a school takes children into both Reception and Year 7. */
export const takesBothIntakes = (s) => Object.keys(INTAKES).every((phase) => matchesPhase(s, phase));

/**
 * One piece of HTML per admissions record. When the view hasn't chosen a phase and the school takes both
 * intakes, each says which one it is for, even if we only have figures for one of them.
 */
export function perIntake(s, html, phase) {
  const named = !INTAKES[phase] && takesBothIntakes(s);
  return admissionsRecords(s.urn, phase)
    .map((rec) => {
      const part = html(rec);
      return part && named ? `<div><span class="small muted">${intakeLabels(s)[rec.phase]}</span> ${part}</div>` : part;
    })
    .join("");
}

/** Whether we hold any admissions allocation data for a school's council. */
export const hasAdmissionsData = (s) => Boolean(s && state.laData.get(s._la)?.admissions);

export const laName = (code) => state.laByCode.get(String(code))?.name || "this council";
