// Linked sites: the guide may ask Sketch Desk (whiteboard) and Replication Desk (statistics
// checks) after the visitor allows it on a consent card. These tests check the wiring in
// data_flow.hocon and agent-manifest.json against the skill's references/linking.md, and
// drive the real runtime loop (runtime/runner.js runAgent) with a scripted model, a stub
// consent card and a stub partner session, so nothing here contacts a partner.
// Run from the repository root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork } from "../runtime/kernel.js";
import { runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { manifestAllowsPeer } from "../runtime/engine.js";
import { registerActions } from "../site-actions.js";
import { App, LINKED_SITES, SKETCH_LIMIT, sketchOutline } from "../js/app.js";
import { ScriptedModel } from "./scripted_model.mjs";
import { SAMPLE, sampleGraph } from "./fixtures.mjs";

const BASE = "http://localhost:8080";
const NETWORK = "data_flow";
const CALL_BUDGET = 16000;
// What a consent card shows of a request (runtime/ui.js).
const CARD_CHARS = 140;
const SKETCH = "https://sketch-desk.vercel.app/sketch_desk";
const REPLICATION = "https://replication-desk.pages.dev/replication_desk";
const PARTNERS = [SKETCH, REPLICATION];

const config = JSON.parse(await readFile(new URL("../data_flow.network.json", import.meta.url), "utf8"));
const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
const template = await readFile(new URL("../tools/agentify-website/templates/network.hocon", import.meta.url), "utf8");

const strings = config.commondefs.replacement_strings;
const agent = (name) => config.tools.find((t) => t.name === name);
const isUrl = (ref) => /^https?:\/\//.test(ref);

async function registry() {
  const r = new ActionRegistry();
  await registerActions({ register: r.register.bind(r, { base: BASE, network: NETWORK }) });
  return r;
}

/**
 * The runner context, with a stub consent card that answers `decision` and a stub
 * partner session that records what it was sent. Nothing is fetched.
 */
function context(model, { decision = "allow", answer = { cruse: 1, text: "ok" } } = {}) {
  const network = new AgentNetwork(config, NETWORK);
  const seen = { cards: [], resolved: [], requests: [] };
  const ctx = {
    network,
    manifest,
    actions: null,
    baseOrigin: BASE,
    displayOrigin: new URL(BASE).host,
    trace: new TraceBus(),
    isTop: true,
    frontMan: network.findFrontMan(),
    history: [],
    llm: model,
    slyData: { visitor_note: "private" },
    confirmWebsiteActions: async () => true,
    requestConsent: async (info) => {
      seen.cards.push(info);
      return decision;
    },
    resolveRemote: async (url) => {
      // The runtime's own policy gate, as Engine.resolveRemote runs it first.
      if (!manifestAllowsPeer(new URL(url).origin, manifest)) throw new Error(`Policy: ${url} is not allowed.`);
      seen.resolved.push(url);
      return {
        invoke: async (request) => {
          seen.requests.push(request);
          return { result: answer, slyData: {} };
        },
      };
    },
  };
  return { ctx, seen };
}

function samplePageWithBoard() {
  App.page.clearPaper();
  assert.equal(App.page.loadText(SAMPLE, { source: "sample" }).ok, true);
  assert.equal(App.page.render(sampleGraph()).ok, true);
}

test("partner wiring: hocon tools, link_labels, allowed_peers and linked_sites agree", () => {
  const guideRefs = agent("dataflow_guide").tools.filter(isUrl);
  assert.deepEqual(guideRefs, PARTNERS, "the guide lists each partner's exact network URL");
  for (const t of config.tools.filter((x) => x.name !== "dataflow_guide")) {
    assert.ok(!(t.tools || []).some(isUrl), `${t.name} calls no partner: only the guide talks to the visitor`);
  }
  assert.deepEqual(Object.keys(config.link_labels).sort(), [...PARTNERS].sort());
  assert.equal(manifest.peer_policy.mode, "closed");
  assert.deepEqual([...manifest.allowed_peers].sort(), PARTNERS.map((u) => new URL(u).origin).sort());
  assert.equal(config.link_slots, undefined, "never link_slots for a partner");
  assert.deepEqual(manifest.linking.imports, []);
  for (const ref of PARTNERS) {
    const u = new URL(ref);
    assert.equal(u.protocol, "https:", `${ref} is https`);
    assert.match(u.pathname, /^\/[a-z][a-z0-9_]*$/, `${ref} ends in a network name`);
    assert.ok(config.link_labels[ref].length >= 4, `${ref} has a readable label`);
    const tool = u.pathname.slice(1);
    assert.match(agent("dataflow_guide").instructions, new RegExp(`\\b${tool}\\b`), `the guide says when to call ${tool}`);
    const site = LINKED_SITES.find((s) => s.tool === tool);
    assert.ok(site, `linked_sites names ${tool}`);
    assert.equal(new URL(site.page).origin, u.origin, `${tool}'s page link is on its own origin`);
  }
  assert.equal(LINKED_SITES.length, PARTNERS.length);
  // Only partner origins pass the runtime's peer gate.
  assert.ok(manifestAllowsPeer("https://sketch-desk.vercel.app", manifest));
  assert.ok(!manifestAllowsPeer("https://evil.example", manifest));
});

test("partner rules: copied from the template, named in the guide's instructions", () => {
  const match = /"partner_rules": """\n([\s\S]*?)""",/.exec(template.replace(/\r\n/g, "\n"));
  assert.ok(match, "the template has partner_rules");
  const expected = `\n${match[1]}`.replace("website_<read_action>", "website_get_paper_overview");
  assert.equal(strings.partner_rules, expected);
  assert.match(agent("dataflow_guide").instructions, /\{partner_rules\}/);
  assert.doesNotMatch(strings.partner_rules + strings.visitor_rules, /peer_rules/);
  assert.equal(strings.peer_rules, undefined);
});

test("board.sketch: short enough for the card with the guide's prefix, and keeps the data path", () => {
  samplePageWithBoard();
  const overview = App.page.getOverview();
  const sketch = overview.board.sketch;
  assert.ok(sketch.length > 0 && sketch.length <= SKETCH_LIMIT, `sketch is ${sketch.length} chars`);
  assert.ok(`Draw left to right: ${sketch}`.length <= CARD_CHARS, "the whole request fits on the card");
  assert.match(sketch, /^Transformer: /);
  assert.match(sketch, /Parallel corpus > /);
  assert.deepEqual(overview.linked_sites.map((s) => s.name), ["Sketch Desk", "Replication Desk"]);
  // A tiny graph is opened all the way down; a long one stays within the budget.
  const tiny = { title: "T", nodes: [{ id: "a", label: "A" }, { id: "g", label: "G" }, { id: "b", label: "B", parent: "g" }], edges: [{ from: "a", to: "b", kind: "data" }] };
  assert.equal(sketchOutline(tiny), "T: A > B");
  const long = { title: "L", nodes: Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, label: `Layer number ${i}` })), edges: [] };
  assert.ok(sketchOutline(long).length <= SKETCH_LIMIT);
  assert.equal(sketchOutline(null), "");
});

