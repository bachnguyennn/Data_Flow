// Node tests for js/weights.js: reading released checkpoints' shapes from Hugging Face
// without downloading weights, and comparing them with a drawn graph.
// Fixtures in tests/fixtures-weights are real config.json files and safetensors headers
// captured on 2026-12-26 (numbered layers folded into one template), plus trimmed
// api/models answers. The fetch below is a stub; nothing here touches the network.
// Run from the repository root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findWeightRepos, readWeightTree, compareWithGraph, checkReleasedWeights, treeOutline, cleanArxivId } from "../js/weights.js";
import { parseDsl } from "../js/graph-model.js";

const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures-weights/${name}`, import.meta.url), "utf8"));
const VIT = fx("vit-base-patch16-224.json");
const BERT = fx("bert-base-uncased.json");
const VIT_TEXT = readFileSync(new URL("../samples/examples/2010.11929.txt", import.meta.url), "utf8");

const DTYPE_BYTES = { F32: 4, F16: 2, BF16: 2, I64: 8 };

/** Expand a folded fixture back into a safetensors header object (with data_offsets). */
function unfold(h) {
  const entries = Object.entries(h.tensors);
  if (h.layers) {
    for (let i = 0; i < h.layers.count; i += 1) {
      for (const [rel, v] of Object.entries(h.layers.tensors)) entries.push([`${h.layers.prefix}${i}.${rel}`, v]);
    }
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const out = { __metadata__: { format: "pt" } };
  let off = 0;
  for (const [name, [dtype, shape]] of entries) {
    const n = shape.reduce((a, b) => a * b, 1) * (DTYPE_BYTES[dtype] || 4);
    out[name] = { dtype, shape, data_offsets: [off, off + n] };
    off += n;
  }
  return { header: out, dataBytes: off };
}

/** A virtual safetensors file: 8-byte length, header JSON; the data part is never materialized. */
function stFile(headerObj, dataBytes) {
  const json = new TextEncoder().encode(JSON.stringify(headerObj));
  const prefix = new Uint8Array(8);
  new DataView(prefix.buffer).setBigUint64(0, BigInt(json.length), true);
  const head = new Uint8Array(8 + json.length);
  head.set(prefix, 0);
  head.set(json, 8);
  return { head, total: head.length + dataBytes, headerLen: json.length };
}

function response(status, body, headers = {}) {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  let cancelled = false;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    body: { cancel: async () => { cancelled = true; } },
    get cancelled() { return cancelled; },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

/**
 * Stub fetch for huggingface.co. ``repos`` maps repo -> {config, files: {name: stFile|json}}.
 * Range requests to .safetensors files answer 206 with only the asked bytes, and only from
 * the header part; asking for data bytes fails the test.
 */
function stubFetch({ repos = {}, models = {}, ignoreRange = false } = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    const range = init.headers?.Range || init.headers?.range || "";
    calls.push({ url, range });
    const u = new URL(url);
    assert.equal(u.origin, "https://huggingface.co", "only huggingface.co is fetched");
    if (u.pathname === "/api/models") {
      const id = (u.searchParams.get("filter") || "").replace(/^arxiv:/, "");
      return response(200, JSON.stringify(models[id] || []));
    }
    const m = /^\/(.+?)\/resolve\/main\/(.+)$/.exec(u.pathname);
    const repo = m && repos[m[1]];
    if (!repo) return response(404, "not found");
    const file = decodeURIComponent(m[2]);
    if (file === "config.json") return repo.config ? response(200, JSON.stringify(repo.config)) : response(404, "");
    const st = repo.files?.[file];
    if (!st) return response(repo.gated ? 401 : 404, "");
    if (!st.head) return response(200, JSON.stringify(st));
    if (ignoreRange) return response(200, st.head);
    const r = /^bytes=(\d+)-(\d+)$/.exec(range);
    assert.ok(r, `safetensors fetched without a byte range: ${url}`);
    const [a, b] = [Number(r[1]), Number(r[2])];
    assert.ok(b < st.head.length, `asked for weight data: bytes ${a}-${b}, header ends at ${st.head.length - 1}`);
    return response(206, st.head.slice(a, b + 1), { "content-range": `bytes ${a}-${b}/${st.total}` });
  };
  f.calls = calls;
  return f;
}

function repoFrom(fixture) {
  const { header, dataBytes } = unfold(fixture.header);
  return { config: fixture.config, files: { "model.safetensors": stFile(header, dataBytes) } };
}

const REPOS = { "google/vit-base-patch16-224": repoFrom(VIT), "google-bert/bert-base-uncased": repoFrom(BERT) };

test("cleanArxivId keeps the id and drops versions and prefixes", () => {
  assert.equal(cleanArxivId("2010.11929v2"), "2010.11929");
  assert.equal(cleanArxivId("arXiv:1810.04805"), "1810.04805");
  assert.equal(cleanArxivId("hep-th/9901001v1"), "hep-th/9901001");
  assert.equal(cleanArxivId("https://evil.example/2010.11929"), null);
  assert.equal(cleanArxivId(""), null);
});

test("findWeightRepos: official releases first, gated and safetensors-less repos dropped, later-paper models marked", async () => {
  const real = fx("models-2010.11929.json");
  // Two synthetic extras next to the captured list: a gated repo and a GGUF-only repo.
  const list = [
    { id: "google/vit-gated-demo", gated: "manual", downloads: 9e9, tags: ["arxiv:2010.11929"], siblings: [{ rfilename: "model.safetensors" }] },
    { id: "someone/vit-gguf", gated: false, downloads: 8e9, tags: ["arxiv:2010.11929"], siblings: [{ rfilename: "vit.gguf" }] },
    ...real,
  ];
  const f = stubFetch({ models: { "2010.11929": list } });
  const got = await findWeightRepos("2010.11929v2", { fetch: f, limit: 10 });
  assert.match(f.calls[0].url, /filter=arxiv:2010\.11929&/);
  assert.equal(got[0].repo, "google/vit-base-patch16-224");
  assert.equal(got[0].relation, "release");
  assert.equal(got[0].hasSafetensors, true);
  assert.ok(!got.some((c) => c.repo === "google/vit-gated-demo" || c.repo === "someone/vit-gguf"));
  const dino = got.find((c) => c.repo === "timm/vit_small_patch14_dinov2.lvd142m");
  assert.equal(dino?.relation, "derivative", "a repo also tagged with a 2023 paper is that paper's model");
  const falcon = got.find((c) => c.repo === "Falconsai/nsfw_image_detection");
  assert.equal(falcon?.relation, "community");
  const ranks = got.map((c) => ({ release: 0, community: 1, derivative: 2 })[c.relation]);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  assert.equal((await findWeightRepos("2010.11929", { fetch: f })).length, 3, "top 3 by default");
  await assert.rejects(findWeightRepos("not an id", { fetch: f }), /not an arXiv id/);
});

test("readWeightTree (ViT-B/16): exact parameter count, layers folded into one x12 node, header bytes only", async () => {
  const f = stubFetch({ repos: REPOS });
  const r = await readWeightTree("google/vit-base-patch16-224", { fetch: f });
  assert.equal(r.tensors, 200);
  assert.equal(r.params, 86567656);
  assert.equal(r.params_complete, true);
  assert.deepEqual(r.config.hidden_size, 768);
  assert.equal(r.config.num_hidden_layers, 12);
  assert.equal(r.config.patch_size, 16);
  const vit = r.tree.children.find((c) => c.name === "vit");
  const block = vit.children.find((c) => c.repeat);
  assert.equal(block.name, "encoder.layer.0..11");
  assert.equal(block.path, "vit.encoder.layer.0..11");
  assert.equal(block.repeat, 12);
  assert.equal(block.params_each, 7087872);
  assert.equal(block.params, 12 * 7087872);
  assert.deepEqual(block.children.map((c) => c.name).sort(), ["attention", "intermediate.dense", "layernorm_after", "layernorm_before", "output.dense"]);
  const emb = vit.children.find((c) => c.name === "embeddings");
  assert.deepEqual(emb.loose, ["cls_token [1,1,768]", "position_embeddings [1,197,768]"]);
  // Two Range requests to the weights file: the 8-byte length, then exactly the header.
  const st = f.calls.filter((c) => c.url.endsWith("model.safetensors"));
  assert.deepEqual(st.map((c) => c.range), ["bytes=0-7", `bytes=8-${8 + REPOS["google/vit-base-patch16-224"].files["model.safetensors"].headerLen - 1}`]);
  assert.ok(r.bytes < 40_000, `read ${r.bytes} bytes`);
  assert.deepEqual(r.source.headers, ["https://huggingface.co/google/vit-base-patch16-224/resolve/main/model.safetensors"]);
  const outline = treeOutline(r);
  assert.match(outline, /86\.6M parameters in 200 tensors/);
  assert.match(outline, /encoder\.layer\.0\.\.11 x12 \(7\.1M each\)/);
});

test("readWeightTree refuses a header above maxBytes before fetching it", async () => {
  const f = stubFetch({ repos: REPOS });
  await assert.rejects(readWeightTree("google/vit-base-patch16-224", { fetch: f, maxBytes: 1000 }), /above the 1000-byte limit/);
  assert.equal(f.calls.filter((c) => c.range && c.range !== "bytes=0-7").length, 0);
});

test("readWeightTree stops when a server ignores the byte range (would send the whole file)", async () => {
  const f = stubFetch({ repos: REPOS, ignoreRange: true });
  await assert.rejects(readWeightTree("google/vit-base-patch16-224", { fetch: f }), /ignored the byte range/);
});

test("readWeightTree rejects odd repo ids and reports gated repos", async () => {
  const f = stubFetch({ repos: { "org/locked": { gated: true, files: {} } } });
  await assert.rejects(readWeightTree("../../etc", { fetch: f }), /not a Hugging Face repo id/);
  await assert.rejects(readWeightTree("org/locked", { fetch: f }), /gated or private/);
});

test("sharded checkpoints: index.json, one header per shard, capped by maxShards; buffers left out", async () => {
  // Synthetic two-shard model in the GPT-2 naming, with a causal-mask buffer and int position ids.
  const t = (dtype, shape) => [dtype, shape];
  const shard1 = unfold({ tensors: { "wte.weight": t("F16", [100, 8]), "wpe.weight": t("F16", [16, 8]), "position_ids": t("I64", [1, 16]) }, layers: { prefix: "h.", count: 2, tensors: { "attn.c_attn.weight": t("F16", [8, 24]), "attn.bias": t("F16", [1, 1, 16, 16]), "mlp.c_fc.weight": t("F16", [8, 32]), "ln_1.weight": t("F16", [8]) } } });
  const shard2 = unfold({ tensors: { "ln_f.weight": t("F16", [8]), "lm_head.weight": t("F16", [100, 8]) } });
  const weightMap = {};
  for (const k of Object.keys(shard1.header)) if (k !== "__metadata__") weightMap[k] = "model-00001-of-00002.safetensors";
  for (const k of Object.keys(shard2.header)) if (k !== "__metadata__") weightMap[k] = "model-00002-of-00002.safetensors";
  const repo = {
    config: { model_type: "gpt2", n_layer: 2, n_embd: 8 },
    files: {
      "model.safetensors.index.json": { metadata: { total_size: 1 }, weight_map: weightMap },
      "model-00001-of-00002.safetensors": stFile(shard1.header, shard1.dataBytes),
      "model-00002-of-00002.safetensors": stFile(shard2.header, shard2.dataBytes),
    },
  };
  const f = stubFetch({ repos: { "demo/tiny-gpt": repo } });
  const r = await readWeightTree("demo/tiny-gpt", { fetch: f });
  assert.equal(r.shards, 2);
  assert.equal(r.buffers, 3, "position_ids and two attn.bias masks");
  assert.equal(r.params, 800 + 128 + 2 * (192 + 256 + 8) + 8 + 800);
  assert.equal(r.tree.children.find((c) => c.repeat).name, "h.0..1");
  assert.equal(r.source.headers.length, 2);
  const capped = await readWeightTree("demo/tiny-gpt", { fetch: stubFetch({ repos: { "demo/tiny-gpt": repo } }), maxShards: 1 });
  assert.equal(capped.params_complete, false);
  assert.ok(capped.tree.children.some((c) => c.name === "lm_head"), "names from the unread shard still appear");
});

test("compareWithGraph (ViT sample vs google/vit-base-patch16-224): clear matches, block count the graph left out", async () => {
  const r = await readWeightTree("google/vit-base-patch16-224", { fetch: stubFetch({ repos: REPOS }) });
  const { graph } = parseDsl(VIT_TEXT);
  const c = compareWithGraph(r, graph);
  const pairs = Object.fromEntries(c.matches.map((m) => [m.nodeId, m.module]));
  assert.deepEqual(pairs, {
    encoder: "vit.encoder.layer.0..11",
    msa: "vit.encoder.layer.0..11.attention",
    mlp: "vit.encoder.layer.0..11.intermediate.dense",
    ln1: "vit.encoder.layer.0..11.layernorm_before",
    ln2: "vit.encoder.layer.0..11.layernorm_after",
    patch_emb: "vit.embeddings.patch_embeddings.projection",
    pos: "vit.embeddings.position_embeddings",
    cls: "vit.embeddings.cls_token",
    lin_head: "classifier",
    proj: "vit.encoder.layer.0..11.attention.output.dense",
  });
  for (const m of c.matches) assert.match(m.why, /^the released weights /);
  assert.deepEqual(c.repeats_missing, [{ nodeId: "encoder", weightsRepeat: 12, module: "vit.encoder.layer.0..11" }]);
  assert.deepEqual(c.repeats_differ, []);
  assert.deepEqual(c.unmatched_nodes, ["mlp_head"], "the released checkpoint is fine-tuned: one linear head, no pre-training MLP head");
  assert.deepEqual(c.unmatched_modules, ["vit.layernorm"]);
  const img = c.config_facts.find((x) => x.key === "image_size");
  assert.deepEqual(img.graph, { nodeId: "resize", value: 224, text: "resolution=224", agrees: true });
  assert.equal(c.config_facts.find((x) => x.key === "num_hidden_layers").text, "the released weights show num_hidden_layers = 12 (layers)");
  assert.ok(!c.config_facts.some((x) => x.graph && !x.graph.agrees));
});

const BERT_DSL = `title BERT
emb: Embeddings [group]
 tok: Token embeddings [embedding] {vocab=30522}
 seg: Segment embeddings [embedding]
 posE: Position embeddings [positional]
 emb_ln: LayerNorm [norm]
