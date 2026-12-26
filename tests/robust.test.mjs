// Node tests: the sloppy graph text a small model really sends, and forgiving but strict
// citation checks. Run from the repository root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { Paper } from "../js/paper.js";
import { parseDsl, coerceGraphText, resolveKind, normalizeGraph, toDsl } from "../js/graph-model.js";
import { SAMPLE, sampleGraph } from "./fixtures.mjs";

const paper = new Paper(SAMPLE, { source: "sample" });

const ids = (g) => g.nodes.map((n) => n.id);
const edgeList = (g) => g.edges.map((e) => `${e.from}${{ data: "->", residual: "~>", gradient: "=>", condition: "?>" }[e.kind]}${e.to}${e.shape ? `:${e.shape}` : ""}`);
const kindOf = (g, id) => g.nodes.find((n) => n.id === id).kind;

/** Parse, expect no errors, and check the whole graph also normalizes. */
function clean(text) {
  const r = parseDsl(text);
  assert.deepEqual(r.errors, [], JSON.stringify(r.errors));
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.warnings));
  assert.equal(normalizeGraph(r.graph, paper).ok, true);
  return r;
}

// --- Whole-text shapes ------------------------------------------------------------------

test("01 JSON graph inside the string: nodes/edges objects with other field names", () => {
  const json = JSON.stringify({
    title: "Transformer",
    nodes: [
      { id: "src", label: "Source tokens", type: "dataset" },
      { id: "enc", name: "Encoder", kind: "group", repeat: "x6" },
      { id: "attn", label: "Self attention", kind: "self-attention", parent: "enc", params: { h: 8, d_k: 64 }, quote: "We use h = 8 parallel attention heads", passage_id: 9 },
      { id: "ffn", label: "Feed forward", type: "MLP", parent: "enc", description: "Two linear maps." },
    ],
    edges: [{ source: "src", target: "attn", label: "B x n" }, { from: "attn", to: "Feed forward" }, ["ffn", "attn", "residual"]],
  }, null, 2);
  const { graph, warnings } = clean(json);
  assert.equal(graph.title, "Transformer");
  assert.deepEqual(ids(graph), ["src", "enc", "attn", "ffn"]);
  assert.deepEqual(graph.nodes.find((n) => n.id === "attn"), {
    id: "attn", label: "Self attention", kind: "attention", parent: "enc", params: "h=8, d_k=64", quote: "We use h = 8 parallel attention heads", passage_id: "p9",
  });
  assert.equal(graph.nodes.find((n) => n.id === "enc").repeat, 6);
  assert.equal(kindOf(graph, "src"), "data");
  assert.equal(kindOf(graph, "ffn"), "mlp");
  assert.deepEqual(edgeList(graph), ["src->attn:B x n", "attn->ffn", "ffn~>attn"]);
  assert.match(warnings[0].message, /was JSON/);
  assert.equal(normalizeGraph(graph, paper).graph.nodes.find((n) => n.id === "attn").grounded, true);
});

test("02 JSON in a ```json fence, with prose and a trailing comma", () => {
  const { graph, warnings } = clean('Here is the graph:\n```json\n{"title": "T", "nodes": [{"id": "a", "label": "A", "kind": "input"}, {"id": "b", "label": "B", "kind": "mlp"},], "edges": [{"from": "a", "to": "b"}]}\n```\nDone.');
  assert.deepEqual(ids(graph), ["a", "b"]);
  assert.deepEqual(edgeList(graph), ["a->b"]);
  assert.ok(warnings.some((w) => /outside the code fence/.test(w.message)));
});

test("03 JSON with nested children and a {graph: ...} wrapper", () => {
  const { graph } = clean(JSON.stringify({ graph: { title: "Nest", nodes: [{ id: "enc", label: "Encoder", children: [{ id: "attn", label: "Attention", kind: "attention" }] }], edges: [] } }));
  assert.deepEqual(graph.nodes, [{ id: "enc", label: "Encoder", kind: "group" }, { id: "attn", label: "Attention", kind: "attention", parent: "enc" }]);
  assert.equal(graph.title, "Nest");
});

