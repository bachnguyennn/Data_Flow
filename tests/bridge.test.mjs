// The reads shared through the action bridge: they load an arXiv paper by id inside the
// bridge frame and answer from it. fetch is stubbed with the sample paper as plain text.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE } from "./fixtures.mjs";
import { registerActions, BridgeActions } from "../bridge/bridge-actions.js";
import { ActionRegistry } from "../runtime/actions.js";

const realFetch = globalThis.fetch;
let seen = [];

function serveSample() {
  seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    if (String(url).startsWith("https://arxiv.org/html/1706.03762")) {
      return new Response(SAMPLE, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    return new Response("missing", { status: 404 });
  };
}

function actions() {
  const defs = new Map();
  registerActions({ register: (d) => defs.set(d.name, d) });
  return defs;
}

beforeEach(() => {
  BridgeActions.cache.clear();
  serveSample();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("registers three shared reads the runtime registry accepts", () => {
  const defs = actions();
  assert.deepEqual([...defs.keys()].sort(), ["check_arxiv_graph", "read_arxiv_method_pack", "search_arxiv_paper"]);
  for (const d of defs.values()) {
    assert.equal(d.effect, "read");
    assert.equal(d.availability, "bridge");
    assert.deepEqual(d.callerOrigins, ["*"]);
    assert.ok(d.description.split(/\s+/).length <= 45, `${d.name} description is too long`);
    assert.match(d.description, /without the Data Flow page/);
  }
  const registry = new ActionRegistry();
  registerActions({ register: (d) => registry.register({ base: "https://example.org/site", network: "data_flow" }, d) });
  assert.equal(registry.entries.size, 3);
});

test("read_arxiv_method_pack returns sections with passage ids, within budget", async () => {
  const pack = await actions().get("read_arxiv_method_pack").execute({ arxiv_id: "https://arxiv.org/abs/1706.03762" });
  assert.equal(pack.ok, true);
  assert.equal(pack.paper_loaded, true);
  assert.equal(pack.arxiv, "1706.03762");
  assert.equal(pack.abs_url, "https://arxiv.org/abs/1706.03762");
  assert.match(pack.title, /Transformer/);
  assert.ok(pack.abstract.length > 50);
  assert.ok(pack.sections.length >= 3);
  for (const s of pack.sections) {
    assert.match(s.section_id, /^s\d+$/);
    for (const p of s.passages) assert.match(p.id, /^p\d+$/);
  }
  assert.ok(Array.isArray(pack.omitted_sections));
  assert.ok(JSON.stringify(pack).length < 13000);
});

test("search_arxiv_paper caps results and clips text", async () => {
  const search = actions().get("search_arxiv_paper");
  const few = await search.execute({ arxiv_id: "1706.03762", query: "attention heads" });
  assert.equal(few.ok, true);
  assert.ok(few.results.length >= 1 && few.results.length <= 3);
  for (const r of few.results) {
    assert.deepEqual(Object.keys(r).sort(), ["passage_id", "section", "text"]);
    assert.ok(r.text.length <= 600);
  }
  const many = await search.execute({ arxiv_id: "1706.03762", query: "the model layer attention encoder decoder training data", max_results: 50 });
  assert.ok(many.results.length <= 6);
});

test("check_arxiv_graph verifies a real anchor, flags an invented one, and links back", async () => {
  const graph = [
    "title Transformer",
    "model: Transformer [group]",
    " attn: Multi-head attention [attention] {h=8} @p9 We use h = 8 parallel attention heads",
    " moe: Mixture of experts [mlp] @p9 The router sends every token to sixteen expert networks in parallel",
    "attn -> moe : B x n x 512",
    "this line is not graph text ->",
  ].join("\n");
  const r = await actions().get("check_arxiv_graph").execute({ arxiv_id: "1706.03762", graph });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.title, "Transformer");
  assert.equal(r.nodes, 3);
  assert.equal(r.cited, 1);
  assert.ok(r.inferred.includes("moe"));
  assert.ok(!r.inferred.includes("attn"));
  assert.deepEqual(r.quotes_not_found, ["moe"]);
  assert.ok(r.parse_errors.length >= 1 && r.parse_errors.length <= 5);
  assert.match(r.mermaid, /^flowchart TD/);
  assert.match(r.mermaid, /inferred/);
  assert.ok(r.open_url.includes("1706.03762"), r.open_url);
  assert.ok(r.open_url.startsWith(new URL("../", import.meta.url).href), r.open_url);
});

test("bad ids are refused without a request", async () => {
  const defs = actions();
  for (const arxiv_id of ["hello world", "https://example.com/1706.03762", "12345"]) {
    const r = await defs.get("read_arxiv_method_pack").execute({ arxiv_id });
    assert.equal(r.ok, false);
    assert.match(r.reason, /not an arXiv id/);
  }
  assert.equal(seen.length, 0);
});

test("a missing paper is reported, and not cached", async () => {
  const r = await actions().get("read_arxiv_method_pack").execute({ arxiv_id: "2401.00001" });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no paper arXiv:2401\.00001/);
  assert.equal(BridgeActions.cache.has("2401.00001"), false);
});

test("pack, then search and check reuse the cached paper", async () => {
  const defs = actions();
  await defs.get("read_arxiv_method_pack").execute({ arxiv_id: "1706.03762" });
  const after = seen.length;
  assert.equal(after, 1);
  await defs.get("search_arxiv_paper").execute({ arxiv_id: "arXiv:1706.03762", query: "positional encoding" });
  await defs.get("check_arxiv_graph").execute({ arxiv_id: "1706.03762", graph: "a: Input [data]\nb: Embedding [embedding]\na -> b" });
  assert.equal(seen.length, after);
});

test("the cache keeps at most four papers", async () => {
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return new Response(SAMPLE, { status: 200, headers: { "content-type": "text/plain" } });
  };
  const pack = actions().get("read_arxiv_method_pack");
  for (const id of ["2401.00001", "2401.00002", "2401.00003", "2401.00004", "2401.00005"]) {
    assert.equal((await pack.execute({ arxiv_id: id })).ok, true);
  }
  assert.equal(BridgeActions.cache.size, 4);
  assert.equal(BridgeActions.cache.has("2401.00001"), false);
});
