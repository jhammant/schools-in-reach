import { SITE, $, $$, esc, store, timeLimit } from "./util.js";
import { state, setHome, on, loadLaIndex, ensureLas, lasAtPoints, ringPoints, laForDistrict, admissionsFor, nearestLoadedLa } from "./state.js";
import * as mapApi from "./map.js";
import { initList, renderList } from "./list.js";
import { renderSchool, preferredTab } from "./school.js";
import { renderLeague } from "./league.js";
import { renderArea } from "./area.js";
import { renderShortlist } from "./shortlist.js";
import { councilNotice } from "./admissions.js";
import { ofstedHeadline } from "./ofsted.js";
import { initCatchments, renderCatchments, setCatchmentsVisible, highlightCatchment } from "./catchments.js";
import { initPlanner } from "./planner.js";
import { initAds } from "./ads.js";
import { initAnalytics, track } from "./analytics.js";
import { initWelcome } from "./welcome.js";
import { initHelpMe } from "./helpme.js";
import { UK_NATIONS, wireLocate, dropLocation, nearestPostcode, savedHome, rememberHome } from "./locate.js";
import { CONFIG } from "./config.js";
import { createReportOffer } from "./report-offer.js";

let activeView = "schools";
let planner = null;
let listScroll = 0;

let namesHome = false; // whether the status line says which home the distances are from

function status(html, { home = false, wrap = html.includes("<button") } = {}) {
  namesHome = home;
  $("#search-status").innerHTML = html;
  $("#search-status").classList.toggle("has-button", wrap); // on a phone the line is cut short, a button or a council's notice never
}

/** What went wrong with "Use my location", under the search box: the status line is a map's height away on a phone. */
function sayLocate(text) {
  $("#locate-status").textContent = text;
}

/** Move to a hash, adding a history entry so the browser Back button walks back through the site. */
function go(hash, push) {
  const url = hash ? `#${hash}` : location.pathname + location.search;
  if (push && (location.hash.slice(1) || "") !== hash) history.pushState(null, "", url);
  else history.replaceState(null, "", url);
}

function linkedView() {
  const [view] = location.hash.slice(1).split(/[?&]/, 1);
  return ["plan", "league", "area", "shortlist"].includes(view) ? view : null;
}

function showView(view, { push = true } = {}) {
  activeView = view;
  $$(".view").forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  $$(".tabs [data-view]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === view)));
  if (view === "league") renderLeague(selectSchool);
  if (view === "area") renderArea();
  if (view === "shortlist") renderShortlist(selectSchool);
  if (view === "plan") planner?.render();
  if (view !== "school") {
    setCatchmentsVisible(true);
    go(view === "schools" ? "" : view, push);
    // Coming back from a school, put people where they were in the list.
    if (view === "schools" && listScroll) requestAnimationFrame(() => { window.scrollTo({ top: listScroll, behavior: "instant" }); listScroll = 0; });
    else if (view !== "schools") scrollPanelIntoView();
  }
  // After the address bar has moved off the school, so the list counts as on screen again.
  if (view === "schools") refreshReportOffer();
}

/** The big Primary / Secondary switch: it drives the list filter, which drives the map. */
function initPhaseSwitch() {
  const select = $("#filter-phase");
  const buttons = $$(".phase-switch [data-phase]");
  const sync = () => buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.phase === select.value)));
  buttons.forEach((b) => b.addEventListener("click", () => {
    // Families look for one phase at a time, so one of the two is always chosen here.
    // (The filter list below still offers all phases, nurseries and sixth forms.)
    select.value = b.dataset.phase;
    store.set("phase", select.value);
    select.dispatchEvent(new Event("input", { bubbles: true }));
    sync();
  }));
  select.addEventListener("input", sync);
  const start = store.get("phase", "") || "secondary";
  if (select.value !== start) {
    select.value = start;
    select.dispatchEvent(new Event("input", { bubbles: true }));
  }
  sync();
}

/**
 * Phones only: filters start collapsed behind a button (they cost 150px of a 844px screen),
 * and the map can be swapped between a strip and most of the screen.
 */