test("04 broken JSON is one precise error, nothing drawn", () => {
  const r = parseDsl('{"nodes": [ {"id": "a", ');
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /looks like JSON but is not valid JSON/);
  const noNodes = parseDsl('{"title": "x", "items": []}');
  assert.equal(noNodes.ok, false);
  assert.match(noNodes.errors[0].message, /no "nodes" list/);
});

test("05 a JSON string holding graph text is unwrapped", () => {
  const { graph } = clean(JSON.stringify({ graph: "title T\na: A [input]\nb: B [mlp]\na -> b" }));
  assert.deepEqual(edgeList(graph), ["a->b"]);
});

test("06 Mermaid on one line: graph LR; A[Label] --> B(...); |shape| labels", () => {
  const { graph, warnings } = clean("graph LR; A[Token embedding] --> B(Multi-head attention); B -->|B x n x 512| C{{Feed-forward}}");
  assert.deepEqual(graph.nodes.map((n) => [n.id, n.label, n.kind]), [["A", "Token embedding", "embedding"], ["B", "Multi-head attention", "attention"], ["C", "Feed-forward", "mlp"]]);
  assert.deepEqual(edgeList(graph), ["A->B", "B->C:B x n x 512"]);
  assert.match(warnings[0].message, /Mermaid/);
});

test("07 Mermaid in a fence with subgraphs, chains, dotted and text-labelled links, & fan-out", () => {
  const { graph } = clean([
    "```mermaid",
    "flowchart TD",
    "  %% a comment",
    "  subgraph enc [Encoder x6]",
    "    attn[\"Self-attention\"]",
    "    ffn[MLP]",
    "  end",
    "  x[(Input tokens)] --> attn --> ffn",
    "  attn -.-> ffn",
    "  ffn -- memory --> out[Linear] & loss([Cross-entropy loss])",
    "  classDef big fill:#f9f",
    "```",
  ].join("\n"));
  assert.deepEqual(graph.nodes.find((n) => n.id === "enc"), { id: "enc", label: "Encoder", kind: "group", repeat: 6 });
  assert.equal(graph.nodes.find((n) => n.id === "attn").parent, "enc");
  assert.equal(kindOf(graph, "x"), "input");
  assert.equal(kindOf(graph, "loss"), "loss");
  assert.deepEqual(edgeList(graph), ["x->attn", "attn->ffn", "attn~>ffn", "ffn->out:memory", "ffn->loss:memory"]);
});

test("08 prose before and after the graph is ignored with warnings", () => {
  const { graph, warnings } = clean("Here is the graph:\n\ntitle T\na: A [input]\nb: B [mlp]\na -> b\n\nLet me know if you want changes.\nNote: the decoder is omitted.");
  assert.deepEqual(ids(graph), ["a", "b"]);
  assert.equal(warnings.filter((w) => /before or after the graph/.test(w.message)).length, 3);
});

test("09 code fences (```text, ```dsl, bare) with prose outside", () => {
  for (const lang of ["text", "dsl", ""]) {
    const { graph, warnings } = clean(`Sure! Here it is.\n\`\`\`${lang}\ntitle T\na: A [input]\nb: B [mlp]\na -> b\n\`\`\`\nHope this helps.`);
    assert.deepEqual(edgeList(graph), ["a->b"]);
    assert.match(warnings[0].message, /ignored 2 line\(s\) of text outside the code fence/);
  }
});

test("10 Windows newlines, a BOM and trailing // and # comments", () => {
  const { graph } = clean("\uFEFFtitle T\r\na: A [input] // the input\r\nb: B [mlp]\r\na -> b // main path\r\nb -> a # back\r\n");
  assert.equal(graph.nodes[0].detail, undefined);
  assert.deepEqual(edgeList(graph), ["a->b", "b->a"]);
});

test("11 the whole graph on one line with literal \\n escapes", () => {
  const { graph, warnings } = clean("title T\\na: A [input]\\nb: B [mlp] @p9 \\\"We use h = 8 parallel attention heads\\\"\\na -> b");
  assert.equal(graph.nodes[1].quote, "We use h = 8 parallel attention heads");
  assert.match(warnings[0].message, /\\n escapes/);
});

