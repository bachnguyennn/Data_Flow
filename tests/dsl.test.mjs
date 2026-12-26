// Node tests for the line DSL (parseDsl, toDsl) and short citation anchors.
// Run from the repository root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { Paper } from "../js/paper.js";
import { parseDsl, toDsl, dslInputSchema, DSL_GUIDE, normalizeGraph, KINDS } from "../js/graph-model.js";
import { SAMPLE, sampleGraph } from "./fixtures.mjs";

const paper = new Paper(SAMPLE, { source: "sample" });

test("sample graph round-trips: JSON -> DSL -> parseDsl -> normalizeGraph equals the JSON path", () => {
  const json = sampleGraph();
  const text = toDsl(json);
  const parsed = parseDsl(text);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.warnings, [], "the strict grammar needs no repairs");
  assert.equal(parsed.ok, true);
  assert.deepEqual(normalizeGraph(parsed.graph, paper), normalizeGraph(json, paper));
  // toDsl -> parseDsl gives back the input itself (edge kind made explicit).
  const withKinds = { ...json, edges: json.edges.map((e) => ({ ...e, kind: e.kind || "data" })) };
  assert.deepEqual(parsed.graph, withKinds);
  assert.ok(text.length < JSON.stringify(json).length * 0.75, "DSL is shorter than JSON");
});

test("nesting by indentation (spaces or tabs) and by ^parent", () => {
  const { graph, errors } = parseDsl([
    "title Nest",
    "a: A [group]",
    " b: B [group]",
    "  c: C [mlp]",
    " d: D [norm]",
    "\te: E [norm]",
    "f: F [linear] ^b",
    "  g: G [linear]",
    "h: H [output]",
  ].join("\n"));
  assert.deepEqual(errors, []);
  const parent = Object.fromEntries(graph.nodes.map((n) => [n.id, n.parent ?? null]));
  assert.deepEqual(parent, { a: null, b: "a", c: "b", d: "a", e: "a", f: "b", g: "f", h: null });
  assert.equal(graph.title, "Nest");
});

test("edges: all four kinds, chains with the shape on the last hop, forward references", () => {
  const { graph, errors } = parseDsl([
    "a -> b -> c : B x n x 512",
    "a ~> c",
    "c => a",
    "b ?> c : mask",
    "a: A [input]",
    "b: B [mlp]",
    "c: C [loss]",
  ].join("\n"));
  assert.deepEqual(errors, []);
  assert.deepEqual(graph.edges, [
    { from: "a", to: "b", kind: "data" },
    { from: "b", to: "c", kind: "data", shape: "B x n x 512" },
    { from: "a", to: "c", kind: "residual" },
    { from: "c", to: "a", kind: "gradient" },
    { from: "b", to: "c", kind: "condition", shape: "mask" },
  ]);
});

test("node line fields: repeat, params, detail, citation; label with brackets; unknown kind; code fence", () => {
  const { graph, errors } = parseDsl([
    "```dsl",
    "# a comment",
    "%% another",
    'enc: Encoder [N=6] block [group] x6 {d_model=512} | Six identical layers, see @authors. @p7 "The encoder is a stack of N = 6 identical layers"',
    "q: Q [i] projection [Linear]",
    "w: Weird [teleporter] | not a kind we know",
    "```",
  ].join("\n"));
  assert.deepEqual(errors, []);
  assert.deepEqual(graph.nodes[0], {
    id: "enc", label: "Encoder [N=6] block", kind: "group", repeat: 6, params: "d_model=512",
    detail: "Six identical layers, see @authors.", quote: "The encoder is a stack of N = 6 identical layers", passage_id: "p7",
  });
  assert.deepEqual(graph.nodes[1], { id: "q", label: "Q [i] projection", kind: "linear" });
  assert.equal(graph.nodes[2].kind, "teleporter");
  const r = normalizeGraph(graph, paper);
  assert.equal(r.graph.nodes.find((n) => n.id === "w").kind, "other");
});

test("errors carry line numbers and never stop the rest from drawing", () => {
  const { ok, graph, errors } = parseDsl([
    "title T",
    "a: A [input]",
    "this line is prose, not a node",
    "b: B",
    "a: Again [mlp]",
    "c: C [mlp] ^ghost",
    "a -> ghost",
    "a -> c : B x n",
    "d: D [mlp] trailing junk",
  ].join("\n"));
  assert.equal(ok, true);
  assert.deepEqual(graph.nodes.map((n) => n.id), ["a", "c", "d"]);
  assert.equal(graph.nodes[2].detail, "trailing junk");
  assert.deepEqual(graph.edges, [{ from: "a", to: "c", kind: "data", shape: "B x n" }]);
  assert.deepEqual(errors.map((e) => e.line), [3, 4, 5, 6, 7, 9]);
  assert.match(errors[0].message, /^line 3: expected "id: Label \[kind\] \.\.\." or "a -> b : shape"/);
  assert.match(errors[1].message, /line 4: node "b" has no \[kind\]/);
  assert.match(errors[2].message, /duplicate id "a" \(first on line 2\)/);
  assert.match(errors[3].message, /\^ghost is not a node id/);
  assert.match(errors[4].message, /names "ghost", which is not a node/);
  assert.match(errors[5].message, /line 9: could not read "trailing junk" after \[mlp\]/);
  assert.equal(errors[0].text, "this line is prose, not a node");
  assert.equal(normalizeGraph(graph, paper).ok, true);

  const empty = parseDsl("nothing here\n");
  assert.equal(empty.ok, false);
  assert.equal(empty.errors.length, 1);
});