function initMobileChrome() {
  const filters = $("#filters");
  const toggle = $("#filters-toggle");
  const phone = () => window.matchMedia("(max-width: 860px)").matches;
  const countActive = () => {
    const ids = ["#filter-text", "#filter-phase", "#filter-sector", "#filter-gender", "#filter-faith", "#filter-reach"];
    return ids.filter((id) => ($(id)?.value || "").trim() !== "").length;
  };
  const refreshCount = () => { $("#filters-count").textContent = countActive() || ""; };
  const applyLayout = () => { filters.hidden = phone() && toggle.getAttribute("aria-expanded") !== "true"; };
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!open));
    applyLayout();
  });
  filters.addEventListener("input", refreshCount);
  window.addEventListener("resize", applyLayout);
  refreshCount();
  applyLayout();

  // Leaflet sizes itself once; phone chrome (address bar, rotation) keeps changing the box.
  window.addEventListener("resize", () => mapApi.invalidateSize?.());
  window.addEventListener("orientationchange", () => setTimeout(() => mapApi.invalidateSize?.(), 200));
  setTimeout(() => mapApi.invalidateSize?.(), 300);

  const mapToggle = $("#map-toggle");
  mapToggle.addEventListener("click", () => {
    const big = document.body.classList.toggle("map-full");
    mapToggle.setAttribute("aria-pressed", String(big));
    mapToggle.textContent = big ? "Smaller map" : "Bigger map";
    if (big) window.scrollTo({ top: 0, behavior: "instant" });
    setTimeout(() => mapApi.invalidateSize?.(), 60);
  });
}

/** On phones the window scrolls, not the panel, so a new page has to be brought into view itself. */
function scrollPanelIntoView() {
  const panel = $("#panel");
  panel.scrollTop = 0;
  if (panel.scrollHeight > panel.clientHeight + 4) return; // desktop: the panel is its own scroller
  const top = panel.getBoundingClientRect().top + window.scrollY;
  if (window.scrollY > top) window.scrollTo({ top, behavior: "instant" });
}

function selectSchool(urn, tab, { push = true } = {}) {
  const s = state.byUrn.get(Number(urn));
  // A link names its council: keep that when the school hasn't loaded, so that another try asks for the right one.
  const linked = new URLSearchParams(location.hash.slice(1));
  const la = s?._la || (Number(linked.get("school")) === Number(urn) && linked.get("la"));
  listScroll = window.scrollY;
  showView("school", { push: false });
  scrollPanelIntoView();
  const initialTab = tab || preferredTab() || (admissionsFor(urn) ? "admissions" : "overview");
  setCatchmentsVisible(false);
  go(`school=${urn}${la ? `&la=${la}` : ""}&tab=${initialTab}`, push);
  renderSchool(urn, { tab: initialTab, onBack: () => history.back() });
  try { track("school_opened", { council_code: s?._la ?? null, phase: s?._class?.group ?? null, type_group: s?.type_group ?? null }); } catch { /* analytics must never break the site */ }
  try { track("tab_viewed", { tab: initialTab }); } catch { /* analytics must never break the site */ }
}

/** The council the home sits in (from its postcode), else the council of the nearest loaded school. */
function homeCouncilCode() {
  if (!state.home) return null;
  const la = state.home.districtCode ? laForDistrict(state.home.districtCode) : null;
  return la ? String(la.la_code) : nearestLoadedLa(state.home);
}

/** The "Your chances" report offer under the results summary (see report-offer.js). */
let reportOffer = null;
let lastResults = { awayFromHome: false, phase: "" };

