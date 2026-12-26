// End-to-end: the real runtime agent loop (runtime/runner.js runAgent) runs this site's
// network with the real site actions on App.page and the sample paper, driven by a
// scripted model instead of an LLM provider. After the agentic-web repository's
// examples/harbor_tours_agentified/tests/agentified.test.mjs.
// Run from the repository root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork } from "../runtime/kernel.js";
import { buildToolTable, runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { registerActions } from "../site-actions.js";
import { registerActions as registerBridgeActions } from "../bridge/bridge-actions.js";
import { App, STALE_PAPER } from "../js/app.js";
import { ScriptedModel } from "./scripted_model.mjs";
import { SAMPLE } from "./fixtures.mjs";

const BASE = "http://localhost:8080";
const NETWORK = "data_flow";
// Most characters one model call may send: the system prompt and every tool definition
// (the skill's references/network_design.md, CALL_BUDGET).
const CALL_BUDGET = 16000;
// Then the two partner sites (tests/partner.test.mjs), offered under their tool names.
const PARTNER_TOOLS = ["sketch_desk", "replication_desk"];
const GUIDE_TOOLS = ["website_get_paper_overview", "website_load_paper_link", "website_focus_node", "paper_reader", "graph_architect", ...PARTNER_TOOLS];
const ARCHITECT_TOOLS = ["website_get_method_pack", "website_search_paper", "website_read_section", "website_render_dataflow", "website_check_released_weights"];
const ARXIV_TOOLS = ["website_read_arxiv_method_pack", "website_search_arxiv_paper", "website_check_arxiv_graph"];

const config = JSON.parse(await readFile(new URL("../data_flow.network.json", import.meta.url), "utf8"));
const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));

/** A registry holding the actions one page registers, as the browser runtime would. */
async function registry(register) {
  const r = new ActionRegistry();
  await register({ register: r.register.bind(r, { base: BASE, network: NETWORK }) });
  return r;
}

/** The runner context the engine passes to runAgent. isTop false: another site runs us. */
function context(actions, model, isTop = true) {
  const network = new AgentNetwork(config, NETWORK);
  return {
    network,
    manifest,
    actions,
    baseOrigin: BASE,
    displayOrigin: new URL(BASE).host,
    trace: new TraceBus(),
    isTop,
    frontMan: network.findFrontMan(),
    history: [],
    llm: model,
    confirmWebsiteActions: async () => true,
  };
}

/** "@pN words" for a phrase found in one of the method pack's passages. */
function anchor(pack, phrase) {
  for (const s of pack.sections) {
    for (const p of s.passages) if (p.text.includes(phrase)) return `@${p.id} ${phrase}`;
  }
  throw new Error(`The method pack has no passage with "${phrase}".`);
}

/** Graph text an architect could write from the pack, citing it with real anchors. */
function graphFrom(pack) {
  return [
    "title Transformer",
    `data: Parallel corpus [data] ${anchor(pack, "a parallel corpus of about 4.5 million English-German sentence pairs")}`,
    "model: Transformer [group]",
    ` enc: Encoder layer [group] x6 ${anchor(pack, "The encoder is a stack of N = 6 identical layers")}`,
    `  attn: Multi-head self-attention [attention] {h=8, d_k=64} ${anchor(pack, "We use h = 8 parallel attention heads")}`,
    `  ffn: Feed-forward [mlp] {d_ff=2048} ${anchor(pack, "the inner layer has dimension d_ff = 2048")}`,
    `adam: Adam [optimizer] ${anchor(pack, "We use the Adam optimizer with beta1 = 0.9, beta2 = 0.98")}`,
    "data -> attn : B x n",
    "attn -> ffn",
    "ffn => adam",
  ].join("\n");
}

/** The render step: graph text from the last method pack the architect got. */
function renderFromPack(call, paperIdOverride) {
  const receipt = JSON.parse(call.messages.filter((m) => m.role === "tool").at(-1).content);
  const pack = receipt.result;
  assert.equal(pack.ok, true, "the architect got the method pack");
  return { graph: graphFrom(pack), paper_id: paperIdOverride ?? pack.paper_id };
}

function freshSamplePage() {
  App.page.clearPaper();
  assert.equal(App.page.loadText(SAMPLE, { source: "sample" }).ok, true);
}

