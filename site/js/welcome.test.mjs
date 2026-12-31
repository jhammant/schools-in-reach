import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import "./fixed-clock.mjs";
import { initWelcome } from "./welcome.js";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("dialog styles load with the page, before either dialog is built", async () => {
  // Arrange
  const [index, welcome, helpme] = await Promise.all([
    read("../index.html"), read("welcome.js"), read("helpme.js"),
  ]);

  // Act
  const stylesheet = index.indexOf('<link rel="stylesheet" href="css/welcome.css">');
  const app = index.indexOf('<script type="module" src="js/app.js"></script>');

  // Assert
  assert.ok(stylesheet >= 0, "index.html loads welcome.css");
  assert.ok(stylesheet < app, "the stylesheet is linked before the application");
  assert.doesNotMatch(welcome, /injectCss|createElement\("link"\)/);
  assert.doesNotMatch(helpme, /injectCss|createElement\("link"\)/);
});

test("mobile filters start closed before the application runs", async () => {
  // Arrange
  const styles = await read("../css/welcome.css");

  // Act
  const closedFilters = /@media \(max-width: 860px\)\s*\{\s*\.filters-toggle\[aria-expanded="false"\] \+ \.filters\s*\{\s*display: none;\s*\}\s*\}/;

  // Assert
  assert.match(styles, closedFilters);
});

test("opening and closing the welcome screen never scrolls for focus", async () => {
  // Arrange
  const welcome = await read("welcome.js");

  // Act
  const firstFocus = welcome.match(/requestAnimationFrame\(\(\) => postcode\.focus\(([^)]*)\)\)/);
  const restoredFocus = welcome.match(/lastFocus\.focus\(([^)]*)\)/);

  // Assert
  assert.equal(firstFocus?.[1], "{ preventScroll: true }");
  assert.equal(restoredFocus?.[1], "{ preventScroll: true }");
});

test("opening and closing the Help me guide never scrolls for focus", async () => {
  // Arrange
  const helpme = await read("helpme.js");

  // Act
  const firstFocus = helpme.match(/requestAnimationFrame\(\(\) => nextBtn\.focus\(([^)]*)\)\)/);
  const restoredFocus = helpme.match(/btn\.focus\(([^)]*)\)/);

  // Assert
  assert.equal(firstFocus?.[1], "{ preventScroll: true }");
  assert.equal(restoredFocus?.[1], "{ preventScroll: true }");
});

/** The welcome screen with Primary chosen, on a page that has nothing else. */
function screen(applyPostcode) {
  class Control extends EventTarget {
    dataset = {}; style = {}; value = ""; textContent = ""; innerHTML = "";
    classList = { add() {}, remove() {} };
    setAttribute() {}
    focus() {}
  }
  const parts = new Map();
  const part = (selector) => parts.get(selector) ?? parts.set(selector, new Control()).get(selector);
  const primary = Object.assign(new Control(), { value: "primary", checked: true });
  const wrap = Object.assign(new Control(), { querySelector: part, querySelectorAll: (selector) => (selector.includes("welcome-phase") ? [primary] : []) });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  globalThis.window = new EventTarget();
  globalThis.document = { createElement: () => wrap, body: { appendChild() {}, classList: wrap.classList }, querySelector: () => null };
  initWelcome({ applyPostcode });
  part("#welcome-postcode").value = "EX1 1AA";
  return { html: wrap.innerHTML, submit: () => part(".welcome-search").dispatchEvent(new Event("submit")), said: () => part('[data-role="error"]').textContent };
}

test("the closing date on the welcome screen says that it is England's, and which school it is for", () => {
  assert.match(screen().html, /Applying in England for September 2027\? Reception deadline: Friday,? 15 January 2027/);
});

test("the welcome screen blames the postcode only when that is what's wrong", async () => {
  for (const [applyPostcode, words] of [
    [async (_, explain) => { explain("The postcode service didn't respond. Please try again."); return false; }, "The postcode service didn't respond. Please try again."],
    [async () => false, "We couldn't find that postcode. Check it and try again."],
    [async () => null, ""],
  ]) {
    // Arrange
    const page = screen(applyPostcode);
    // Act
    page.submit();
    await new Promise(setImmediate);
    // Assert
    assert.equal(page.said(), words);
  }
});
