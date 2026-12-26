// Node tests for the paper parser, the graph model and the page operations.
// Run from the repository root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { Paper, normalizeForMatch } from "../js/paper.js";
import { normalizeGraph, visibleGraph, expandToDepth, maxDepth, toMermaid, toOutline, graphInputSchema, topoOrder } from "../js/graph-model.js";
import { DataFlowPage } from "../js/app.js";
import { registerActions } from "../site-actions.js";
import { SAMPLE, sampleGraph } from "./fixtures.mjs";

const paper = new Paper(SAMPLE, { source: "sample" });

test("parses title, numbered sections and passages", () => {
  assert.match(paper.title, /Transformer, Summarized/);
  const titles = paper.sections.map((s) => paper.sectionLabel(s.id));
  for (const t of ["Abstract", "§3.2 Encoder", "§3.4 Multi-Head Attention", "§4 Training"]) assert.ok(titles.includes(t), `missing ${t} in ${titles}`);
  assert.ok(paper.passages.every((p) => p.text.length <= 1200));
  assert.ok(paper.abstract().startsWith("We summarize the Transformer"));
});

test("search ranks the passage that answers the query first", () => {
  const [top] = paper.search("attention heads d_k", 3);
  assert.equal(paper.sectionLabel(top.passage.sectionId), "§3.4 Multi-Head Attention");
  const [opt] = paper.search("Adam optimizer warmup", 2);
  assert.equal(paper.sectionLabel(opt.passage.sectionId), "§4 Training");
  assert.deepEqual(paper.search("the of and"), []);
});

test("verifyQuote accepts exact and lightly reformatted quotes, refuses invented ones", () => {
  assert.equal(paper.verifyQuote("We use h = 8 parallel attention heads").found, true);
  assert.equal(paper.verifyQuote("“we use H = 8 parallel   attention heads”").found, true);
  assert.equal(paper.verifyQuote("The encoder is a stack of N = 6 identical layers … followed by layer normalization").found, true);
  assert.equal(paper.verifyQuote("We use h = 16 parallel attention heads").found, false);
  assert.equal(paper.verifyQuote("too short").found, false);
  const hit = paper.verifyQuote("the inner layer has dimension d_ff = 2048");
  assert.equal(paper.sectionLabel(hit.sectionId), "§3.5 Position-wise Feed-Forward Networks");
});

test("normalizeForMatch joins hyphenated line breaks and ligatures", () => {
  assert.equal(normalizeForMatch("repre-\nsentation ﬁne"), "representation fine");
});

test("normalizeGraph grounds real quotes and downgrades invented ones", () => {
  const r = normalizeGraph(sampleGraph(), paper);
  assert.equal(r.ok, true);
  const byId = new Map(r.graph.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get("enc_attn").grounded, true);
  assert.equal(byId.get("enc_attn").section, "§3.4 Multi-Head Attention");
  assert.equal(byId.get("loss").grounded, false);
  assert.deepEqual(r.report.quotes_not_found, ["loss"]);
  assert.ok(r.report.inferred.includes("enc_norm"), "a node with no quote is inferred");
  assert.equal(r.report.max_depth, 2);
});

test("normalizeGraph refuses what cannot be drawn", () => {
  const dup = sampleGraph();
  dup.nodes.push({ id: "data", label: "again", kind: "data" });
  assert.match(normalizeGraph(dup, paper).reason, /Duplicate node id "data"/);
  const orphan = sampleGraph();
  orphan.nodes[0].parent = "nope";
  assert.match(normalizeGraph(orphan, paper).reason, /names parent "nope"/);
  const edge = sampleGraph();
  edge.edges.push({ from: "data", to: "ghost" });
  assert.match(normalizeGraph(edge, paper).reason, /does not exist/);
  const loop = sampleGraph();
  loop.nodes.find((n) => n.id === "model").parent = "enc";
  assert.match(normalizeGraph(loop, paper).reason, /loop/);
  assert.equal(normalizeGraph({ title: "x", nodes: [], edges: [] }, paper).ok, false);
});

test("visibleGraph collapses closed groups and reroutes their edges", () => {
  const { graph } = normalizeGraph(sampleGraph(), paper);
  const pipeline = visibleGraph(graph, expandToDepth(graph, 0));
  const ids = pipeline.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, ["adam", "bpe", "data", "loss", "model"]);
  assert.ok(pipeline.edges.some((e) => e.from === "bpe" && e.to === "model"));
  assert.ok(pipeline.edges.some((e) => e.from === "model" && e.to === "loss"));
  assert.equal(pipeline.nodes.find((n) => n.id === "model").collapsed, true);

  const model = visibleGraph(graph, expandToDepth(graph, 1));
  assert.equal(model.nodes.find((n) => n.id === "model").compound, true);
  assert.equal(model.nodes.find((n) => n.id === "enc").collapsed, true);
  assert.ok(model.edges.some((e) => e.from === "pos" && e.to === "enc"), "edge into a closed block goes to the block");
  assert.ok(!model.edges.some((e) => e.from === e.to));

  const all = visibleGraph(graph, expandToDepth(graph, maxDepth(graph)));
  assert.ok(all.nodes.some((n) => n.id === "enc_attn"));
});

