// Node tests for the check_released_weights site action and App.page.checkWeights: the
// page operation over js/weights.js. Hugging Face is a stub fed from tests/fixtures-weights
// (real config.json files and safetensors headers); nothing here touches the network.
// Run from the repository root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DataFlowPage, App } from "../js/app.js";
import { classifyLink } from "../js/paper-link.js";
import { registerActions } from "../site-actions.js";
import { SAMPLE } from "./fixtures.mjs";

const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures-weights/${name}`, import.meta.url), "utf8"));
const VIT = fx("vit-base-patch16-224.json");
// The ViT example's graph text (samples/examples), drawn over the sample paper: its
// anchors are not found there, so its nodes are inferred, which the check does not mind.
const VIT_GRAPH = readFileSync(new URL("../samples/examples/2010.11929.txt", import.meta.url), "utf8");
const DTYPE_BYTES = { F32: 4, F16: 2, BF16: 2, I64: 8 };

/** Expand a folded fixture into a safetensors header and a virtual file (header bytes only). */
function stFileFrom(fixture) {
  const h = fixture.header;
  const entries = Object.entries(h.tensors);
  if (h.layers) {
    for (let i = 0; i < h.layers.count; i += 1) {
      for (const [rel, v] of Object.entries(h.layers.tensors)) entries.push([`${h.layers.prefix}${i}.${rel}`, v]);
    }
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const header = { __metadata__: { format: "pt" } };
  let off = 0;
  for (const [name, [dtype, shape]] of entries) {
    const n = shape.reduce((a, b) => a * b, 1) * (DTYPE_BYTES[dtype] || 4);
    header[name] = { dtype, shape, data_offsets: [off, off + n] };
    off += n;
  }
  const json = new TextEncoder().encode(JSON.stringify(header));
  const head = new Uint8Array(8 + json.length);
  new DataView(head.buffer).setBigUint64(0, BigInt(json.length), true);
  head.set(json, 8);
  return { head, total: head.length + off };
}

function response(status, body, headers = {}) {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    body: { cancel: async () => {} },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

const VIT_FILE = stFileFrom(VIT);

/** Stub fetch for huggingface.co with the ViT checkpoint and the 2010.11929 model list. */
function stubFetch() {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push(url);
    const u = new URL(url);
    assert.equal(u.origin, "https://huggingface.co");
    if (u.pathname === "/api/models") {
      const id = (u.searchParams.get("filter") || "").replace(/^arxiv:/, "");
      return response(200, JSON.stringify(id === "2010.11929" ? fx("models-2010.11929.json") : []));
    }
    if (u.pathname === "/google/vit-base-patch16-224/resolve/main/config.json") return response(200, JSON.stringify(VIT.config));
    if (u.pathname === "/google/vit-base-patch16-224/resolve/main/model.safetensors") {
      const r = /^bytes=(\d+)-(\d+)$/.exec(init.headers?.Range || "");
      assert.ok(r, "safetensors is read with a byte range");
      const [a, b] = [Number(r[1]), Number(r[2])];
      assert.ok(b < VIT_FILE.head.length, "only header bytes are asked for");
      return response(206, VIT_FILE.head.slice(a, b + 1), { "content-range": `bytes ${a}-${b}/${VIT_FILE.total}` });
    }
    return response(404, "");
  };
  f.calls = calls;
  return f;
}

/** A page with the sample text loaded as if from arXiv 2010.11929, and the ViT graph drawn. */
function vitPage() {
  const page = new DataFlowPage();
  const seen = [];
  page.ui = { paper() {}, graph() {}, select() {}, expand() {}, busy() {}, weights: (r) => seen.push(r) };
  assert.equal(page.loadText(SAMPLE, { source: "sample" }).ok, true);
  page.paperLink = classifyLink("2010.11929");
  assert.equal(page.render({ graph: VIT_GRAPH }).ok, true);
  return { page, seen };
}

test("check_released_weights is a read action with an optional repo and a short description", () => {
  const defs = [];
  registerActions({ register: (d) => defs.push(d) });
  const d = defs.find((x) => x.name === "check_released_weights");
  assert.ok(d, "registered");
  assert.equal(d.effect, "read");
  assert.equal(d.availability ?? "local-only", "local-only");
  assert.ok(d.description.length < 700);
  assert.match(d.description, /only when the visitor asks/);
  assert.match(d.description, /never the weights/);
  assert.deepEqual(d.inputSchema.required ?? [], []);
  assert.equal(d.inputSchema.properties.repo.type, "string");
  assert.equal(d.inputSchema.additionalProperties, false);
});

test("checkWeights: finds the official release, compares it, stores it and tells the view", async () => {
  const { page, seen } = vitPage();
  const f = stubFetch();
  const r = await page.checkWeights({}, { fetch: f });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.repo, "google/vit-base-patch16-224");
  assert.equal(r.link, "https://huggingface.co/google/vit-base-patch16-224");
  assert.match(r.params, /^86\.\dM$/);
  assert.match(r.summary, /^The released weights show google\/vit-base-patch16-224 has 86\.\dM parameters/);
  assert.match(r.summary, /stacked 12 times; the graph gives no count/);
  assert.ok(r.matches.includes("encoder = vit.encoder.layer.0..11"));
  assert.deepEqual(r.repeats_missing, ["encoder: weights x12 (vit.encoder.layer.0..11), graph gives no count"]);
  assert.ok(r.config.some((c) => /^image_size=224 \(agrees with graph\)$/.test(c)));
  assert.ok(r.outline.split("\n").length <= 15, "the outline is short");
  assert.match(r.note, /never cite them as @pN/);
  // What the view gets: the full result, kept on the page.
  assert.equal(page.weights.ok, true);
  assert.equal(page.weights.repo, "google/vit-base-patch16-224");
  assert.ok(page.weights.comparison && page.weights.weights.tree);
  assert.equal(seen.length, 1);
  assert.equal(seen[0], page.weights);
  // Compact enough for a model call; headers only, never weight data.
  assert.ok(JSON.stringify(r).length < 4000, `result is ${JSON.stringify(r).length} chars`);
  assert.ok(f.calls.every((u) => u.startsWith("https://huggingface.co/")));
  // A new paper forgets the check.
  page.loadText(SAMPLE, { source: "pasted text" });
  assert.equal(page.weights, null);
  assert.equal(seen.at(-1), null);
});

test("checkWeights: refuses a paper not from arXiv unless a repo is given; checks repo ids", async () => {
  const page = new DataFlowPage();
  assert.match((await page.checkWeights({}, { fetch: stubFetch() })).reason, /No paper is loaded/);
  page.loadText(SAMPLE, { source: "sample" });
  const f = stubFetch();
  const refused = await page.checkWeights({}, { fetch: f });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /did not come from arXiv/);
  assert.equal(f.calls.length, 0, "nothing fetched");
  assert.equal(page.weights, null);
  assert.match((await page.checkWeights({ repo: "../../etc" }, { fetch: f })).reason, /not a Hugging Face repo id/);
  // An explicit repo works without arXiv and without a drawing.
  const r = await page.checkWeights({ repo: "https://huggingface.co/google/vit-base-patch16-224" }, { fetch: f });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.matches, undefined, "nothing drawn, nothing compared");
  assert.ok(r.config.includes("num_hidden_layers=12"));
  assert.match(r.summary, /^The released weights show google\/vit-base-patch16-224 has/);
});

test("checkWeights: no official release or a network failure gives ok false with a reason", async () => {
  const { page } = vitPage();
  page.paperLink = classifyLink("1706.03762");
  const none = await page.checkWeights({}, { fetch: stubFetch() });
  assert.equal(none.ok, false);
  assert.match(none.reason, /No public safetensors checkpoint/);
  const down = await page.checkWeights({}, { fetch: async () => { throw new TypeError("Failed to fetch"); } });
  assert.deepEqual(down, { ok: false, reason: "Hugging Face did not answer. Try again later." });
});

test("the site action runs App.page.checkWeights", async () => {
  const defs = [];
  registerActions({ register: (d) => defs.push(d) });
  const d = defs.find((x) => x.name === "check_released_weights");
  App.page.clearPaper();
  const r = await d.execute({});
  assert.equal(r.ok, false);
  assert.match(r.reason, /No paper is loaded/);
});

test("render returns parse_warnings without blocking end_agent_with", () => {
  const page = new DataFlowPage();
  page.loadText(SAMPLE, { source: "sample" });
  const r = page.render({ graph: "Here is the graph:\n```\ntitle T\na: Input [input]\nb: MLP [mlp]\na -> b\n```\nHope this helps." });
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.parse_warnings) && r.parse_warnings.length >= 1 && r.parse_warnings.length <= 5);
  assert.match(r.parse_warnings[0].message, /outside the code fence/);
  assert.ok(r.end_agent_with, "warnings do not stop a clean drawing");
  const clean = page.render({ graph: "title T\na: Input [input]\nb: MLP [mlp]\na -> b" });
  assert.equal(clean.parse_warnings, undefined);
});