test("12 statements joined by semicolons on one line", () => {
  const { graph } = clean("title T; a: A [input]; b: B [mlp] {h=8; d=64}; a -> b");
  assert.equal(graph.title, "T");
  assert.equal(graph.nodes[1].params, "h=8; d=64");
  assert.deepEqual(edgeList(graph), ["a->b"]);
});

// --- Line shapes ------------------------------------------------------------------------

test("13 markdown bullets nest by their indentation; numbered lines; bold and backticks", () => {
  const { graph, warnings } = clean("title T\n- inp: Input [data]\n- enc: Encoder [group]\n  - attn: Attention [attention]\n  * ffn: FFN [mlp]\n1. **out**: Output [output]\n2) `inp -> attn`");
  assert.deepEqual(graph.nodes.map((n) => [n.id, n.parent ?? null]), [["inp", null], ["enc", null], ["attn", "enc"], ["ffn", "enc"], ["out", null]]);
  assert.deepEqual(edgeList(graph), ["inp->attn"]);
  assert.match(warnings[0].message, /removed markdown .* from 6 line\(s\)/);
});

test("14 two- and four-space indentation, tabs, and tabs mixed with spaces", () => {
  const two = clean("g: G [group]\n  a: A [mlp]\n    b: B [mlp]\n  c: C [mlp]").graph;
  assert.deepEqual(two.nodes.map((n) => n.parent ?? null), [null, "g", "a", "g"]);
  const four = clean("g: G [group]\n    a: A [mlp]\n        b: B [mlp]\n    c: C [mlp]").graph;
  assert.deepEqual(four.nodes.map((n) => n.parent ?? null), [null, "g", "a", "g"]);
  const tabs = clean("g: G [group]\n\ta: A [mlp]\n\t\tb: B [mlp]\n\tc: C [mlp]").graph;
  assert.deepEqual(tabs.nodes.map((n) => n.parent ?? null), [null, "g", "a", "g"]);
  // A tab counts as the text's space step (4 here), so "\t" and "    " are the same depth.
  const mixed = clean("g: G [group]\n    a: A [mlp]\n\tc: C [mlp]\n\t    d: D [mlp]").graph;
  assert.deepEqual(mixed.nodes.map((n) => n.parent ?? null), [null, "g", "g", "c"]);
});

test("15 `id : Label [Kind]` with spaces and capitals", () => {
  const { graph } = clean("Enc_Layer : Encoder layer [Group]\n attn  :  Attention   [ATTENTION]");
  assert.deepEqual(graph.nodes, [{ id: "Enc_Layer", label: "Encoder layer", kind: "group" }, { id: "attn", label: "Attention", kind: "attention", parent: "Enc_Layer" }]);
});

test("16 kind synonyms map to our kinds and are reported", () => {
  const pairs = [["self-attention", "attention"], ["MLP", "mlp"], ["LayerNorm", "norm"], ["conv2d", "conv"], ["softmax", "activation"], ["dropout layer", "dropout"], ["loss function", "loss"], ["dataset", "data"], ["embedding layer", "embedding"], ["linear layer", "linear"], ["transformer block", "block"], ["Multi-Head Attention", "attention"], ["embeddings", "embedding"], ["skip connection", "residual"], ["Adam", "optimizer"], ["tokenizer", "tokenizer"]];
  const text = pairs.map(([k], i) => `n${i}: Node ${i} [${k}]`).join("\n");
  const { graph, warnings } = clean(text);
  assert.deepEqual(graph.nodes.map((n) => n.kind), pairs.map(([, k]) => k));
  assert.ok(warnings.some((w) => /\[loss function\] read as \[loss\]/.test(w.message)));
  assert.ok(!warnings.some((w) => /\[MLP\]/.test(w.message)), "a change of case is not worth a warning");
  for (const [k, want] of pairs) assert.equal(resolveKind(k), want, k);
  assert.equal(resolveKind("teleporter"), "");
});

test("17 an unknown kind is kept (drawn as other) with a warning, not an error", () => {
  const { graph, warnings } = clean("w: Weird [teleporter]");
  assert.equal(graph.nodes[0].kind, "teleporter");
  assert.match(warnings[0].message, /\[teleporter\] is not a kind/);
});

