import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseDsl, KINDS, LIMITS } from "../js/graph-model.js";
import { readShareParams, SHARE_GRAPH_LIMIT } from "../js/share.js";
import { exampleUrl, hasExampleMarker, sameGraphText } from "../js/examples.js";
import { parseArxiv } from "../js/paper-link.js";

const DIR = new URL("../samples/examples/", import.meta.url);
const BASE = "https://bachnguyennn.github.io/Data_Flow/";
const index = JSON.parse(readFileSync(new URL("index.json", DIR), "utf8"));
const read = (file) => readFileSync(new URL(file, DIR), "utf8");

test("index.json lists at least two examples, each with an arXiv id, title, file and note", () => {
  assert.ok(Array.isArray(index) && index.length >= 2);
  for (const e of index) {
    assert.ok(parseArxiv(e.arxiv), `bad arXiv id ${e.arxiv}`);
    assert.ok(e.title && e.title.trim(), "title");
    assert.ok(e.note && /not drawn by the site's agents/.test(e.note), "note says how it was made");
    assert.match(e.file, /^[\w.-]+\.txt$/);
  }
});

test("index.json entries and the example files match one to one", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".txt")).sort();
  assert.deepEqual(index.map((e) => e.file).sort(), files);
  for (const e of index) assert.ok(e.file.startsWith(parseArxiv(e.arxiv).id), `${e.file} is named for its paper`);
});

for (const e of index) {
  test(`${e.file}: parses with no errors, every node has a kind and every leaf cites a passage`, () => {
    const parsed = parseDsl(read(e.file));
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.errors, []);
    const g = parsed.graph;
    assert.ok(g.title && g.title.length <= LIMITS.title, "title");
    assert.ok(g.nodes.length >= 20 && g.nodes.length <= 35, `${g.nodes.length} nodes`);
    assert.ok(g.edges.length > 0 && g.edges.length <= LIMITS.edges);
    const parents = new Set(g.nodes.map((n) => n.parent).filter(Boolean));
    for (const n of g.nodes) {
      assert.ok(Object.hasOwn(KINDS, n.kind), `${n.id} has kind ${n.kind}`);
      if (parents.has(n.id)) continue;
      assert.match(n.passage_id || "", /^p\d+$/, `${n.id} cites a passage`);
      const words = n.quote.split(/\s+/).filter(Boolean).length;
      assert.ok(words >= 5 && words <= 12, `${n.id} anchor has ${words} words`);
    }
    // Groups hold their parts: a group with no children would be a kind mistake.
    for (const n of g.nodes) if (n.kind === "group") assert.ok(parents.has(n.id), `${n.id} is a group with no parts`);
  });

  test(`${e.file}: fits in a share link and opens as an example`, () => {
    const text = read(e.file);
    const url = exampleUrl(BASE, e, text);
    assert.ok(url && url.includes("#g="), "the drawing is in the link, not dropped for length");
    const g = new URL(url).hash.slice(3);
    assert.ok(g.length <= SHARE_GRAPH_LIMIT, `${g.length} characters`);
    assert.equal(hasExampleMarker(url), true);
    const back = readShareParams(url);
    assert.equal(back.arxiv, e.arxiv);
    assert.equal(back.graphText, text);
    assert.ok(sameGraphText(back.graphText, text.replace(/\n/g, "\r\n")));
  });
}

test("a normal share link does not carry the example marker", () => {
  assert.equal(hasExampleMarker(`${BASE}?arxiv=1706.03762v7#g=abc`), false);
  assert.equal(hasExampleMarker("not a url"), false);
  assert.equal(sameGraphText("", ""), false);
});