test("exports: Mermaid subgraphs, outline order, topological order", () => {
  const { graph } = normalizeGraph(sampleGraph(), paper);
  const mmd = toMermaid(graph);
  assert.match(mmd, /^flowchart TD/);
  assert.match(mmd, /subgraph enc\["Encoder layer ×6"\]/);
  assert.match(mmd, /loss -\.-> adam/);
  assert.match(mmd, /Cross-entropy, label smoothing 0\.1 \(inferred\)/);
  const outline = toOutline(graph);
  const idx = (id) => outline.findIndex((o) => o.id === id);
  assert.ok(idx("data") < idx("bpe") && idx("bpe") < idx("emb") && idx("emb") < idx("pos"));
  const order = topoOrder([{ id: "a" }, { id: "b" }], [{ from: "a", to: "b" }, { from: "b", to: "a" }]);
  assert.equal(order.length, 2, "a cycle still orders every node");
});

test("render_dataflow schema uses only keywords the runtime accepts", () => {
  const allowed = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "format", "title", "description", "default"]);
  const walk = (s, depth) => {
    assert.ok(depth <= 8, "schema too deep");
    for (const [k, v] of Object.entries(s)) {
      assert.ok(allowed.has(k) || k.startsWith("x-"), `keyword ${k}`);
      if (k === "additionalProperties") assert.equal(v, false);
      if (k === "properties") for (const sub of Object.values(v)) walk(sub, depth + 1);
      if (k === "items") walk(v, depth + 1);
    }
  };
  walk(graphInputSchema(), 1);
});

test("page operations: refuse without a paper, render, undo, focus, levels", () => {
  const page = new DataFlowPage();
  assert.equal(page.search("attention").ok, false);
  assert.equal(page.render(sampleGraph()).ok, false);
  assert.equal(page.loadText("too short").ok, false);
  assert.equal(page.loadText(SAMPLE, { source: "sample" }).ok, true);

  const overview = page.getOverview();
  assert.equal(overview.paper_loaded, true);
  assert.equal(overview.board.drawn, false);
  const encSection = overview.paper.sections.find((s) => s.title === "3.2 Encoder");
  const section = page.readSection(encSection.section_id);
  assert.equal(section.ok, true);
  assert.match(section.passages[0].text, /N = 6 identical layers/);
  assert.equal(page.readSection("s999").ok, false);

  const r = page.render(sampleGraph());
  assert.equal(r.ok, true);
  assert.deepEqual(r.quotes_not_found, ["loss"]);
  assert.equal(page.level, 1);
  assert.equal(page.getOverview().board.drawn, true);

  const second = sampleGraph();
  second.title = "Transformer v2";
  page.render(second);
  assert.equal(page.graph.title, "Transformer v2");
  assert.equal(page.undo().ok, true);
  assert.equal(page.graph.title, "Transformer");
  assert.equal(page.undo().ok, false);

  const f = page.focus("enc_attn");
  assert.equal(f.ok, true);
  assert.ok(page.expanded.has("enc") && page.expanded.has("model"));
  assert.equal(f.node.cited, true);
  assert.match(f.node.passage, /h = 8 parallel attention heads/);
  assert.equal(page.focus("ghost").ok, false);

  assert.equal(page.setLevel(0).level, 0);
  assert.equal(page.expanded.size, 0);
  assert.equal(page.toggleGroup("data").ok, false);
  assert.equal(page.toggleGroup("enc").open, true);
  assert.ok(page.expanded.has("model"), "opening a block opens its ancestors");
  assert.deepEqual(page.citedSections().map((s) => s.section).slice(0, 2), ["§2 Data and Preprocessing", "§3.1 Embeddings and Positional Encoding"]);
});

// Actions only bridge/bridge-actions.js shares with other sites: the page has none of them.
const BRIDGE_ONLY = ["read_arxiv_method_pack", "search_arxiv_paper", "check_arxiv_graph"];