test("18 params as {h: 8}, (h=8), [h=8], bare h=8, and in the label", () => {
  const { graph } = clean([
    "a: A [attention] {h: 8, d_k: 64}",
    "b: B [attention] (h=8)",
    "c: C [attention] [h=8, d_k=64]",
    "d: D [attention] h=8, d_k=64 | does attention",
    "e: E (d_ff=2048) [mlp]",
  ].join("\n"));
  assert.deepEqual(graph.nodes.map((n) => n.params), ["h: 8, d_k: 64", "h=8", "h=8, d_k=64", "h=8, d_k=64", "d_ff=2048"]);
  assert.equal(graph.nodes[3].detail, "does attention");
  assert.equal(graph.nodes[4].label, "E");
});

test("19 repeat as x6, x 6, ×6, (x6), 6x, repeated 6 times, and in a group's label", () => {
  const { graph } = clean(["a: A [group] x6", "b: B [group] x 6", "c: C [group] ×6", "d: D [group] (x6)", "e: E [group] 6x", "f: F [group] repeated 6 times", "g: G layer x6 [block]", "h: Upsample x2 [conv]"].join("\n"));
  assert.deepEqual(graph.nodes.map((n) => n.repeat ?? null), [6, 6, 6, 6, 6, 6, 6, null]);
  assert.equal(graph.nodes[6].label, "G layer");
  assert.equal(graph.nodes[7].label, "Upsample x2", "a layer's own x2 is not a repeat");
});

test("20 citation spellings all read as passage + anchor", () => {
  const anchor = "We use h = 8 parallel attention heads";
  const forms = [
    `@p9: "${anchor}"`, `@ p9 ${anchor}`, `(p9) ${anchor}`, `[p9] "${anchor}"`, `@9 ${anchor}`, `@P9 ${anchor}`,
    `@p9 “${anchor}.”`, `@p9 "${anchor}".`, `@p9 ${anchor}...`, `"${anchor}" @p9`, `passage p9: ${anchor}`, `| attends. @p9 - "${anchor}"`,
  ];
  const { graph } = clean(forms.map((f, i) => `n${i}: Heads [attention] ${f}`).join("\n"));
  graph.nodes.forEach((n, i) => {
    assert.equal(n.passage_id, "p9", forms[i]);
    assert.ok(n.quote.startsWith(anchor), `${forms[i]} -> ${n.quote}`);
  });
  const r = normalizeGraph(graph, paper);
  assert.deepEqual(r.report.quotes_not_found, []);
  assert.ok(r.graph.nodes.every((n) => n.grounded && n.passageId === "p9" && n.quote.startsWith(anchor)));
});

test("21 #p12 alone cites a passage; a bare quoted anchor keeps its words without one", () => {
  const { graph, warnings } = clean('a: A [optimizer] #p12\nb: B [attention] "We use h = 8 parallel attention heads"');
  assert.deepEqual(graph.nodes[0], { id: "a", label: "A", kind: "optimizer", passage_id: "p12" });
  assert.deepEqual(graph.nodes[1], { id: "b", label: "B", kind: "attention", quote: "We use h = 8 parallel attention heads" });
  assert.ok(warnings.some((w) => /no @pN/.test(w.message)));
  assert.equal(normalizeGraph(graph, paper).graph.nodes[1].grounded, true);
});

test("22 two citations on one line keep the first", () => {
  const { graph, warnings } = clean("a: A [attention] @p9 We use h = 8 parallel attention heads @p10 the inner layer has dimension d_ff = 2048");
  assert.equal(graph.nodes[0].quote, "We use h = 8 parallel attention heads");
  assert.ok(warnings.some((w) => /more than one citation/.test(w.message)));
});

test("23 edge arrows: -->, →, ->, A->B, ==>, -.->, and a trailing [shape], : shape, (residual)", () => {
  const { graph } = clean(["a: A [input]", "b: B [block]", "c: C [block]", "a --> b", "b → c", "a -> c [B x 512]", "b -> c: memory", "a->b", "c ==> a", "a -.-> c", "b -> c (residual)", "a ---> c"].join("\n"));
  assert.deepEqual(edgeList(graph), ["a->b", "b->c", "a->c:B x 512", "b->c:memory", "c=>a", "a~>c", "b~>c", "a->c"]);
});