test("draw: guide -> graph_architect -> method pack -> render, in exactly 4 model calls", async (t) => {
  freshSamplePage();
  const model = new ScriptedModel([
    { tool: "graph_architect", arguments: { request: "Draw the data flow of the loaded paper." } },
    { tool: "website_get_method_pack", arguments: {} },
    { tool: "website_render_dataflow", arguments: (call) => renderFromPack(call) },
    { text: "The board shows the Transformer pipeline; one group is inferred." },
  ]);
  const ctx = context(await registry(registerActions), model);
  const result = await runAgent(ctx, ctx.frontMan, "Draw the data flow of this paper.", null, []);

  assert.equal(model.calls.length, 4, "4 model calls: the render ended the architect without a 5th");
  assert.match(result.text, /Transformer pipeline/);
  // Each agent got only its own tools. The arXiv reads are bridge-only, so not on this page.
  assert.deepEqual(model.toolNames(0), GUIDE_TOOLS);
  assert.deepEqual(model.toolNames(1), ARCHITECT_TOOLS);
  assert.deepEqual(model.toolNames(2), ARCHITECT_TOOLS);
  assert.deepEqual(model.toolNames(3), GUIDE_TOOLS);
  // The render drew a clean graph, and its end_agent_with text became the architect's answer.
  const render = model.lastToolResult(3);
  assert.match(JSON.stringify(render), /Drew \\"Transformer\\": \d+ nodes/);
  assert.equal(App.page.graph.title, "Transformer");
  assert.ok(App.page.graph.nodes.find((n) => n.id === "attn").grounded, "attn is cited");
  assert.equal(App.page.report.quotes_not_found.length, 0);

  const sizes = model.calls.map((_, i) => model.callSize(i));
  const max = Math.max(...sizes.map((s) => s.prompt + s.tools));
  t.diagnostic(`model calls: ${model.calls.length}; per call system prompt + tools: ${sizes.map((s) => `${s.prompt}+${s.tools}`).join(", ")}; max ${max}`);
  assert.ok(max <= CALL_BUDGET, `A model call sends ${max} characters, more than ${CALL_BUDGET}.`);
});

test("stale paper: a render with the old paper_id is refused, then the architect redraws", async () => {
  freshSamplePage();
  let staleId = null;
  const model = new ScriptedModel([
    { tool: "graph_architect", arguments: { request: "Draw the data flow." } },
    { tool: "website_get_method_pack", arguments: {} },
    {
      tool: "website_render_dataflow",
      arguments: (call) => {
        const args = renderFromPack(call);
        staleId = args.paper_id;
        // The visitor loads another paper while the architect is working.
        assert.equal(App.page.loadText(SAMPLE, { source: "pasted text" }).ok, true);
        return args;
      },
    },
    { tool: "website_get_method_pack", arguments: {} },
    { tool: "website_render_dataflow", arguments: (call) => renderFromPack(call) },
    { text: "Drawn." },
  ]);
  const ctx = context(await registry(registerActions), model);
  await runAgent(ctx, ctx.frontMan, "Draw the data flow of this paper.", null, []);

  const refused = model.lastToolResult(3);
  assert.equal(refused.status, "succeeded");
  assert.equal(refused.result.ok, false);
  assert.equal(refused.result.reason, STALE_PAPER);
  assert.notEqual(App.page.paperId, staleId);
  assert.equal(model.calls.length, 6);
  assert.equal(App.page.graph.title, "Transformer", "the redraw from the new pack succeeded");
});

test("called from another site: agents get only the arXiv reads the bridge shares", async (t) => {
  // A caller's registry holds only what our bridge shares, never this page's actions.
  const shared = await registry(registerBridgeActions);
  const ctx = context(shared, null, false);
  const names = async (agent) => [...(await buildToolTable(ctx, ctx.network.getAgentSpec(agent), [], null)).toolByName.keys()];
  // Our partners stay on offer: each would ask the caller's visitor on its own card.
  assert.deepEqual(await names("dataflow_guide"), ["paper_reader", "graph_architect", ...PARTNER_TOOLS]);
  assert.deepEqual(await names("graph_architect"), ARXIV_TOOLS);
  assert.deepEqual(await names("paper_reader"), ARXIV_TOOLS.slice(0, 2));

  // One real model call each, to measure what a caller's visitor pays per call.
  for (const agent of ["dataflow_guide", "graph_architect", "paper_reader"]) {
    const model = new ScriptedModel([{ text: "Give me an arXiv id." }]);
    const remote = context(shared, model, false);
    await runAgent(remote, agent, "Draw the data flow of the Transformer paper.", null, []);
    const size = model.callSize(0);
    t.diagnostic(`${agent} (remote): ${size.prompt}+${size.tools} = ${size.prompt + size.tools}`);
    assert.ok(size.prompt + size.tools <= CALL_BUDGET);
  }
});