test("normalizeGraph reads passage ids written as 9, P9 or @p9", () => {
  const g = { title: "T", nodes: [{ id: "a", label: "A", kind: "attention", quote: "We use h = 8 parallel attention heads", passage_id: "9" }, { id: "b", label: "B", kind: "mlp", passage_id: "@P10" }], edges: [] };
  const r = normalizeGraph(g, paper);
  assert.equal(r.graph.nodes[0].passageId, "p9");
  assert.deepEqual(r.report.citation_mismatch, []);
  assert.equal(r.graph.nodes[1].passageId, "p10");
});

test("a ^parent loop is broken and reported", () => {
  const { graph, errors } = parseDsl("a: A [group] ^b\nb: B [group] ^a\n");
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /form a loop/);
  assert.equal(normalizeGraph(graph, paper).ok, true);
});

test("short anchors: verified, expanded to the full sentence, mismatch and invented", () => {
  const six = paper.verifyQuote("parallel corpus of about 4.5 million", "p4");
  assert.equal(six.found, true);
  assert.equal(six.passageId, "p4");
  assert.equal(six.mismatch, false);
  assert.equal(six.sentence, "The training data is a parallel corpus of about 4.5 million English-German sentence pairs.");
  assert.ok(paper.passage("p4").text.includes(six.sentence));

  const wrong = paper.verifyQuote("parallel corpus of about 4.5 million", "p9");
  assert.equal(wrong.found, true);
  assert.equal(wrong.passageId, "p4");
  assert.equal(wrong.mismatch, true);

  assert.equal(paper.verifyQuote("learned embeddings").found, false, "under 5 words and 24 characters is too short");
  assert.equal(paper.verifyQuote("four words only here", "p4").found, false);

  // "N = 6 identical layers" is in both p7 and p8: the cited passage wins over the first match.
  assert.equal(paper.verifyQuote("a stack of N = 6 identical layers", "p8").passageId, "p8");
  assert.equal(paper.verifyQuote("a stack of N = 6 identical layers", "p7").passageId, "p7");

  // Long, lightly wrong quotes still pass the fuzzy path and get a sentence from the passage.
  const fuzzy = paper.verifyQuote("In addition to the two sub-layers in each encoder layer, the decoder inserts a third sub-layer, which performs multi-head attention over the output of the encoder stacks", "p8");
  assert.equal(fuzzy.found, true);
  assert.ok(paper.passage("p8").text.includes(fuzzy.sentence));
  assert.match(fuzzy.sentence, /^In addition to the two sub-layers/);

  const text = [
    "m: Model [group]",
    " heads: Multi-head attention [attention] @p9 We use h = 8 parallel attention heads",
    " corpus: Corpus [data] @p9 parallel corpus of about 4.5 million",
    " made: Made up [mlp] @p9 the model uses a quantum flux capacitor layer",
  ].join("\n");
  const r = normalizeGraph(parseDsl(text).graph, paper);
  const byId = new Map(r.graph.nodes.map((n) => [n.id, n]));
  const heads = byId.get("heads");
  assert.equal(heads.grounded, true);
  assert.equal(heads.anchor, "We use h = 8 parallel attention heads");
  assert.equal(heads.quote, "We use h = 8 parallel attention heads, with d_k = d_v = d_model / h = 64.");
  assert.ok(paper.passage(heads.passageId).text.includes(heads.quote));
  assert.equal(byId.get("corpus").grounded, true);
  assert.equal(byId.get("corpus").passageId, "p4");
  assert.deepEqual(r.report.citation_mismatch, ["corpus"]);
  assert.equal(byId.get("made").grounded, false);
  assert.deepEqual(r.report.quotes_not_found, ["made"]);
  assert.ok(r.report.inferred.includes("made"));
});

test("toDsl uses ^parent when nesting cannot follow node order, and @? for a quote without a passage", () => {
  const g = {
    title: "Order",
    nodes: [
      { id: "a", label: "A", kind: "group" },
      { id: "b", label: "B", kind: "group" },
      { id: "c", label: "C", kind: "mlp", parent: "a", quote: "We use h = 8 parallel attention heads" },
    ],
    edges: [{ from: "a", to: "b", kind: "residual" }, { from: "b", to: "c", kind: "gradient", shape: "g" }],
  };
  const text = toDsl(g);
  assert.match(text, /^c: C \[mlp\] \^a @\? We use h = 8 parallel attention heads$/m);
  assert.match(text, /^a ~> b => c : g$/m);
  const back = parseDsl(text);
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.graph, g);
});

test("dslInputSchema and DSL_GUIDE are compact and complete", () => {
  const s = dslInputSchema();
  assert.deepEqual(s.required, ["graph"]);
  assert.equal(s.additionalProperties, false);
  assert.equal(s.properties.graph.type, "string");
  assert.ok(s.properties.graph.maxLength >= 10000);
  const words = (t) => t.split(/\s+/).filter(Boolean).length;
  const kindWords = Object.keys(KINDS).length;
  assert.ok(words(s.properties.graph.description) - kindWords <= 90, "schema description is short");
  assert.ok(words(DSL_GUIDE) <= 160, "guide is short, kinds included");
  for (const k of Object.keys(KINDS)) assert.ok(DSL_GUIDE.includes(k));
  // The guide's example parses cleanly.
  const example = DSL_GUIDE.slice(DSL_GUIDE.indexOf("Example:") + 9);
  const r = parseDsl(example);
  assert.deepEqual(r.errors, []);
  assert.equal(r.graph.nodes.length, 4);
  assert.equal(normalizeGraph(r.graph, paper).report.grounded, 1);
});
