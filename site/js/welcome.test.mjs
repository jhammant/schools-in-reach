import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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