test("24 edges naming nodes by label (exact, any case), by id in another case, or fanning out", () => {
  const { graph, warnings } = clean(["inp: Input tokens [input]", "enc: Encoder [block]", "dec: Decoder [block]", "Input tokens -> encoder", "ENC -> Decoder : memory", "inp -> enc, dec", "inp -> enc & dec"].join("\n"));
  assert.deepEqual(edgeList(graph), ["inp->enc", "enc->dec:memory", "inp->dec"]);
  assert.ok(warnings.some((w) => /"Input tokens" read as "inp"/.test(w.message)));
});

test("25 an edge to a label that matches no node is still an error", () => {
  const r = parseDsl("a: A [input]\nb: B [mlp]\na -> Quantum layer\na ->");
  assert.deepEqual(edgeList(r.graph), []);
  assert.deepEqual(r.errors.map((e) => e.line), [3, 4]);
  assert.match(r.errors[0].message, /names "Quantum layer", which is not a node/);
  assert.match(r.errors[1].message, /where a node id belongs/);
});

test("26 duplicate ids: an exact repeat merges (warning), a different node is an error", () => {
  const same = clean("a: A [input]\na: A [input] @p4 a parallel corpus of about 4.5 million\nb: B [mlp]\na -> b");
  assert.equal(same.graph.nodes.length, 2);
  assert.equal(same.graph.nodes[0].passage_id, "p4");
  assert.match(same.warnings[0].message, /repeats line 1; merged/);
  const diff = parseDsl("a: A [input]\na: Other [mlp]");
  assert.match(diff.errors[0].message, /duplicate id "a"/);
});

test("27 edges before nodes, and a missing title taken from the single top group", () => {
  const { graph, warnings } = clean("attn -> ffn\nmodel: Transformer [group]\n attn: Attention [attention]\n ffn: FFN [mlp]");
  assert.equal(graph.title, "Transformer");
  assert.deepEqual(edgeList(graph), ["attn->ffn"]);
  assert.ok(warnings.some((w) => /no title line/.test(w.message)));
});

test("28 section labels (Nodes:, Edges:, **Edges**) are skipped; 'Name:' over indented lines is a group", () => {
  const { graph, warnings } = clean("title T\nNodes:\na: A [input]\nEncoder stack:\n  b: B [mlp]\n  c: C [mlp]\n**Edges:**\na -> b -> c");
  assert.deepEqual(graph.nodes.map((n) => [n.id, n.kind, n.parent ?? null]), [["a", "input", null], ["encoder_stack", "group", null], ["b", "mlp", "encoder_stack"], ["c", "mlp", "encoder_stack"]]);
  assert.equal(warnings.filter((w) => /section label ignored/.test(w.message)).length, 2);
});

test("29 nodes with no id or a multi-word id get one made from the label", () => {
  const { graph } = clean("Multi-Head Attention: [attention] {h=8}\nFeed Forward [mlp]\nLayer Norm: Add & norm [norm]\nMulti-Head Attention -> Feed Forward -> layer_norm");
  assert.deepEqual(graph.nodes.map((n) => [n.id, n.label]), [["multi_head_attention", "Multi-Head Attention"], ["feed_forward", "Feed Forward"], ["layer_norm", "Add & norm"]]);
  assert.equal(graph.nodes[0].params, "h=8");
  assert.deepEqual(edgeList(graph), ["multi_head_attention->feed_forward", "feed_forward->layer_norm"]);
});

test("30 a missing [kind] is guessed from a short label; prose-like lines stay errors", () => {
  const { graph, warnings } = clean("title T\nattn: Multi-head attention\nffn: Feed-forward network | two linear maps\nattn -> ffn");
  assert.deepEqual(graph.nodes.map((n) => n.kind), ["attention", "mlp"]);
  assert.equal(graph.nodes[1].detail, "two linear maps");
  assert.ok(warnings.some((w) => /guessed \[attention\]/.test(w.message)));
  const bad = parseDsl("title T\na: A [input]\nb: B\nnote: this is a long sentence about the encoder layers.\na -> a");
  assert.deepEqual(bad.errors.map((e) => e.line), [3, 4]);
});