enc: Transformer encoder layer [group] x12 {L=12, H=768, A=12}
 mha: Multi-head self-attention [attention] {heads=12}
 ln1: Add & LayerNorm [residual]
 ffn: Feed-forward [mlp] {d_ff=3072}
 ln2: Add & LayerNorm [residual]
pool: Pooler on [CLS] [pooling]
mlm: Masked LM head [linear]
nsp: Next sentence prediction head [linear]
tok -> mha
mha -> ln1 -> ffn -> ln2 -> pool
ln2 -> mlm
pool -> nsp`;

test("compareWithGraph (BERT): every architectural node found; repeats and numbers checked", async () => {
  const r = await readWeightTree("google-bert/bert-base-uncased", { fetch: stubFetch({ repos: REPOS }) });
  assert.equal(r.params, 110106428);
  const c = compareWithGraph(r, parseDsl(BERT_DSL).graph);
  const pairs = Object.fromEntries(c.matches.map((m) => [m.nodeId, m.module]));
  assert.equal(pairs.enc, "bert.encoder.layer.0..11");
  assert.equal(pairs.mha, "bert.encoder.layer.0..11.attention");
  assert.equal(pairs.ffn, "bert.encoder.layer.0..11.intermediate.dense");
  assert.equal(pairs.ln1, "bert.encoder.layer.0..11.attention.output.LayerNorm");
  assert.equal(pairs.ln2, "bert.encoder.layer.0..11.output.LayerNorm");
  assert.equal(pairs.tok, "bert.embeddings.word_embeddings");
  assert.equal(pairs.seg, "bert.embeddings.token_type_embeddings");
  assert.equal(pairs.posE, "bert.embeddings.position_embeddings");
  assert.equal(pairs.emb_ln, "bert.embeddings.LayerNorm");
  assert.equal(pairs.pool, "bert.pooler.dense");
  assert.equal(pairs.mlm, "cls.predictions");
  assert.equal(pairs.nsp, "cls.seq_relationship");
  assert.deepEqual(c.unmatched_nodes, []);
  assert.deepEqual(c.repeats_agree, [{ nodeId: "enc", repeat: 12, module: "bert.encoder.layer.0..11" }]);
  for (const key of ["num_attention_heads", "intermediate_size", "num_hidden_layers", "vocab_size"]) {
    assert.equal(c.config_facts.find((x) => x.key === key).graph?.agrees, true, key);
  }
  // A graph with other numbers: the difference is reported, never "fixed".
  const off = compareWithGraph(r, parseDsl(BERT_DSL.replace("x12 {L=12", "x24 {L=24").replace("vocab=30522", "vocab=32000")).graph);
  assert.deepEqual(off.repeats_differ, [{ nodeId: "enc", graphRepeat: 24, weightsRepeat: 12, module: "bert.encoder.layer.0..11" }]);
  assert.deepEqual(off.config_facts.find((x) => x.key === "vocab_size").graph, { nodeId: "tok", value: 32000, text: "vocab=32000", agrees: false });
});

test("compareWithGraph stays quiet when the evidence is not clear", async () => {
  const r = await readWeightTree("google-bert/bert-base-uncased", { fetch: stubFetch({ repos: REPOS }) });
  // Two attention nodes in the block but one attention module per layer: no attention match.
  const two = parseDsl(`enc: Encoder layer [group] x12
 a1: Local attention [attention]
 a2: Global attention [attention]
 ff: FFN [mlp]`).graph;
  const c = compareWithGraph(r, two);
  assert.ok(!c.matches.some((m) => m.nodeId === "a1" || m.nodeId === "a2"));
  assert.deepEqual(c.unmatched_nodes.sort(), ["a1", "a2"]);
  // Two embedding nodes with no telling words, three embedding tables: no guess.
  const vague = parseDsl(`e1: Embedding A [embedding]
