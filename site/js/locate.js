import { store } from "./util.js";
import { state, load, lasAtPoints, ringPoints, loadLaIndex, laForDistrict, nationOf } from "./state.js";

/**
 * "Use my location": the one place that asks the browser where someone is. Only a press of the button asks,
 * and it asks once. The position goes to whoever wired the button and is never stored, logged, counted or put
 * in an address.
 *
 * What other modules need lives here too, not in util.js or state.js: for five minutes after a release a browser may
 * still hold the older copy of those, and a page that imports a name they lack doesn't start.
 */

export const UK_NATIONS = ["England", "Wales", "Scotland", "Northern Ireland"];

// Past this many metres the browser is guessing from the internet connection: no use for school distances.
const TOO_ROUGH = 1000;
// Past this many, the hundred nearest postcodes may not reach as far as the doubt does in a city.
const TOO_ROUGH_FOR_A_COUNCIL = 250;
// Miles. Our council boundaries are drawn with few points: nine in ten of the real ones lie within 210 metres of them.
const BOUNDARIES_ARE_OUT_BY = 0.15;

/** Keep the last search for the next visit. A home from the browser's location is only for this visit, so it never is. */
export function rememberHome(home) {
  store.set("home", home?.located ? null : home);
}

/** The last search. Earlier versions kept the browser's location between visits too: that one is forgotten. */
export function savedHome() {
  const home = store.get("home", null);
  if (home?.label !== "your location") return home;
  store.set("home", null);
  return null;
}

/** The postcodes within `radius` metres, nearest first, or undefined when the lookup failed. */
async function postcodesNear({ lat, lon }, radius, limit) {
  try {
    const res = await fetch("https://api.postcodes.io/postcodes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ geolocations: [{ latitude: lat, longitude: lon, radius, limit }] }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return undefined;
    return (await res.json()).result?.[0]?.result || [];
  } catch {
    return undefined;
  }
}

/** The nearest postcode's details within a hundred metres, if there is one. */
export const nearestPostcode = async (point) => (await postcodesNear(point, 100, 1))?.[0];

const askBrowser = () => new Promise((resolve, reject) => {
  navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
});

/**
 * The position as a home for the map, or the reason (a string) there isn't one. It names the nation and the council
 * only when they are beyond doubt: every postcode as near as the browser may be wrong lies there, and so does the
 * position by our own boundaries, with room for those being rough. The map works without either.
 */
async function homeAt({ latitude, longitude, accuracy }) {
  // Four decimals are about ten metres: enough for school distances, and more than that is nobody's business.
  const round = (degrees) => Math.round(degrees * 1e4) / 1e4;
  const at = { lat: round(latitude), lon: round(longitude) };
  const home = { ...at, label: "your location", precision: "pin", located: true };

  const near = await postcodesNear(at, Math.max(100, Math.ceil(accuracy) || 0), 100);
  // In the countryside the nearest postcode is good for one thing: that this is the UK. It may lie across a border.
  const nearest = near?.length === 0 ? await postcodesNear(at, 2000, 1) : near;
  if (nearest?.length && !UK_NATIONS.includes(nearest[0].country)) return "You seem to be outside the UK";
  if (!state.las.length) await loadLaIndex();
  const [here] = await lasAtPoints([at]);
  if (!nearest?.length && !here) return nearest ? "We found no postcode near you" : "We couldn't look up your location";

  // Without the map of the whole UK lasAtPoints goes by England's alone, or by where a council's schools are: no proof.
  const drawn = (await load("uk/la_boundaries_lite.geojson"))?.features?.length;
  if (!near?.length || !here || !drawn || !(accuracy <= TOO_ROUGH_FOR_A_COUNCIL)) return home;
  const country = nationOf(here);
  if (!near.every((postcode) => postcode.country === country)) return home;
  // Around England what belongs to no council is the sea. Elsewhere it may be Ireland.
  const around = await Promise.all(ringPoints(at, BOUNDARIES_ARE_OUT_BY).map((point) => lasAtPoints([point])));
  if (!around.every(([code]) => code === here || (!code && country === "England"))) return home;
  // In a county the county council runs admissions, not the district. Outside England the postcode names the council.
  const nameOf = ({ codes, admin_district }) => laForDistrict(codes?.admin_district)?.name ?? admin_district;
  const council = state.laByCode.get(here)?.name;
  if (!council || !near.every((postcode) => nameOf(postcode) === council)) return { ...home, country };
  return { ...home, country, district: near[0].admin_district, districtCode: near[0].codes?.admin_district };
}

let stopWaiting = null;

/** Something newer than the press has happened (a postcode searched, a dialog closed): a late position is dropped. */
export function dropLocation() {
  stopWaiting?.();
}

/**
 * Make `button` a "Use my location" button. It goes away where the browser can't share a location.
 *   input    the postcode field beside it, if there is one: typing there wins over a late position
 *   ready    optional; false means something else has to be answered first, so nothing is asked
 *   say      shows one sentence next to the field ("" clears it)
 *   use      gets the home once the position is known
 *   council  optional; true means that a home in England is no use unless its council is beyond doubt
 *   instead  what to do when it doesn't work
 */
export function wireLocate(button, { input, ready = () => true, say, use, council = false, instead = "type a postcode instead" }) {
  button.hidden = !(window.isSecureContext && navigator.geolocation);
  if (button.hidden) return;
  const words = button.textContent;
  let busy = false;

  button.addEventListener("click", async () => {
    if (busy || !ready()) return;
    dropLocation();
    let dropped = false;
    const rest = () => {
      busy = false;
      button.textContent = words;
      button.removeAttribute("aria-disabled");
    };
    const stop = () => {
      stopWaiting = null;
      input?.removeEventListener("input", drop);
    };
    const drop = () => { dropped = true; stop(); rest(); };

    busy = true;
    stopWaiting = drop;
    input?.addEventListener("input", drop);
    say("");
    button.textContent = "Finding your location…";
    button.setAttribute("aria-disabled", "true"); // not `disabled`, which would throw away the keyboard focus

    let home;
    try {
      const { coords } = await askBrowser();
      if (dropped) return;
      home = coords.accuracy > TOO_ROUGH ? "We can only tell roughly where you are" : await homeAt(coords);
      if (council && home.located && !home.districtCode && (home.country ?? "England") === "England") home = "We can't be sure which council you're in";
    } catch (err) {
      home = { 1: "Your browser isn't sharing your location", 3: "Finding your location took too long" }[err?.code] || "We couldn't find your location";
    }
    if (dropped) return;
    stop();
    try {
      if (typeof home === "string") say(`${home}, so please ${instead}.`);
      else await use(home);
    } catch {
      say(`We couldn't use your location, so please ${instead}.`);
    } finally {
      rest();
    }
  });
}