test("whiteboard: the guide reads the board, the visitor allows the card, Sketch Desk gets only the sketch", async (t) => {
  samplePageWithBoard();
  const shareLink = "https://sketch-desk.vercel.app/#d=abc";
  const model = new ScriptedModel([
    { tool: "website_get_paper_overview", arguments: {} },
    {
      tool: "sketch_desk",
      arguments: (call) => {
        const overview = JSON.parse(call.messages.filter((m) => m.role === "tool").at(-1).content).result;
        return { request: `Draw left to right: ${overview.board.sketch}` };
      },
    },
    { text: `[Open the diagram on Sketch Desk](${shareLink})` },
  ]);
  const { ctx, seen } = context(model, { answer: { cruse: 1, text: `[Open the diagram on Sketch Desk](${shareLink})` } });
  ctx.actions = await registry();
  const result = await runAgent(ctx, ctx.frontMan, "Open this as a whiteboard I can edit.", null, []);

  // The guide is offered both partners, under their labels.
  const offered = model.calls[0].tools.map((x) => x.function);
  for (const [name, ref] of [["sketch_desk", SKETCH], ["replication_desk", REPLICATION]]) {
    const tool = offered.find((f) => f.name === name);
    assert.ok(tool, `the guide is offered ${name}`);
    assert.match(tool.description, new RegExp(config.link_labels[ref]));
  }
  // The card came first, with the label, the host and the whole request.
  assert.equal(seen.cards.length, 1);
  const card = seen.cards[0];
  assert.equal(card.kind, "network");
  assert.equal(card.peerLabel, "Sketch Desk whiteboard");
  assert.equal(card.peerOrigin, "sketch-desk.vercel.app");
  assert.ok(card.requestText.length <= CARD_CHARS, `request is ${card.requestText.length} chars`);
  assert.match(card.requestText, /^Draw left to right: Transformer: /);
  // Only after Allow was the partner resolved, and it got the request text and nothing else.
  assert.deepEqual(seen.resolved, [SKETCH]);
  assert.equal(seen.requests.length, 1);
  const sent = seen.requests[0];
  assert.equal(sent.user_message.text, card.requestText);
  assert.deepEqual(sent.sly_data, {}, "no sly_data goes to the partner");
  const wire = JSON.stringify(sent);
  assert.doesNotMatch(wire, /website_|private|passage|abstract/i, "no site tools, page text or private data in the request");
  assert.match(JSON.stringify(model.lastToolResult(2)), /sketch-desk\.vercel\.app/);
  assert.match(result.text, /Open the diagram on Sketch Desk/);

  const max = Math.max(...model.calls.map((_, i) => model.callSize(i)).map((s) => s.prompt + s.tools));
  t.diagnostic(`guide call with partner tools: max ${max} chars`);
  assert.ok(max <= CALL_BUDGET, `A model call sends ${max} characters, more than ${CALL_BUDGET}.`);
});

