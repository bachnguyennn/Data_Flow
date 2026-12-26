// Static checks for the visitor's "Check against released weights" view (index.html,
// js/main.js, styles.css). main.js needs a DOM, so these read the source: the copy and
// accessibility contract, the hook App.page calls, and styles for every class used.
// The view itself is checked in headless Chrome. Run: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fmtParams as weightsFmtParams } from "../js/weights.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const HTML = read("index.html");
const MAIN = read("js/main.js");
const CSS = read("styles.css");

test("index.html: the Released weights section, button, subline and live status", () => {
  const section = /<section class="weights" id="weights" aria-labelledby="weights-heading" hidden>([\s\S]*?)<\/section>/.exec(HTML);
  assert.ok(section, "the section starts hidden and is named by its heading");
  const body = section[1];
  assert.match(body, /<h2 [^>]*id="weights-heading">Released weights<\/h2>/);
  assert.match(body, /<button type="button" [^>]*id="weights-btn" aria-describedby="weights-sub">[\s\S]*<span id="weights-label">Check against released weights<\/span><\/button>/);
  assert.match(body, /<p class="weights-sub" id="weights-sub">Reads about 25 KB of the model's headers from Hugging Face, not the weights\.<\/p>/);
  assert.match(body, /id="weights-status" role="status"/);
  // It follows the Level control in the paper rail.
  assert.ok(HTML.indexOf('id="levels"') < HTML.indexOf('id="weights"'));
  assert.ok(HTML.indexOf('id="weights"') < HTML.indexOf("</aside>"));
  for (const sym of ["i-layers", "i-external"]) assert.match(HTML, new RegExp(`<symbol id="${sym}"`));
});

test("main.js: connects App.page's weights hook and wraps the page operation", () => {
  assert.match(MAIN, /weights: \(result\) => Weights\.update\(result\)/);
  assert.match(MAIN, /const run = page\.checkWeights\.bind\(page\);\s*page\.checkWeights = async/);
  assert.match(MAIN, /Weights\.start\(\);/);
  assert.match(MAIN, /website_check_released_weights:/);
});

test("main.js: copy says the facts are the checkpoint's, and failures are plain", () => {
  assert.match(MAIN, /"No official checkpoint is tagged with this paper\."/);
  assert.match(MAIN, /not the paper/);
  for (const s of ["copies, as the graph does.", "the graph gives ×", "copies; the graph gives no count."]) assert.ok(MAIN.includes(s), s);
  // The repo link opens a new tab without handing over window.opener.
  assert.match(MAIN, /href: `https:\/\/huggingface\.co\/\$\{w\.repo\}`, target: "_blank", rel: "noopener noreferrer"/);
  assert.match(MAIN, /opens in a new tab/);
  // Show all / fewer toggles say what they control.
  assert.match(MAIN, /"aria-expanded": String\(Weights\.allLines\), "aria-controls": "wt-tree"/);
  assert.match(MAIN, /"aria-expanded": String\(Weights\.allMatches\), "aria-controls": "wt-matches"/);
});

test("main.js: its parameter formatter matches js/weights.js", () => {
  const src = /function fmtParams\(n\) \{[\s\S]*?\n\}/.exec(MAIN);
  assert.ok(src, "fmtParams is defined in main.js");
  const local = new Function(`${src[0]}; return fmtParams;`)();
  for (const n of [0, 999, 1000, 5900, 590_000, 1_200_000, 86_567_656, 340_000_000, 1_234_567_890, 70_000_000_000]) {
    assert.equal(local(n), weightsFmtParams(n), String(n));
  }
});

test("styles.css: every weights class used in the markup or main.js has a rule", () => {
  const used = new Set();
  for (const src of [HTML, MAIN]) {
    for (const m of src.matchAll(/class(?:Name)?(?:: |=)"([^"]+)"/g)) {
      for (const c of m[1].split(/\s+/)) if (/^(wt-|weights-)/.test(c)) used.add(c);
    }
  }
  assert.ok(used.size >= 10, `found ${used.size} classes`);
  for (const c of used) assert.ok(new RegExp(`\\.${c}\\b`).test(CSS), `styles.css has no rule for .${c}`);
  // The busy pulse already stops under reduced motion with every other animation.
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-iteration-count: 1 !important/);
});