test("31 the label written after the [kind]; a dash instead of | before the detail", () => {
  const { graph } = clean("enc: [group] Encoder layer x6\n attn: Attention [attention] - attends over all positions");
  assert.deepEqual(graph.nodes[0], { id: "enc", label: "Encoder layer", kind: "group", repeat: 6 });
  assert.equal(graph.nodes[1].detail, "attends over all positions");
});

test("32 Mermaid-style node shapes in a line-format edge resolve to declared ids", () => {
  const { graph } = clean("a: A [input]\nb: B [mlp]\na[A] -> b");
  assert.deepEqual(edgeList(graph), ["a->b"]);
});

test("33 strict grammar is unchanged: the guide's own lines parse to the same graph with no warnings", () => {
  const json = sampleGraph();
  const r = parseDsl(toDsl(json));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(normalizeGraph(r.graph, paper), normalizeGraph(json, paper));
});

test("34 toDsl escapes text that would read as a citation, so it round-trips", () => {
  const g = { title: "Esc", nodes: [{ id: "a", label: "A", kind: "mlp", detail: "see (p3) and [p4] and #p5" }], edges: [] };
  const back = parseDsl(toDsl(g));
  assert.deepEqual(back.errors, []);
  assert.equal(back.graph.nodes[0].passage_id, undefined);
  assert.equal(back.graph.nodes[0].quote, undefined);
});

test("35 coerceGraphText reports the format it read", () => {
  assert.equal(coerceGraphText("a: A [mlp]").format, "dsl");
  assert.equal(coerceGraphText('{"nodes": [{"id": "a"}]}').format, "json");
  assert.equal(coerceGraphText("flowchart LR\n A --> B").format, "mermaid");
  assert.equal(coerceGraphText("a --> b\nb --> c").format, "mermaid", "bare arrows with no node lines still draw");
  assert.equal(coerceGraphText("a: A [mlp]\nb: B [mlp]\na --> b").format, "dsl");
});

test("36 lines that are not graph text in the middle still block a clean drawing", () => {
  const r = parseDsl("title T\na: A [input]\nthis line is prose, not a node\nb: B [mlp]\na -> b");
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors.map((e) => e.line), [3]);
  const none = parseDsl("I could not find the architecture in this paper.");
  assert.equal(none.ok, false);
  assert.equal(none.errors.length, 1);
});

// --- Citation check ---------------------------------------------------------------------

test("verifyQuote tolerates case, punctuation, quote marks, spacing and LaTeX", () => {
  for (const q of [
    "“We use h = 8 parallel attention heads.”",
    "WE USE H=8 PARALLEL ATTENTION HEADS",
    "we use h = 8 parallel attention heads, with d_k = d_v = d_model / h = 64",
    "We use $h = 8$ parallel attention heads with $d_k = d_v = d_{\\text{model}} / h = 64$",
    "'We use h = 8 parallel attention heads'...",
  ]) {
    const r = paper.verifyQuote(q, "p9");
    assert.equal(r.found, true, q);
    assert.equal(r.passageId, "p9");
    assert.equal(r.mismatch, false);
    assert.ok(paper.passage("p9").text.includes(r.sentence));
  }
});

test("verifyQuote: hyphenation and line-break artifacts, Greek and LaTeX symbols, numbers", () => {
  const p = new Paper("A Small Test Paper Title\n\nAbstract\n\nThe trans- former uses self-attention with $d_{model} = 512$ and β1 = 0.9 everywhere in the network. Learning rate is 1e-9 at the start of training for all runs we did here.\n", {});
  assert.equal(p.verifyQuote("The transformer uses self-attention with d_model = 512").found, true);
  assert.equal(p.verifyQuote("The trans-former uses self attention with d model = 512").found, true);
  assert.equal(p.verifyQuote("self-attention with $d_{model} = 512$ and $\\beta_1 = 0.9$").found, true);
  assert.equal(p.verifyQuote("Learning rate is 1e-9 at the start").found, true);
  assert.equal(p.verifyQuote("Learning rate is 1e9 at the start").found, false, "1e9 is not 1e-9");
  assert.equal(p.verifyQuote("uses self-attention with d_model = 5.12 and").found, false, "5.12 is not 512");
  assert.equal(p.verifyQuote("former uses self-attention with d_model").found, false, "half a word broken at a line end");
});