function refreshReportOffer() {
  if (!reportOffer) return;
  try {
    const councilCode = homeCouncilCode();
    reportOffer.update({
      ...lastResults,
      hasHome: Boolean(state.home),
      councilCode,
      admissions: councilCode ? state.laData.get(councilCode)?.admissions : null,
      // A link straight to a school opens it over the list once the data is in; not a view of the list.
      inView: activeView === "schools" && !/(^|[#&])school=/.test(location.hash),
    });
  } catch { /* the offer must never break the results list */ }
}

function initReportOffer() {
  const root = $("#report-offer");
  if (!root || !CONFIG.parentsReport) return;
  reportOffer = createReportOffer({ root, config: CONFIG.parentsReport, track, fetchImpl: (...args) => fetch(...args) });
  on("results", ({ awayFromHome, phase }) => {
    lastResults = { awayFromHome, phase };
    refreshReportOffer();
  });
}

/** The newest search, pin move or location is the home: an older answer that arrives after it is dropped. */
let homeTurn = 0;

/** A postcode district can lie in several councils or nations: then we don't know which is the family's. */
const only = (names) => ([].concat(names).length === 1 ? [].concat(names)[0] : undefined);

async function lookupPostcode(raw) {
  const pc = raw.replace(/\s+/g, "").toUpperCase();
  if (!pc) return null;
  const full = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`, { signal: timeLimit(10000) });
  if (full.ok) {
    const { result } = await full.json();
    if (result.latitude == null || result.longitude == null) return null; // a few postcodes have no place on the map
    return { lat: result.latitude, lon: result.longitude, postcode: result.postcode, label: result.postcode, district: result.admin_district, districtCode: result.codes?.admin_district, country: result.country, precision: "postcode" };
  }
  const outcode = await fetch(`https://api.postcodes.io/outcodes/${encodeURIComponent(pc)}`, { signal: timeLimit(10000) });
  if (outcode.ok) {
    const { result } = await outcode.json();
    return { lat: result.latitude, lon: result.longitude, postcode: result.outcode, label: `${result.outcode} (district centre)`, district: only(result.admin_district), country: only(result.country), precision: "outcode" };
  }
  // A postcode that doesn't exist is a 404. A fault of the service says nothing about the postcode.
  if (Math.max(full.status, outcode.status) >= 500) throw new Error("The postcode service failed");
  return null;
}

/** `newest` is false for a moved pin whose family has begun another search since: that search stays the newest. */
async function applyHome(home, { pan = true, newest = true } = {}) {
  if (newest) homeTurn += 1;
  if (home.country && !UK_NATIONS.includes(home.country)) {
    if (pan) mapApi.panTo(home.lat, home.lon, 12);
    setHome(null);
    mapApi.setHome(null);
    rememberHome(null);
    status(`<strong>${esc(home.label)}</strong> is in ${esc(home.country)}. Schools in Reach covers England, Wales, Scotland and Northern Ireland.`);
    return;
  }
  setHome(home);
  rememberHome(home);
  let last = null;
  mapApi.setHome(home, async (pos) => {
    dropLocation(); // a position still being looked up is older than this
    last = pos;
    const turn = ++homeTurn;
    const hit = await nearestPostcode(pos);
    if (last !== pos || state.home !== home) return; // moved again, or a newer search has found its place
    const extra = hit
      ? { label: `pin near ${hit.postcode}`, district: hit.admin_district, districtCode: hit.codes?.admin_district, country: hit.country }
      : { label: "your pin" };
    applyHome({ ...pos, ...extra, precision: "pin" }, { pan: false, newest: turn === homeTurn });
  });
  if (pan) mapApi.panTo(home.lat, home.lon, 14);

  const la = (home.districtCode && laForDistrict(home.districtCode)) || null;
  // Your own council first, then any council within about three miles (people often apply across borders).
  const nearby = await lasAtPoints([...ringPoints(home, 1.5), ...ringPoints(home, 3)]);
  await ensureLas([...(la ? [String(la.la_code)] : []), ...nearby].slice(0, 6));
  // An older search leaves the newest one's words alone, but never a line that names another home.
  if (state.home === home && (newest || namesHome)) showHomeStatus(home, la);
}

function showHomeStatus(home, la) {
  const council = la ? la.name : home.district;
  const notice = la && councilNotice(String(la.la_code));
  status(
    `Showing distances from <strong>${esc(home.label)}</strong>${council ? ` in ${esc(council)}` : ""}. ${home.precision === "pin" ? "" : "Drag the pin to your exact front door for a more precise distance."}` +
      (notice ? ` <span class="muted">${notice}</span>` : ""),
    { home: true, wrap: Boolean(notice) },
  );
}

/**
 * Look up a postcode and set it as home (shared by the search box and the welcome screen). Null: something newer came first.
 * `explain` gets the reason when it failed for another reason than a wrong postcode.
 */
async function applyPostcode(value, explain) {
  const raw = String(value ?? "").trim();
  if (!raw) return false;
  dropLocation();
  sayLocate("");
  status("Looking up postcode…");
  const from = activeView;
  let turn = ++homeTurn;
  try {
    const home = await lookupPostcode(raw);
    if (turn !== homeTurn) return null;
    if (!home) {
      status(`Couldn't find “${esc(raw)}”. Check the postcode and try again.`);
      return false;
    }
    const applying = applyHome(home);
    turn = homeTurn;
    await applying;
    if (turn !== homeTurn) return null;
    try { track("postcode_searched", { council_code: home.districtCode ?? null, in_england: home.country === "England" }); } catch { /* analytics must never break the site */ }
    if (activeView === from && from !== "school") showView("schools"); // unless they have opened something else meanwhile
    return true;
  } catch {
    if (turn !== homeTurn) return null;
    const why = "The postcode service didn't respond. Please try again.";
    status(why);
    explain?.(why);
    return false;
  }
}

let loadTimer = 0;
function loadForView() {
  clearTimeout(loadTimer);
  loadTimer = setTimeout(async () => {
    const map = mapApi.getMap();
    if (map.getZoom() < SITE.loadZoom) {
      if (!state.schools.length) status("Zoom in or search a postcode to see schools.");
      return;
    }
    const b = map.getBounds();
    const c = map.getCenter();
    // Sample the view on a grid, centre first, so a council shows up once it covers a real part of the map.
    const points = [{ lat: c.lat, lon: c.lng }];
    for (let i = 0; i <= 3; i++) {
      for (let j = 0; j <= 3; j++) points.push({ lat: b.getSouth() + ((b.getNorth() - b.getSouth()) * (i + 0.5)) / 4, lon: b.getWest() + ((b.getEast() - b.getWest()) * (j + 0.5)) / 4 });
    }
    const codes = (await lasAtPoints(points)).slice(0, 8);
    if (!codes.length) return;
    await ensureLas(codes);
  }, 250);
}

function onSchoolsLoaded(codes) {
  codes.forEach((code) => {
    const ofsted = state.laData.get(code)?.ofsted;
    state.schools.filter((s) => s._la === code).forEach((s) => { s._ofsted = ofstedHeadline(ofsted?.schools?.[String(s.urn)]); });
  });
  mapApi.renderSchools(state.schools, (urn) => selectSchool(urn), highlightCatchment);
  renderList(selectSchool);
  renderCatchments();
  if (activeView === "league") renderLeague(selectSchool);
  if (activeView === "shortlist") renderShortlist(selectSchool);
  const retry = $("#search-status [data-retry-la]");
  if (retry && state.home && codes.includes(retry.dataset.retryLa)) showHomeStatus(state.home, laForDistrict(state.home.districtCode));
  if (/Zoom in or search/.test($("#search-status").textContent)) status("");
}

/**
 * The search form still works before this script is ready: the browser submits it itself and
 * loads /?postcode=…. Take the postcode out of the address bar, so it is never part of a
 * recorded page address or a history entry, and hand it back to be searched once data loads.
 */
function takePostcodeFromAddress() {
  try {
    const url = new URL(location.href);
    if (!url.searchParams.has("postcode")) return "";
    const postcode = url.searchParams.get("postcode").trim();
    // A school page's form also says which list to open (primary or secondary), so a family coming
    // from a primary school sees primary results. It becomes the remembered choice, as a click would.
    const phase = url.searchParams.get("phase");
    if (phase === "primary" || phase === "secondary") store.set("phase", phase);
    url.searchParams.delete("postcode");
    url.searchParams.delete("phase");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    return postcode;
  } catch {
    return "";
  }
}

async function main() {
  const typedEarly = takePostcodeFromAddress(); // before analytics starts
  $$("[data-site-name]").forEach((el) => { el.textContent = SITE.name; });
  $$("[data-site-area]").forEach((el) => { el.textContent = `${SITE.area} beta`; });

  const map = mapApi.initMap();
  initCatchments(selectSchool);
  initAds();
  initAnalytics();

  // Analytics for interactions that live in other modules (school tabs, catchment controls).
  document.addEventListener("click", (e) => {
    const tabBtn = e.target?.closest?.("[data-tab]");
    if (tabBtn) { try { track("tab_viewed", { tab: tabBtn.dataset.tab }); } catch { /* analytics must never break the site */ } }
  });
  let heatView = "heat";
  const catchCtrl = document.querySelector(".catch-control");
  catchCtrl?.addEventListener("click", () => {
    const pressedView = catchCtrl.querySelector('[data-view-mode][aria-pressed="true"]');
    if (pressedView) heatView = pressedView.dataset.viewMode;
    const phase = catchCtrl.querySelector('[data-catch][aria-pressed="true"]')?.dataset.catch || "off";
    try { track("heatmap_mode_changed", { phase, view: heatView }); } catch { /* analytics must never break the site */ }
  });
  initReportOffer();
  initList(selectSchool);
  on("schools", onSchoolsLoaded);
  planner = initPlanner({ selectSchool });
  $("#shortlist-count").textContent = state.shortlist.size || "";
  $$(".tabs [data-view]").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
  initMobileChrome();
  initPhaseSwitch();

  // Back and forward: rebuild the view the address bar now describes, without adding more history.
  window.addEventListener("popstate", async () => {
    const p = new URLSearchParams(location.hash.slice(1));
    const urn = p.get("school");
    if (urn) {
      if (!state.byUrn.has(Number(urn))) await ensureLas([p.get("la") || "204"]);
      selectSchool(Number(urn), p.get("tab"), { push: false });
      return;
    }
    showView(linkedView() || "schools", { push: false });
  });

  const las = await loadLaIndex();
  if (!las.length) {
    while (!state.las.length) {
      if (state.laIndexFailed) {
        status('We couldn\'t load the list of councils. Check your connection. <button class="chip">Try again</button>');
        $("#search-status button").addEventListener("click", () => { status("Loading…"); loadLaIndex({ retry: true }); });
      } else status("School data is still being prepared. Please check back shortly.");
      await new Promise((resolve) => on("laIndex", resolve)); // from this button, or from a saved plan's
    }
    status("");
  }

  on("home", () => {
    renderList(selectSchool);
    renderCatchments();
    if (activeView === "area") renderArea();
    if (activeView === "league") renderLeague(selectSchool);
    if (activeView === "shortlist") renderShortlist(selectSchool);
    if (activeView === "school") {
      const params = new URLSearchParams(location.hash.slice(1));
      if (params.get("school")) renderSchool(params.get("school"), { tab: params.get("tab") || "admissions", onBack: () => history.back() });
    }
  });
  on("shortlist", () => {
    $("#shortlist-count").textContent = state.shortlist.size || "";
    if (activeView === "shortlist") renderShortlist(selectSchool);
  });
  map.on("moveend", () => {
    loadForView();
    if (activeView === "schools") renderList(selectSchool);
  });

  document.addEventListener("click", (e) => {
    const retry = e.target.closest?.("button[data-retry-la]");
    if (retry) {
      retry.disabled = true;
      retry.textContent = "Loading…";
      ensureLas([retry.dataset.retryLa], { retry: true });
    }
    // "Back to <postcode>" in the list summary returns the map to the pin.
    if (!e.target?.closest?.('[data-action="home-view"]') || !state.home) return;
    mapApi.panTo(state.home.lat, state.home.lon, 14);
  });

  $("#search").addEventListener("submit", (e) => {
    e.preventDefault();
    applyPostcode($("#postcode").value);
  });

  /** No precise location: start near the visitor's IP if it's in England, else London. */
  async function startNearIp() {
    const before = state.home;
    try {
      const j = await (await fetch("https://ipwho.is/", { signal: timeLimit(5000) })).json();
      if (state.home !== before) return; // a postcode or location arrived first: don't move the map off it
      const lat = j.latitude, lon = j.longitude;
      if (j.success !== false && typeof lat === "number" && typeof lon === "number" && lat > 49.9 && lat < 55.9 && lon > -6 && lon < 2) {
        mapApi.panTo(lat, lon, 13);
        status(`We've started near ${esc(j.city || "you")}. Type your postcode for exact distances.`);
        return;
      }
    } catch { /* fall through to London */ }
    if (state.home !== before) return;
    mapApi.panTo(51.5074, -0.1278, 12);
    status("Type your postcode to see schools near you.");
  }

  wireLocate($("#locate"), { input: $("#postcode"), say: sayLocate, use: applyHome });

  // Callbacks for the welcome screen and the "Help me!" guide.
  initHelpMe({ selectSchool, applyPostcode, applyHome });
  const openWelcome = initWelcome({ applyPostcode, applyHome, explore: () => startNearIp() });

  const params = new URLSearchParams(location.hash.slice(1));
  const saved = savedHome();
  if (typedEarly) {
    // A search submitted before the page was ready (see takePostcodeFromAddress).
    $("#postcode").value = typedEarly;
    if (!(await applyPostcode(typedEarly))) loadForView();
  } else if (saved?.lat) {
    $("#postcode").value = saved.precision === "postcode" ? saved.postcode : "";
    await applyHome(saved, { pan: !params.get("school") });
  } else if (!params.get("school") && !store.get("welcomed")) {
    // First visit: show the welcome screen; the location prompt waits until they choose.
    openWelcome();
    loadForView();
  } else if (!params.get("school")) {
    await startNearIp();
    loadForView();
  } else {
    loadForView();
  }

  const view = linkedView();
  if (params.get("school")) {
    const urn = Number(params.get("school"));
    if (!state.byUrn.has(urn)) await ensureLas([params.get("la") || "204"]);
    const s = state.byUrn.get(urn);
    if (s?.lat != null) mapApi.panTo(s.lat, s.lon, 14);
    selectSchool(urn, params.get("tab"));
  } else if (view) {
    showView(view, { push: false });
  }
}

main();