test("every agentTools action is registered by the page or shared by the bridge, with the right effect", async () => {
  const { readFile, access } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  const defs = [];
  registerActions({ register: (d) => defs.push(d) });
  const page = defs.map((d) => d.name);
  assert.deepEqual([...page, ...BRIDGE_ONLY].sort(), [...manifest.actions.agentTools].sort());
  for (const name of BRIDGE_ONLY) assert.ok(!page.includes(name), `${name} is shared by the bridge only`);
  const effects = Object.fromEntries(defs.map((d) => [d.name, d.effect]));
  assert.deepEqual(effects, { get_paper_overview: "read", get_method_pack: "read", search_paper: "read", read_section: "read", render_dataflow: "write", focus_node: "write", load_paper_link: "irreversible", check_released_weights: "read" });
  for (const d of defs) {
    assert.ok(d.description.length < 700, `${d.name} description is short`);
    assert.equal(d.availability ?? "local-only", "local-only", `${d.name} stays on this page`);
    if (d.effect !== "read") assert.match(d.description, /only when the visitor (asks|gives)/, `${d.name} says it runs only when the visitor asks`);
  }
  // The bridge registers the shared reads, when another worker's file is in place.
  const bridgeFile = new URL("../bridge/bridge-actions.js", import.meta.url);
  const hasBridge = await access(bridgeFile).then(() => true, () => false);
  if (hasBridge) {
    const shared = [];
    (await import("../bridge/bridge-actions.js")).registerActions({ register: (d) => shared.push(d) });
    for (const name of BRIDGE_ONLY) {
      const d = shared.find((x) => x.name === name);
      assert.ok(d, `the bridge shares ${name}`);
      assert.equal(d.effect, "read");
      assert.equal(d.availability, "bridge");
    }
  }
});

test("the front agent names no website tool; sub-agents know the arXiv fallback", async () => {
  const { readFile } = await import("node:fs/promises");
  const net = JSON.parse(await readFile(new URL("../data_flow.network.json", import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  const strings = net.commondefs.replacement_strings;
  const expand = (text) => text.replace(/\{(\w+)\}/g, (m, k) => (k in strings ? strings[k] : m));
  const agent = (name) => net.tools.find((t) => t.name === name);
  // The template's partner_rules name the read action with the partners' links; nothing else does.
  const guideText = expand(agent("dataflow_guide").instructions.replace("{partner_rules}", ""));
  assert.doesNotMatch(guideText, /website_[a-z]/, "the guide's instructions name no website_* tool");
  assert.deepEqual(strings.partner_rules.match(/website_\w+/g), ["website_get_paper_overview"]);
  assert.match(strings.visitor_rules, /Status "cancelled"/);
  for (const name of ["paper_reader", "graph_architect"]) {
    assert.match(agent(name).instructions, /website_read_arxiv_method_pack/);
    assert.ok(agent(name).tools.includes("website_read_arxiv_method_pack"));
  }
  assert.ok(agent("graph_architect").tools.includes("website_check_arxiv_graph"));
  // The released-weights check belongs to the architect; the guide asks it in plain words.
  assert.ok(agent("graph_architect").tools.includes("website_check_released_weights"));
  assert.ok(!agent("dataflow_guide").tools.includes("website_check_released_weights"));
  assert.match(agent("graph_architect").instructions, /website_check_released_weights[\s\S]*never as xN, \{\.\.\.\} or @pN/);
  assert.match(agent("dataflow_guide").instructions, /released weights/);
  assert.deepEqual(net.metadata.sample_queries, manifest.networks[0].sample_queries);
  assert.ok(net.metadata.sample_queries.some((q) => /^Load arXiv 1706\.03762 and draw its data flow\.$/.test(q)));
  assert.ok(net.metadata.sample_queries.some((q) => /run this model on my own data/.test(q)), "one query the site declines");
  for (const q of net.metadata.sample_queries) {
    assert.doesNotMatch(q, /\b(this|the) (paper|node|block)\b(?!.*arXiv)/i, `"${q}" works with no paper loaded`);
  }
});

test("load_paper_link dialog: refuses non-arXiv input, says plainly what is lost", async () => {
  const { AssistantMount } = await import("../site.js");
  const { App } = await import("../js/app.js");
  const item = (link) => ({ action: "load_paper_link", origin: "http://localhost", effect: "irreversible", arguments: { link } });
  App.page.clearPaper();
  assert.match(AssistantMount.dialogContent(item("https://example.com/paper.pdf")).refusal, /not an arXiv id or link/);
  const empty = AssistantMount.dialogContent(item("https://arxiv.org/abs/1706.03762"));
  assert.equal(empty.refusal, undefined);
  assert.equal(empty.title, "Load this paper?");
  assert.match(empty.sentence, /Load arXiv:1706\.03762\. No paper is loaded yet/);
  assert.equal(empty.details["Paper to load"], "arXiv:1706.03762 (https://arxiv.org/abs/1706.03762)");
  assert.ok(empty.confirm && empty.decline && empty.confirm !== empty.decline);
  App.page.loadText(SAMPLE, { source: "sample" });
  App.page.render(sampleGraph());
  const full = AssistantMount.dialogContent(item("1512.03385"));
  assert.equal(full.title, "Replace the paper?");
  assert.equal(full.sentence, "Load arXiv:1512.03385. Your current drawing will be cleared.");
  assert.match(full.details["Current drawing"], /undo history will be cleared/);
  App.page.clearPaper();
});
