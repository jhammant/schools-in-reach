// Offline behaviour checks using the actual analytics and agents modules.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { CONFIG } from "./config.js";

const source = async (name) => (await readFile(new URL(name, import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const analytics = await source("analytics.js");
const page = await source("page-analytics.js");
const agents = await source("agents.js");
const widget = await readFile(new URL("../widget.js", import.meta.url), "utf8");
let count = 0;
async function test(name, run) { await run(); count++; console.log(`PASS ${name}`); }

function setup(key = CONFIG.posthog.key, checkoutUrl = CONFIG.agents.checkoutUrl, contactEmail = "") {
  const scripts = [];
  const element = () => ({
    textContent: "", hidden: true, events: {},
    addEventListener(name, fn) { this.events[name] = fn; },
    setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; },
    focus() { this.focused = true; },
  });
  const links = [element(), element()];
  const nodes = Object.fromEntries(["#copy-code", "#copy-status", "#checkout-status", "#embed-code",
    "#agents-contact", "#agents-contact-link", "#demo-postcode-form", "#demo-postcode-input",
    "#demo-postcode-error", "#demo-heading", "#demo-postcode"].map(id => [id, element()]));
  nodes[".demo[data-schools-in-reach]"] = { dataset: { postcode: "E8 1DY" }, querySelector: () => null };
  nodes["#embed-code"].textContent = '<div data-postcode="E8 1DY"></div>';
  const copied = [];
  const context = vm.createContext({
    CONFIG: { ...CONFIG, posthog: { ...CONFIG.posthog, key }, agents: { checkoutUrl, contactEmail } },
    URL, window: {},
    navigator: { clipboard: { async writeText(text) { copied.push(text); } } },
    document: {
      createElement: () => ({}),
      getElementsByTagName: () => [{ parentNode: { insertBefore(script) { scripts.push(script); } } }],
      querySelectorAll: () => links,
      querySelector: id => nodes[id],
    },
  });
  vm.runInContext(analytics, context);
  vm.runInContext(page, context);
  return { context, scripts, links, nodes, copied };
}

await test("static entry initialises cookieless pageviews once with site registration", () => {
  const { context, scripts } = setup();
  vm.runInContext(page, context);
  assert.equal(scripts.length, 1);
  const ph = context.window.posthog;
  assert.equal(ph._i.length, 1);
  const options = ph._i[0][1];
  assert.equal(options.capture_pageview, true);
  assert.equal(options.persistence, "memory");
  assert.equal(options.autocapture, false);
  assert.equal(options.disable_session_recording, true);
  assert.equal(options.ip, false);
  assert.equal(options.respect_dnt, true);
  assert.equal(ph.find(call => call[0] === "register")[1].site, "schoolsinreach");
});
await test("empty analytics key creates no scripts", () => {
  const { scripts, context } = setup("");
  assert.equal(scripts.length, 0);
  assert.equal(context.window.posthog, undefined);
});
await test("both trial CTAs capture clicks and preserve checkout navigation", () => {
  const { context, links } = setup();
  vm.runInContext(agents, context);
  for (const link of links) {
    assert.equal(link.href, CONFIG.agents.checkoutUrl);
    link.events.click();
  }
  const events = context.window.posthog.filter(call => call[0] === "capture");
  const legacy = events.filter(call => call[1] === "agents_cta_click");
  assert.equal(legacy.length, 2);
  assert.ok(legacy.every(call => Object.keys(call[2]).length === 0));
});
await test("each trial CTA click is also a shared-funnel checkout with fixed values only", () => {
  // Arrange
  const { context, links } = setup();
  vm.runInContext(agents, context);
  // Act
  for (const link of links) link.events.click();
  // Assert
  const checkouts = context.window.posthog.filter(call => call[0] === "capture" && call[1] === "checkout");
  assert.equal(checkouts.length, 2);
  for (const call of checkouts) {
    assert.deepEqual({ ...call[2] }, { product: "schoolsinreach-agents", page_type: "agents", plan: "branch-monthly" });
  }
  assert.equal(context.window.posthog.filter(call => call[0] === "capture").length, 4);
});
await test("the contact link, once a mailbox is configured, sends one cta_click without the address", () => {
  // Arrange
  const { context, nodes } = setup(CONFIG.posthog.key, CONFIG.agents.checkoutUrl, "agents@example.com");
  vm.runInContext(agents, context);
  // Act
  nodes["#agents-contact-link"].events.click();
  // Assert
  assert.equal(nodes["#agents-contact"].hidden, false);
  assert.equal(nodes["#agents-contact-link"].href, "mailto:agents@example.com");
  const clicks = context.window.posthog.filter(call => call[0] === "capture" && call[1] === "cta_click");
  assert.equal(clicks.length, 1);
  assert.deepEqual({ ...clicks[0][2] }, { product: "schoolsinreach-agents", page_type: "agents", offer: "agents-contact" });
  assert.ok(!JSON.stringify(context.window.posthog).includes("example.com"));
});
await test("with no mailbox configured the contact line stays hidden and nothing listens on it", () => {
  // Arrange / Act
  const { context, nodes } = setup();
  vm.runInContext(agents, context);
  // Assert
  assert.equal(nodes["#agents-contact"].hidden, true);
  assert.equal(nodes["#agents-contact-link"].events.click, undefined);
});
await test("copy button captures click without snippet data and copies the snippet", async () => {
  const { context, nodes, copied } = setup();
  vm.runInContext(agents, context);
  await nodes["#copy-code"].events.click();
  assert.equal(copied[0], nodes["#embed-code"].textContent);
  assert.equal(nodes["#copy-status"].textContent, "Code copied");
  const event = context.window.posthog.find(call => call[1] === "agents_copy_snippet");
  assert.ok(event);
  assert.equal(Object.keys(event[2]).length, 0);
});
await test("analytics failure leaves CTA and clipboard behaviour working", async () => {
  const { context, nodes, links } = setup();
  context.window.posthog.capture = () => { throw new Error("Analytics unavailable"); };
  vm.runInContext(agents, context);
  links[0].events.click();
  await nodes["#copy-code"].events.click();
  assert.equal(nodes["#copy-status"].textContent, "Code copied");
});
await test("page addresses reach PostHog without their query string or fragment", () => {
  // Arrange
  const { context } = setup();
  const beforeSend = context.window.posthog._i[0][1].before_send;
  const event = {
    event: "$pageview",
    properties: {
      $current_url: "https://www.schoolsinreach.com/?postcode=E8+1DY#school=100000&la=204",
      $session_entry_url: "https://www.schoolsinreach.com/?postcode=E8+1DY",
      $referrer: "https://money.schoolsinreach.com/money/compare/?q=E8%201DY",
      $pathname: "/",
      $referring_domain: "money.schoolsinreach.com",
      utm_source: "newsletter",
      council_code: "E09000012",
      title: "Schools in Reach",
    },
    $set_once: { $initial_person_info: { u: "https://www.schoolsinreach.com/?lat=51.5&lon=-0.05", r: "$direct" } },
  };
  // Act
  const sent = beforeSend(event);
  // Assert
  assert.equal(sent.properties.$current_url, "https://www.schoolsinreach.com/");
  assert.equal(sent.properties.$session_entry_url, "https://www.schoolsinreach.com/");
  assert.equal(sent.properties.$referrer, "https://money.schoolsinreach.com/money/compare/");
  assert.equal(sent.$set_once.$initial_person_info.u, "https://www.schoolsinreach.com/");
  assert.equal(sent.properties.$pathname, "/");
  assert.equal(sent.properties.utm_source, "newsletter");
  assert.equal(sent.properties.council_code, "E09000012");
  assert.equal(sent.$set_once.$initial_person_info.r, "$direct");
  assert.ok(!JSON.stringify(sent).includes("E8"));
});
await test("an event that cannot be scrubbed is dropped, not sent", () => {
  // Arrange
  const { context } = setup();
  const beforeSend = context.window.posthog._i[0][1].before_send;
  const properties = {};
  Object.defineProperty(properties, "$current_url", { enumerable: true, get() { throw new Error("unreadable"); } });
  // Act
  const sent = beforeSend({ event: "$pageview", properties });
  // Assert
  assert.equal(sent, null);
});
await test("the map takes a postcode out of the address bar before analytics starts", async () => {
  // Arrange: the function exactly as app.js defines it, with a stub browser.
  const app = await readFile(new URL("app.js", import.meta.url), "utf8");
  const fn = app.match(/function takePostcodeFromAddress\(\) \{[\s\S]*?\n\}\n/)[0];
  const replaced = [];
  const ctx = vm.createContext({
    URL,
    location: { href: "https://www.schoolsinreach.com/?postcode=+E8+1DY+&utm_source=x#school=1" },
    history: { state: null, replaceState: (_s, _t, url) => replaced.push(url) },
  });
  vm.runInContext(fn, ctx);
  // Act
  const postcode = vm.runInContext("takePostcodeFromAddress()", ctx);
  // Assert
  assert.equal(postcode, "E8 1DY");
  assert.deepEqual(replaced, ["/?utm_source=x#school=1"]);
  assert.ok(app.indexOf("const typedEarly = takePostcodeFromAddress()") < app.indexOf("  initAnalytics();"));
});
await test("the map leaves an address without a postcode alone", async () => {
  // Arrange
  const app = await readFile(new URL("app.js", import.meta.url), "utf8");
  const replaced = [];
  const ctx = vm.createContext({
    URL,
    location: { href: "https://www.schoolsinreach.com/#league" },
    history: { state: null, replaceState: (_s, _t, url) => replaced.push(url) },
  });
  vm.runInContext(app.match(/function takePostcodeFromAddress\(\) \{[\s\S]*?\n\}\n/)[0], ctx);
  // Act
  const postcode = vm.runInContext("takePostcodeFromAddress()", ctx);
  // Assert
  assert.equal(postcode, "");
  assert.equal(replaced.length, 0);
});
await test("postcode form updates the demo before its iframe mounts, without tracking the input", () => {
  const { context, nodes } = setup();
  vm.runInContext(agents, context);
  const form = nodes["#demo-postcode-form"];
  assert.equal(form.hidden, false);
  nodes["#demo-postcode-input"].value = " n16 8aa ";
  let prevented = false;
  form.events.submit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(nodes[".demo[data-schools-in-reach]"].dataset.postcode, "N16 8AA");
  assert.equal(nodes["#demo-heading"].textContent, "Here it is for N16 8AA");
  assert.equal(nodes["#demo-postcode-input"].value, "N16 8AA");
  const events = context.window.posthog.filter(call => call[0] === "capture");
  assert.equal(events.length, 1);
  assert.equal(events[0][1], "agents_demo_personalised");
  assert.equal(Object.keys(events[0][2]).length, 0);
  assert.ok(!JSON.stringify(context.window.posthog).includes("N16"));
});
await test("postcode form retargets an existing iframe and preserves its agent and phase", () => {
  const { context, nodes } = setup();
  const frame = { src: "https://www.schoolsinreach.com/embed/?postcode=E8+1DY&agent=demo&phase=primary" };
  nodes[".demo[data-schools-in-reach]"].querySelector = () => frame;
  vm.runInContext(agents, context);
  nodes["#demo-postcode-input"].value = "SE13 7JA";
  nodes["#demo-postcode-form"].events.submit({ preventDefault() {} });
  const url = new URL(frame.src);
  assert.equal(url.searchParams.get("postcode"), "SE13 7JA");
  assert.equal(url.searchParams.get("agent"), "demo");
  assert.equal(url.searchParams.get("phase"), "primary");
});
await test("invalid input keeps the last demo, reports an error and sends no event; correction clears it", () => {
  const { context, nodes } = setup();
  vm.runInContext(agents, context);
  const input = nodes["#demo-postcode-input"];
  const submit = () => nodes["#demo-postcode-form"].events.submit({ preventDefault() {} });
  for (const invalid of ["", "London", "N16", "<script>"]) {
    input.value = invalid;
    submit();
    assert.equal(nodes[".demo[data-schools-in-reach]"].dataset.postcode, "E8 1DY");
    assert.equal(input["aria-invalid"], "true");
    assert.equal(input.focused, true);
    assert.match(nodes["#demo-postcode-error"].textContent, /full UK postcode/);
  }
  assert.equal(context.window.posthog.filter(call => call[0] === "capture").length, 0);
  input.value = "E8 1DY";
  submit();
  assert.equal(input["aria-invalid"], undefined);
  assert.equal(nodes["#demo-postcode-error"].textContent, "");
});
await test("a personalised outbound link pre-fills the form after its postcode is removed from the page URL", () => {
  const { context, nodes } = setup("");
  const replaced = [];
  context.window.location = { href: "https://www.schoolsinreach.com/agents/?postcode=N16+8AA&utm_source=outbound" };
  context.window.history = { state: null, replaceState: (_s, _t, url) => replaced.push(url) };
  vm.runInContext(page, context);
  vm.runInContext(agents, context);
  assert.deepEqual(replaced, ["/agents/?utm_source=outbound"]);
  assert.equal(nodes["#demo-postcode-input"].value, "N16 8AA");
  assert.equal(nodes["#demo-postcode"].textContent, "N16 8AA");
  assert.equal(context.window.posthog, undefined);
});
await test("the real widget loader uses form postcodes before and after mounting", () => {
  for (const readyState of ["loading", "complete"]) {
    // Arrange: use the actual async loader with either DOM readiness order.
    const { context, nodes } = setup();
    const demo = nodes[".demo[data-schools-in-reach]"];
    const frames = [], listeners = {};
    demo.dataset.agent = "demo";
    demo.dataset.phase = "primary";
    demo.appendChild = frame => frames.push(frame);
    demo.querySelector = () => frames[0] || null;
    context.document.currentScript = { src: "https://www.schoolsinreach.com/widget.js" };
    context.document.readyState = readyState;
    context.document.addEventListener = (name, callback) => { listeners[name] = callback; };
    context.document.createElement = () => ({ style: {}, contentWindow: {} });
    const selectAll = context.document.querySelectorAll;
    context.document.querySelectorAll = selector => selector === "[data-schools-in-reach]" ? [demo] : selectAll(selector);
    context.window.addEventListener = (name, callback) => { listeners[name] = callback; };
    vm.runInContext(widget, context);
    vm.runInContext(agents, context);

    // Act: type a listing postcode, then finish any pending widget mount.
    nodes["#demo-postcode-input"].value = "n16 8aa";
    nodes["#demo-postcode-form"].events.submit({ preventDefault() {} });
    listeners.DOMContentLoaded?.();
    const firstFrame = frames[0];
    assert.equal(new URL(firstFrame.src).searchParams.get("postcode"), "N16 8AA");
    nodes["#demo-postcode-input"].value = "se13 7ja";
    nodes["#demo-postcode-form"].events.submit({ preventDefault() {} });
    listeners.message({ origin: "https://www.schoolsinreach.com", source: firstFrame.contentWindow,
      data: { type: "sir:height", height: 650 } });

    // Assert: retarget the mounted frame without losing its settings or sizing.
    assert.equal(frames.length, 1);
    const url = new URL(firstFrame.src);
    assert.equal(url.searchParams.get("postcode"), "SE13 7JA");
    assert.equal(url.searchParams.get("agent"), "demo");
    assert.equal(url.searchParams.get("phase"), "primary");
    assert.equal(firstFrame.style.height, "650px");
    const events = context.window.posthog.filter(call => call[0] === "capture");
    assert.equal(events.length, 2);
    assert.ok(events.every(call => call[1] === "agents_demo_personalised" && Object.keys(call[2]).length === 0));
  }
});
await test("the postcode form remains usable when analytics is disabled or fails", () => {
  for (const key of ["", CONFIG.posthog.key]) {
    // Arrange
    const { context, nodes } = setup(key);
    if (key) context.window.posthog.capture = () => { throw new Error("Analytics unavailable"); };
    vm.runInContext(agents, context);
    // Act
    nodes["#demo-postcode-input"].value = "N16 8AA";
    nodes["#demo-postcode-form"].events.submit({ preventDefault() {} });
    // Assert
    assert.equal(nodes[".demo[data-schools-in-reach]"].dataset.postcode, "N16 8AA");
    assert.equal(nodes["#demo-postcode-error"].textContent, "");
    assert.equal(nodes["#demo-postcode-form"].hidden, false);
  }
});
console.log(`${count} page analytics tests passed`);