e2: Embedding B [embedding]`).graph;
  assert.deepEqual(compareWithGraph(r, vague).matches, []);
  // Nothing architectural at all.
  const none = compareWithGraph(r, parseDsl("d: Data [data]\nl: Loss [loss]\nd -> l").graph);
  assert.deepEqual(none.matches, []);
  assert.deepEqual(none.unmatched_nodes, []);
});

test("checkReleasedWeights: compares only an official release; otherwise reads no weights file", async () => {
  const f = stubFetch({ repos: REPOS, models: { "2010.11929": fx("models-2010.11929.json") } });
  const ok = await checkReleasedWeights("2010.11929", parseDsl(VIT_TEXT).graph, { fetch: f });
  assert.equal(ok.ok, true);
  assert.equal(ok.repo, "google/vit-base-patch16-224");
  assert.ok(ok.comparison.matches.length >= 8);
  assert.match(ok.outline, /^google\/vit-base-patch16-224: 86\.6M parameters/);
  const derivOnly = [{ id: "nvidia/canary-1b-v2", gated: false, downloads: 1, tags: ["arxiv:1706.03762", "arxiv:2509.14128"], siblings: [{ rfilename: "model.safetensors" }] }];
  const g = stubFetch({ models: { "1706.03762": derivOnly } });
  const no = await checkReleasedWeights("1706.03762", null, { fetch: g });
  assert.equal(no.ok, false);
  assert.match(no.reason, /later models/);
  assert.equal(no.candidates[0].relation, "derivative");
  assert.equal(g.calls.filter((c) => c.url.includes("/resolve/")).length, 0);
});