test("verifyQuote: ellipsis anchors need every part, in order, in one passage", () => {
  assert.equal(paper.verifyQuote("The encoder is a stack of N = 6 identical layers … followed by layer normalization", "p7").found, true);
  assert.equal(paper.verifyQuote("The encoder is a stack of N = 6 identical layers [...] followed by layer normalization").found, true);
  assert.equal(paper.verifyQuote("followed by layer normalization … The encoder is a stack of N = 6 identical layers").found, false, "parts out of order");
  assert.equal(paper.verifyQuote("The encoder is a stack ... magic quantum layers").found, false, "a part that is not there");
  assert.equal(paper.verifyQuote("The encoder is a stack of N = 6 identical layers … We use h = 8 parallel attention heads").found, false, "parts from two passages");
});

test("verifyQuote: anchor length — 4 long words pass, short or 4 short words do not", () => {
  assert.equal(paper.verifyQuote("encoded with byte-pair encoding", "p4").found, true);
  assert.equal(paper.verifyQuote("position-wise feed-forward networks").found, true);
  assert.equal(paper.verifyQuote("learned embeddings").found, false);
  assert.equal(paper.verifyQuote("of the model is").found, false);
});

test("verifyQuote: adversarial — paraphrase, reordering, changed numbers and partial words never verify", () => {
  const refuse = [
    "The encoder consists of six identical layers stacked",
    "identical layers of stack a is encoder The",
    "parallel attention heads We use h = 8",
    "We use h = 80 parallel attention heads",
    "We use h = 16 parallel attention heads",
    "about 45 million English-German sentence pairs",
    "byte-pair encoding shared vocabulary",
    "coder is a stack of N = 6 identical",
    "stack of N = 6 identical layer",
    // Long quotes: the fuzzy path refuses a changed number and two halves swapped.
    "We use the Adam optimizer with beta1 = 0.9, beta2 = 0.98 and epsilon = 1e-9. The learning rate increases linearly for the first 8000 warmup steps and then decreases",
    "The learning rate increases linearly for the first 4000 warmup steps and then decreases proportionally. We use the Adam optimizer with beta1 = 0.9, beta2 = 0.98 and epsilon = 1e-9.",
    "The model is trained to maximize the accuracy between the predicted next-token distribution and the reference translation, with label smoothing of value 0.1.",
  ];
  for (const q of refuse) assert.equal(paper.verifyQuote(q).found, false, q);
  // ...while the faithful long quote passes.
  assert.equal(paper.verifyQuote("We use the Adam optimizer with beta1 = 0.9, beta2 = 0.98 and epsilon = 1e-9. The learning rate increases linearly for the first 4000 warmup steps and then decreases", "p12").found, true);
});

test("verifyQuote: cited passage first, then elsewhere as a mismatch; passage id spellings", () => {
  assert.equal(paper.verifyQuote("a stack of N = 6 identical layers", "p8").passageId, "p8");
  assert.equal(paper.verifyQuote("a stack of N = 6 identical layers", "p7").passageId, "p7");
  for (const id of ["P9", "9", "@p9", " p9 "]) {
    const r = paper.verifyQuote("We use h = 8 parallel attention heads", id);
    assert.equal(r.passageId, "p9", id);
    assert.equal(r.mismatch, false, id);
  }
  const wrong = paper.verifyQuote("We use h = 8 parallel attention heads", "p3");
  assert.equal(wrong.found, true);
  assert.equal(wrong.passageId, "p9");
  assert.equal(wrong.mismatch, true);
});

test("verifyQuote: an anchor that runs on into the next passage is found in the first", () => {
  const end = paper.passage("p7").text.split(" ").slice(-4).join(" ");
  const start = paper.passage("p8").text.split(" ").slice(0, 4).join(" ");
  const r = paper.verifyQuote(`${end} ${start}`);
  assert.equal(r.found, true);
  assert.equal(r.passageId, "p7");
});