test("declined card: nothing is fetched, and the guide is told so", async () => {
  samplePageWithBoard();
  const model = new ScriptedModel([
    { tool: "replication_desk", arguments: { request: "Is a gain from 0.812, 0.809, 0.815 to 0.815, 0.819, 0.821 across 3 seeds beyond seed noise?" } },
    { text: "You declined, so I did not ask Replication Desk." },
  ]);
  const { ctx, seen } = context(model, { decision: "decline" });
  ctx.actions = await registry();
  await runAgent(ctx, ctx.frontMan, "Is that gain beyond seed noise?", null, []);
  assert.equal(seen.cards.length, 1);
  assert.equal(seen.cards[0].peerLabel, "Replication Desk statistics check");
  assert.deepEqual(seen.resolved, [], "a declined partner is never contacted");
  assert.match(String(model.lastToolResult(1)), /^The user declined to contact replication-desk\.pages\.dev\./);
});

test("one call per partner per message: a second call is skipped without a card", async () => {
  samplePageWithBoard();
  const ask = { request: "Draw left to right: T: A > B" };
  const model = new ScriptedModel([
    { tool: "sketch_desk", arguments: ask },
    { tool: "sketch_desk", arguments: ask },
    { text: "Done." },
  ]);
  const { ctx, seen } = context(model);
  ctx.actions = await registry();
  // As Engine.runTurn builds it for each visitor message.
  ctx.composition = { remoteCalls: 0, peerCalls: new Map(), maxRemoteCalls: 4, maxCallsPerPeer: 1, agentCalls: 0, maxAgentCalls: 24, deadline: Date.now() + 90_000 };
  await runAgent(ctx, ctx.frontMan, "Whiteboard, twice.", null, []);
  assert.equal(seen.cards.length, 1);
  assert.match(String(model.lastToolResult(2)), /^Skipped Sketch Desk whiteboard:/);
});
