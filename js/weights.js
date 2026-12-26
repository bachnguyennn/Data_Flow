// weights.js — check a drawn graph against a paper's released weights on Hugging Face.
// Reads only the safetensors JSON header (names, dtypes, shapes) with HTTP Range requests,
// never the weight data, plus config.json. Pure functions apart from the injected fetch,
// so Node tests can run them with a stub.

const HF = "https://huggingface.co";
const NEW_ID = /^(\d{4})\.(\d{4,5})(v\d+)?$/;
const OLD_ID = /^[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(v\d+)?$/;
const REPO_RE = /^[A-Za-z0-9][\w.-]{0,95}(\/[A-Za-z0-9][\w.-]{0,95})?$/;
const SHARD_RE = /^[\w.-]+\.safetensors$/;

/** Orgs whose checkpoints are usually the paper authors' own release. */
export const OFFICIAL_ORGS = [
  "google", "google-bert", "google-t5", "google-research", "deepmind", "facebook", "facebookresearch",
  "meta-llama", "openai", "openai-community", "microsoft", "nvidia", "allenai", "apple", "amazon",
  "salesforce", "baidu", "alibaba-nlp", "qwen", "deepseek-ai", "mistralai", "eleutherai", "bigscience",
  "stabilityai", "huggingface", "huggingfacetb", "ibm", "ibm-granite", "tiiuae", "01-ai", "thudm",
  "laion", "mosaicml", "cohereforai", "intel", "sentence-transformers", "distilbert", "fairseq",
];

/** config.json keys worth reporting (others are training or tokenizer details). */
const CONFIG_KEYS = [
  "model_type", "architectures", "hidden_size", "num_hidden_layers", "num_attention_heads", "num_key_value_heads",
  "intermediate_size", "hidden_act", "patch_size", "image_size", "num_channels", "vocab_size",
  "max_position_embeddings", "type_vocab_size", "layer_norm_eps", "rms_norm_eps", "d_model", "d_ff", "d_kv",
  "num_layers", "num_decoder_layers", "num_heads", "feed_forward_proj", "n_layer", "n_head", "n_embd", "n_inner",
  "n_positions", "encoder_layers", "decoder_layers", "encoder_attention_heads", "decoder_attention_heads",
  "encoder_ffn_dim", "decoder_ffn_dim", "rope_theta", "torch_dtype", "tie_word_embeddings", "qkv_bias",
];

const DTYPE_BYTES = { F64: 8, I64: 8, U64: 8, F32: 4, I32: 4, U32: 4, F16: 2, BF16: 2, I16: 2, U16: 2, I8: 1, U8: 1, BOOL: 1, F8_E4M3: 1, F8_E5M2: 1 };

function fetchOf(opts) {
  const f = (opts && opts.fetch) || globalThis.fetch;
  if (typeof f !== "function") throw new Error("no fetch available");
  return f;
}

/** Strip a version and an "arXiv:" prefix; null when the text is not an arXiv id. */
export function cleanArxivId(id) {
  const s = String(id || "").trim().replace(/^arxiv:\s*/i, "");
  if (NEW_ID.test(s)) return s.replace(/v\d+$/, "");
  if (OLD_ID.test(s)) return s.replace(/v\d+$/, "");
  return null;
}

/** YYMM of a new-style arXiv id as a number, or 0 for old-style ids. */
function arxivMonth(id) {
  const m = NEW_ID.exec(id);
  return m ? Number(m[1]) : 0;
}

async function getJson(f, url, counter, maxBytes = 2_000_000) {
  const res = await f(url, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!res.ok) {
    const err = new Error(`${url} answered ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const buf = await res.arrayBuffer();
  if (counter) counter.bytes += buf.byteLength;
  if (buf.byteLength > maxBytes) throw new Error(`${url} is larger than ${maxBytes} bytes`);
  return JSON.parse(new TextDecoder().decode(buf));
}

/**
 * Find checkpoints on Hugging Face tagged with an arXiv paper.
 *
 * A tag only says a model card cites the paper, so each result carries ``relation``:
 * "release" (an official org, and no tag of a later paper), "community" (no later-paper
 * tag, other owner: often a fine-tune) or "derivative" (also tagged with a later paper,
 * so most likely that later paper's model). Gated repos and repos without root-level
 * safetensors are dropped.
 *
 * :param arxivId: "2010.11929", "2010.11929v2" or "arXiv:2010.11929".
 * :return: up to ``limit`` (default 3) [{repo, downloads, gated, hasSafetensors, hasIndex, relation, arxiv_tags}]
 */
export async function findWeightRepos(arxivId, opts = {}) {
  const id = cleanArxivId(arxivId);
  if (!id) throw new Error(`"${arxivId}" is not an arXiv id`);
  const f = fetchOf(opts);
  const limit = opts.limit ?? 3;
  const url = `${HF}/api/models?filter=arxiv:${encodeURIComponent(id)}&sort=downloads&direction=-1&limit=30` +
    "&expand%5B%5D=gated&expand%5B%5D=downloads&expand%5B%5D=tags&expand%5B%5D=siblings";
  const list = await getJson(f, url, opts.counter);
  if (!Array.isArray(list)) return [];
  const month = arxivMonth(id);
  const rank = { release: 0, community: 1, derivative: 2 };
  const out = [];
  for (const m of list) {
    const repo = String(m.id || m.modelId || "");
    if (!REPO_RE.test(repo)) continue;
    const files = (m.siblings || []).map((s) => String(s.rfilename || ""));
    const hasSingle = files.includes("model.safetensors");
    const hasIndex = files.includes("model.safetensors.index.json");
    const gated = Boolean(m.gated);
    const tags = (m.tags || []).filter((t) => /^arxiv:/i.test(t)).map((t) => t.slice(6));
    const later = month > 0 && tags.some((t) => t !== id && arxivMonth(t) > month);
    const org = repo.includes("/") ? repo.split("/")[0].toLowerCase() : "";
    const relation = later ? "derivative" : (OFFICIAL_ORGS.includes(org) || !org) ? "release" : "community";
    const entry = { repo, downloads: Number(m.downloads) || 0, gated, hasSafetensors: hasSingle || hasIndex, hasIndex, relation, arxiv_tags: tags.length };
    if (gated || !entry.hasSafetensors) continue;
    out.push(entry);
  }
  out.sort((a, b) => rank[a.relation] - rank[b.relation] || b.downloads - a.downloads);
  return out.slice(0, limit);
}

/** Read bytes [start, end] of a file with a Range request; refuse a 200 (whole file). */
async function getRange(f, url, start, end, counter) {
  const res = await f(url, { headers: { Range: `bytes=${start}-${end}` }, credentials: "omit", referrerPolicy: "no-referrer" });
  if (res.status !== 206) {
    try { await res.body?.cancel(); } catch { /* already closed */ }
    const err = new Error(res.status === 200 ? `${url} ignored the byte range; stopped so the weights are not downloaded` : `${url} answered ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const want = end - start + 1;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (counter) counter.bytes += buf.byteLength;
  if (buf.byteLength > want) throw new Error(`${url} sent more than the requested range`);
  const total = Number(String(res.headers?.get?.("content-range") || "").split("/")[1]) || 0;
  return { buf, total };
}

/** Read one safetensors header: 8-byte little-endian length, then that many bytes of JSON. */
export async function readSafetensorsHeader(url, opts = {}) {
  const f = fetchOf(opts);
  const maxBytes = opts.maxBytes ?? 2_000_000;
  const head = await getRange(f, url, 0, 7, opts.counter);
  if (head.buf.byteLength !== 8) throw new Error(`${url}: short safetensors prefix`);
  const n = Number(new DataView(head.buf.buffer, head.buf.byteOffset, 8).getBigUint64(0, true));
  if (!(n > 1)) throw new Error(`${url}: not a safetensors file`);
  if (n > maxBytes) throw new Error(`${url}: header is ${n} bytes, above the ${maxBytes}-byte limit`);
  if (head.total && n + 8 > head.total) throw new Error(`${url}: header length exceeds the file`);
  const body = await getRange(f, url, 8, 8 + n - 1, opts.counter);
  if (body.buf.byteLength !== n) throw new Error(`${url}: header cut short`);
  const json = JSON.parse(new TextDecoder().decode(body.buf));
  if (!json || typeof json !== "object") throw new Error(`${url}: header is not a JSON object`);
  return { header: json, headerBytes: n, fileBytes: head.total || 0 };
}

function pickConfig(cfg) {
  if (!cfg || typeof cfg !== "object") return null;
  const out = {};
  for (const k of CONFIG_KEYS) if (cfg[k] !== undefined && cfg[k] !== null) out[k] = cfg[k];
  if (cfg.id2label && typeof cfg.id2label === "object") out.num_labels = Object.keys(cfg.id2label).length;
  for (const sub of ["text_config", "vision_config", "encoder", "decoder"]) {
    if (cfg[sub] && typeof cfg[sub] === "object") {
      const inner = {};
      for (const k of CONFIG_KEYS) if (cfg[sub][k] !== undefined && cfg[sub][k] !== null) inner[k] = cfg[sub][k];
      if (Object.keys(inner).length) out[sub] = inner;
    }
  }
  return out;
}

const numel = (shape) => shape.reduce((a, b) => a * b, 1);

/**
 * Stored tensors that are not learned weights: integer index buffers (position_ids) and
 * causal-mask buffers saved as a rank-3+ "bias" (GPT-2's attn.bias) or "masked_bias".
 */
function isBuffer(name, dtype, shape) {
  if (/^(I|U)\d+$|^BOOL$/.test(dtype)) return true;
  const last = name.split(".").pop();
  if (last === "masked_bias") return true;
  return last === "bias" && shape.length >= 3 && shape.slice(0, -2).every((d) => d === 1);
}

/** Build a trie of tensor names split on dots. */
function buildTrie(tensors) {
  const root = { kids: new Map(), tensor: null };
  for (const t of tensors) {
    let node = root;
    for (const seg of t.name.split(".")) {
      if (!node.kids.has(seg)) node.kids.set(seg, { kids: new Map(), tensor: null });
      node = node.kids.get(seg);
    }
    node.tensor = t;
  }
  return root;
}

/** Every tensor under a trie node as "relative.name:shape". */
function signature(node, prefix = "", out = []) {
  if (node.tensor) out.push(`${prefix}:${node.tensor.shape.join("x")}`);
  for (const [seg, kid] of node.kids) signature(kid, prefix ? `${prefix}.${seg}` : seg, out);
  return out;
}

function trieParams(node) {
  let p = node.tensor ? node.tensor.n : 0;
  for (const kid of node.kids.values()) p += trieParams(kid);
  return p;
}

function trieTensors(node, prefix = "", out = []) {
  if (node.tensor) out.push({ rel: prefix, t: node.tensor });
  for (const [seg, kid] of node.kids) trieTensors(kid, prefix ? `${prefix}.${seg}` : seg, out);
  return out;
}

function jaccard(a, b) {
  const A = new Set(a.map((s) => s.split(":")[0]));
  const B = new Set(b.map((s) => s.split(":")[0]));
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter || 1);
}

const STD_TENSOR = /^(weight|bias|gamma|beta|running_mean|running_var|num_batches_tracked|scale|g|b|w)$/;
/** The shape that best describes a module: its weight, else its first tensor. */
const mainShape = (m) => (m.shapes || []).find((s) => /(^|\.)weight /.test(s)) || (m.shapes || [])[0] || "";
const fmtShape = (rel, t) => `${rel} [${t.shape.join(",")}]`;

/** Turn a trie node into the module tree; collapses numbered copies into one node with repeat. */
function toModule(node, name, path) {
  const mod = { name, path, params: trieParams(node), children: [] };
  const direct = [];
  const numeric = [];
  const named = [];
  for (const [seg, kid] of node.kids) {
    if (kid.tensor && kid.kids.size === 0) direct.push({ rel: seg, t: kid.tensor });
    else if (/^\d+$/.test(seg)) numeric.push([seg, kid]);
    else named.push([seg, kid]);
  }
  if (numeric.length >= 2) {
    const sigs = numeric.map(([, kid]) => signature(kid));
    const counts = new Map();
    sigs.forEach((s) => { const k = s.join("|"); counts.set(k, (counts.get(k) || 0) + 1); });
    const modeKey = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const modeIdx = sigs.findIndex((s) => s.join("|") === modeKey);
    const similar = sigs.every((s) => jaccard(s, sigs[modeIdx]) >= 0.75);
    if (similar) {
      const idx = numeric.map(([seg]) => Number(seg)).sort((a, b) => a - b);
      const label = `${idx[0]}..${idx[idx.length - 1]}`;
      const rep = toModule(numeric[modeIdx][1], label, path ? `${path}.${label}` : label);
      rep.repeat = numeric.length;
      rep.params_each = rep.params;
      rep.params = numeric.reduce((s, [, kid]) => s + trieParams(kid), 0);
      const modeSet = new Set(sigs[modeIdx].map((s) => s.split(":")[0]));
      const differs = [];
      numeric.forEach(([seg], i) => {
        if (sigs[i].join("|") === modeKey) return;
        const extra = sigs[i].map((s) => s.split(":")[0]).filter((x) => !modeSet.has(x));
        const own = new Set(sigs[i].map((s) => s.split(":")[0]));
        const missing = [...modeSet].filter((x) => !own.has(x));
        const bits = [...extra.map((x) => `+${x}`), ...missing.map((x) => `-${x}`)];
        differs.push(`${seg}: ${bits.length ? bits.slice(0, 3).join(", ") : "other shapes"}`);
      });
      if (differs.length) rep.differs = differs.slice(0, 4);
      mod.children.push(rep);
    } else {
      named.unshift(...numeric);
    }
  } else {
    named.unshift(...numeric);
  }
  for (const [seg, kid] of named) {
    mod.children.push(toModule(kid, seg, path ? `${path}.${seg}` : seg));
  }
  // Leaf tensors stored at a node that also has children (rare) still count as direct.
  if (node.tensor && node.kids.size) direct.push({ rel: "", t: node.tensor });
  const reps = direct.length ? direct : trieTensors(node).slice(0, 3);
  mod.shapes = reps.slice(0, 4).map(({ rel, t }) => fmtShape(rel, t));
  if (direct.length) mod.tensors = direct.length;
  // Free-standing parameters (cls_token, position_embeddings) get listed by name.
  const loose = direct.filter(({ rel }) => rel && !STD_TENSOR.test(rel));
  if (loose.length && (named.length || numeric.length || loose.length < direct.length)) mod.loose = loose.slice(0, 8).map(({ rel, t }) => fmtShape(rel, t));
  // A module with no tensors of its own and one child becomes "parent.child".
  if (!direct.length && mod.children.length === 1 && name !== "") {
    const only = mod.children[0];
    return { ...only, name: `${name}.${only.name}` };
  }
  if (!mod.children.length) delete mod.children;
  return mod;
}

/**
 * Read a Hugging Face repo's module tree and shapes without downloading weights.
 *
 * :param repo: "google/vit-base-patch16-224".
 * :param opts: {fetch, maxBytes = 2_000_000 (per header), maxShards = 6, revision = "main"}
 * :return: {repo, config, tensors, params, params_complete, shards, buffers, dtypes, tree, source, bytes}
 * (buffers: stored non-weights left out of params, e.g. position_ids or a causal mask)
 */
export async function readWeightTree(repo, opts = {}) {
  if (!REPO_RE.test(String(repo || ""))) throw new Error(`"${repo}" is not a Hugging Face repo id`);
  const f = fetchOf(opts);
  const maxBytes = opts.maxBytes ?? 2_000_000;
  const maxShards = opts.maxShards ?? 6;
  const rev = encodeURIComponent(opts.revision || "main");
  const base = `${HF}/${repo}/resolve/${rev}`;
  const counter = { bytes: 0 };
  const source = { page: `${HF}/${repo}`, config: `${base}/config.json`, headers: [] };
  let config = null;
  try {
    config = pickConfig(await getJson(f, source.config, counter, 300_000));
  } catch {
    config = null;
  }
  const raw = [];
  let paramsComplete = true;
  let shardCount = 1;
  let single = null;
  try {
    single = await readSafetensorsHeader(`${base}/model.safetensors`, { fetch: f, maxBytes, counter });
    source.headers.push(`${base}/model.safetensors`);
  } catch (e) {
    if (e.status !== 404 && e.status !== 403 && e.status !== 401) throw e;
  }
  if (single) {
    raw.push(single.header);
  } else {
    source.index = `${base}/model.safetensors.index.json`;
    let index;
    try {
      index = await getJson(f, source.index, counter, maxBytes);
    } catch (e) {
      throw new Error(e.status === 401 || e.status === 403 ? `${repo} is gated or private` : `${repo} has no model.safetensors or model.safetensors.index.json`);
    }
    const map = (index && index.weight_map) || {};
    const shards = [...new Set(Object.values(map))].filter((s) => SHARD_RE.test(String(s)));
    shardCount = shards.length;
    for (const shard of shards.slice(0, maxShards)) {
      const url = `${base}/${encodeURIComponent(shard)}`;
      const got = await readSafetensorsHeader(url, { fetch: f, maxBytes, counter });
      raw.push(got.header);
      source.headers.push(url);
    }
    if (shards.length > maxShards) {
      paramsComplete = false;
      // Names of tensors in unread shards are known; shapes are not.
      const seen = new Set(raw.flatMap((h) => Object.keys(h)));
      const rest = {};
      for (const name of Object.keys(map)) if (!seen.has(name)) rest[name] = { dtype: "?", shape: [] };
      raw.push(rest);
    }
  }
  const tensors = [];
  const dtypes = {};
  let buffers = 0;
  for (const header of raw) {
    for (const [name, v] of Object.entries(header)) {
      if (name === "__metadata__" || !v || !Array.isArray(v.shape)) continue;
      const shape = v.shape.map(Number);
      if (isBuffer(name, String(v.dtype), shape)) {
        buffers += 1;
        continue;
      }
      const n = v.dtype === "?" ? 0 : numel(shape);
      tensors.push({ name, dtype: String(v.dtype), shape, n });
      if (v.dtype !== "?") dtypes[v.dtype] = (dtypes[v.dtype] || 0) + 1;
    }
  }
  if (!tensors.length) throw new Error(`${repo}: the safetensors header lists no tensors`);
  tensors.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const tree = toModule(buildTrie(tensors), "", "");
  return {
    repo,
    config,
    tensors: tensors.length,
    params: tensors.reduce((s, t) => s + t.n, 0),
    params_complete: paramsComplete,
    shards: shardCount,
    buffers,
    dtypes,
    tree,
    source,
    bytes: counter.bytes,
  };
}

/** Compact parameter count: 86.6M, 1.2B, 590K. */
export function fmtParams(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K`;
  return String(n);
}

/** The module tree as short indented lines, for the inspector or an agent's context. */
export function treeOutline(result, { maxLines = 40, maxDepth = 4 } = {}) {
  const lines = [`${result.repo}: ${fmtParams(result.params)} parameters in ${result.tensors} tensors${result.params_complete ? "" : " (some shards not read)"}`];
  const walk = (m, depth) => {
    if (lines.length >= maxLines || depth > maxDepth) return;
    if (m.name) {
      const rep = m.repeat ? ` x${m.repeat} (${fmtParams(m.params_each)} each)` : ` ${fmtParams(m.params)}`;
      const shape = !m.children && m.shapes?.length ? `  ${m.shapes.slice(0, 2).join("; ")}` : "";
      lines.push(`${"  ".repeat(depth - 1)}${m.name}${rep}${shape}`);
    }
    for (const c of m.children || []) walk(c, depth + 1);
  };
  walk(result.tree, 0);
  if (lines.length >= maxLines) lines.push("…");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Comparison with a drawn graph.

const SEG_RULES = [
  ["norm", /norm|^ln(_?\d+|_f)?$|^bn\d*$/i],
  ["attention", /^(self_?attn|attention|attn|self_?attention|selfattention|encdecattention|cross_?attn|cross_?attention|crossattention|encoder_attn|mha|msa)$/i],
  ["mlp", /^(mlp|ffn|feed_?forward|intermediate|densereludense|ff)$/i],
  ["embed", /embed|^wte$|^wpe$|^cls_token$|^mask_token$|^shared$|^pos_embed$|^dist_token$/i],
  ["head", /^(classifier|lm_head|head|heads|pooler|cls|predictions|seq_relationship|qa_outputs|score)$/i],
  ["conv", /^(conv\d*|downsample|stem)$/i],
];

/** Category of a module from its own (possibly "a.b" collapsed) name, last word first. */
function moduleCategory(m) {
  const segs = m.name.replace(/\d+\.\.\d+/g, "").split(".").filter((s) => s && !/^\d+$/.test(s)).reverse();
  for (const seg of segs) for (const [cat, re] of SEG_RULES) if (re.test(seg)) return cat;
  if (!m.children && m.shapes?.some((s) => /\[\d+,\d+,\d+,\d+\]$/.test(s))) return "conv";
  return "";
}

function moduleSubtype(m, cat) {
  const p = m.path.toLowerCase();
  if (cat === "embed") {
    if (/patch/.test(p)) return "patch";
    if (/position|pos_embed|wpe/.test(p)) return "position";
    if (/cls_token/.test(p)) return "class";
    if (/token_type|segment/.test(p)) return "segment";
    if (/word|wte|embed_tokens|shared|token_embed/.test(p)) return "token";
  }
  if (cat === "attention") {
    if (/encdec|cross|encoder_attn/.test(p)) return "cross";
  }
  if (cat === "head") {
    if (/pooler/.test(p)) return "pooler";
    if (/seq_relationship/.test(p)) return "nsp";
    if (/predictions|lm_head/.test(p)) return "lm";
  }
  return "";
}

function nodeText(n) {
  return `${n.id} ${n.label || ""}`.toLowerCase();
}

function nodeCategory(n) {
  const k = String(n.kind || "").toLowerCase();
  const t = nodeText(n);
  if (k === "group") return /attention|\bmsa\b|\bmha\b/.test(t) && !/\b(layer|block|encoder|decoder)\b/.test(t) ? "attention" : "";
  if (["data", "input", "preprocess", "augmentation", "loss", "optimizer", "metric", "sampling", "dropout", "activation", "tokenizer"].includes(k)) return "";
  if (/\bhead\b|classifier|lm head|prediction head/.test(t) && ["linear", "mlp", "output", "pooling", "block", "other"].includes(k)) return "head";
  if (k === "pooling") return /pooler/.test(t) ? "head" : "";
  if (k === "embedding" || k === "positional" || (/embedding|class token|\[class\]|\[cls\] token/.test(t) && k !== "norm")) return "embed";
  if (k === "norm" || /layer ?norm|batch ?norm|rms ?norm/.test(t)) return "norm";
  if (k === "attention" || (["linear", "block", "other"].includes(k) && /attention|\bmsa\b|\bmha\b/.test(t))) return "attention";
  if (k === "mlp" || /feed-?forward|\bffn\b|\bmlp\b/.test(t)) return "mlp";
  if (k === "conv") return "conv";
  return "";
}

function nodeSubtype(n, cat) {
  const t = nodeText(n);
  if (cat === "embed") {
    if (/patch/.test(t)) return "patch";
    if (/position|positional/.test(t)) return "position";
    if (/class token|\[class\]|\[cls\]|cls token/.test(t)) return "class";
    if (/segment|token type/.test(t)) return "segment";
    if (/word|token|input embedding|output embedding/.test(t)) return "token";
  }
  if (cat === "attention" && /cross|encoder-decoder|enc-dec|encoder–decoder/.test(t)) return "cross";
  if (cat === "head") {
    if (/pool/.test(t)) return "pooler";
    if (/next sentence|\bnsp\b/.test(t)) return "nsp";
    if (/masked|\bmlm\b|lm head|language model/.test(t)) return "lm";
  }
  return "";
}

function flattenModules(tree) {
  const out = [];
  const walk = (m, block, depth) => {
    const b = m.repeat ? m : block;
    if (m.name) out.push({ m, block: b, depth, isBlock: Boolean(m.repeat) });
    for (const s of m.loose || []) {
      const [rel, dims] = s.split(" ");
      const shape = dims.slice(1, -1).split(",").map(Number);
      const name = rel;
      out.push({ m: { name, path: m.path ? `${m.path}.${name}` : name, params: numel(shape), shapes: [s], tensors: 1, loose: true }, block: b, depth: depth + 1, isBlock: false });
    }
    for (const c of m.children || []) walk(c, b, depth + 1);
  };
  walk(tree, null, 0);
  return out;
}

/** Topmost modules of a category: skip any whose ancestor path already has that category. */
function topmost(items) {
  const keep = [];
  for (const it of items) if (!keep.some((k) => it.m.path.startsWith(`${k.m.path}.`))) keep.push(it);
  return keep;
}

/** Innermost modules: skip any container that holds another of the same category. */
function bottommost(items) {
  return items.filter((it) => !items.some((o) => o !== it && o.m.path.startsWith(`${it.m.path}.`)));
}

/** Words in a node's enclosing groups that also name parts of a checkpoint. */
const CONTEXT = [["embed", /embed/], ["head", /\bhead|classif/], ["pool", /pool/], ["encoder", /encoder/], ["decoder", /decoder/], ["vision", /vision|image|visual/], ["text", /\btext/]];

/** A norm module's position in its block: 0 = before/first, 1 = after/second, null = unclear. */
function normRank(m, blockPath) {
  const rel = m.path.slice(blockPath.length + 1).toLowerCase();
  const lead = /^(\d+)\./.exec(rel);
  if (lead) return Number(lead[1]);
  if (/before|input_layernorm|(^|\.)ln_?1$|norm1$|^0\./.test(rel) || /attention\./.test(rel)) return 0;
  if (/after|post_attention|(^|\.)ln_?2$|norm2$|^1\./.test(rel) || /^output\./.test(rel)) return 1;
  return null;
}

function graphOrder(graph) {
  const ids = graph.nodes.map((n) => n.id);
  const pos = new Map(ids.map((id, i) => [id, i]));
  // Kahn order over data/residual edges, ties by appearance.
  const indeg = new Map(ids.map((id) => [id, 0]));
  const out = new Map(ids.map((id) => [id, []]));
  for (const e of graph.edges || []) {
    if (!pos.has(e.from) || !pos.has(e.to) || (e.kind && e.kind !== "data" && e.kind !== "residual")) continue;
    out.get(e.from).push(e.to);
    indeg.set(e.to, indeg.get(e.to) + 1);
  }
  const ready = ids.filter((id) => indeg.get(id) === 0);
  const order = new Map();
  while (ready.length) {
    ready.sort((a, b) => pos.get(a) - pos.get(b));
    const id = ready.shift();
    order.set(id, order.size);
    for (const to of out.get(id)) {
      indeg.set(to, indeg.get(to) - 1);
      if (indeg.get(to) === 0) ready.push(to);
    }
  }
  for (const id of ids) if (!order.has(id)) order.set(id, order.size + pos.get(id));
  return order;
}

/** Numbers stated in a node's params, label or detail, by hyperparameter. */
function graphNumbers(n) {
  const t = `${n.params || ""} ${n.label || ""}`;
  const got = [];
  const grab = (key, re) => {
    for (const m of t.matchAll(re)) got.push({ key, value: Number(String(m[m.length - 1]).replace(/,/g, "")), text: m[0].trim() });
  };
  grab("heads", /\b(?:h|heads|num_heads|n_heads|k)\s*=\s*(\d{1,4})\b/gi);
  grab("heads", /\b(\d{1,4})\s+(?:attention\s+)?heads\b/gi);
  grab("width", /\b(?:d_model|d|D|width|hidden(?:_size)?|dim|n_embd)\s*=\s*(\d{2,6})\b/g);
  grab("ffn", /\b(?:d_ff|dff|ffn|intermediate(?:_size)?|mlp_dim|mlp_size)\s*=\s*(\d{2,6})\b/gi);
  grab("layers", /\b(?:layers|num_layers|depth|L|N)\s*=\s*(\d{1,4})\b/g);
  grab("patch", /\b(?:patch(?:_size)?|P)\s*=\s*(\d{1,3})\b/g);
  grab("image", /\b(?:resolution|image_size|res)\s*=\s*(\d{2,4})\b/gi);
  grab("vocab", /\bvocab(?:_size|ulary)?\s*=\s*([\d,]{3,9})\b/gi);
  return got;
}

const CONFIG_FOR = {
  heads: ["num_attention_heads", "num_heads", "n_head", "encoder_attention_heads"],
  width: ["hidden_size", "d_model", "n_embd"],
  ffn: ["intermediate_size", "d_ff", "n_inner", "encoder_ffn_dim"],
  layers: ["num_hidden_layers", "num_layers", "n_layer", "encoder_layers"],
  patch: ["patch_size"],
  image: ["image_size"],
  vocab: ["vocab_size"],
};
const FACT_NAME = { heads: "attention heads", width: "model width", ffn: "MLP inner width", layers: "layers", patch: "patch size", image: "input resolution", vocab: "vocabulary size" };

/**
 * Compare a released module tree with a drawn graph, conservatively: a match is reported
 * only when the category is unique on both sides, or a specific word (patch, position,
 * cross, pooler…) pairs them. Everything is phrased as what the released weights show.
 *
 * :param result: readWeightTree's result (or its .tree with .config alongside).
 * :param graph: {nodes:[{id,label,kind,parent,repeat,params}], edges}.
 */
export function compareWithGraph(result, graph) {
  const tree = result.tree || result;
  const config = result.config || {};
  const nodes = (graph && graph.nodes) || [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map();
  for (const n of nodes) if (n.parent) (kids.get(n.parent) || kids.set(n.parent, []).get(n.parent)).push(n);
  const descendants = (id) => {
    const out = [];
    const stack = [...(kids.get(id) || [])];
    while (stack.length) {
      const n = stack.pop();
      out.push(n);
      stack.push(...(kids.get(n.id) || []));
    }
    return out;
  };
  const isUnder = (n, ancestorId) => {
    for (let p = n.parent; p; p = byId.get(p)?.parent) if (p === ancestorId) return true;
    return false;
  };
  const cats = new Map(nodes.map((n) => [n.id, nodeCategory(n)]));
  // A graph block: a group with a repeat, or a group holding both attention and MLP.
  const gBlocks = nodes.filter((n) => n.kind === "group" && (n.repeat > 1 || (() => {
    const d = descendants(n.id).map((x) => cats.get(x.id));
    return d.includes("attention") && d.includes("mlp");
  })()));
  // Keep innermost blocks (a model group holding the encoder group is not a block itself).
  const innerBlocks = gBlocks.filter((b) => !gBlocks.some((o) => o !== b && isUnder(o, b.id)));
  const flat = flattenModules(tree);
  const wBlocks = flat.filter((x) => x.isBlock && flat.some((y) => y.block === x.m && ["attention", "mlp"].includes(moduleCategory(y.m))));
  const matches = [];
  const matchedNodes = new Set();
  const matchedModules = new Set();
  const repeatsAgree = [];
  const repeatsDiffer = [];
  const repeatsMissing = [];
  const notes = [];
  const pairBlocks = [];
  if (innerBlocks.length === 1 && wBlocks.length === 1) {
    pairBlocks.push([innerBlocks[0], wBlocks[0]]);
  } else if (innerBlocks.length >= 2 && wBlocks.length >= 2) {
    for (const word of ["encoder", "decoder"]) {
      const g = innerBlocks.filter((b) => nodeText(b).includes(word));
      const w = wBlocks.filter((b) => b.m.path.toLowerCase().includes(word));
      if (g.length === 1 && w.length === 1) pairBlocks.push([g[0], w[0]]);
    }
  }
  for (const [g, w] of pairBlocks) {
    const r = w.m.repeat;
    matches.push({ nodeId: g.id, module: w.m.path, why: `the released weights stack ${w.m.path} ${r} times (${fmtParams(w.m.params_each)} parameters each), with attention and MLP inside, like this block` });
    matchedNodes.add(g.id);
    matchedModules.add(w.m.path);
    if (g.repeat > 1) {
      if (g.repeat === r) repeatsAgree.push({ nodeId: g.id, repeat: r, module: w.m.path });
      else repeatsDiffer.push({ nodeId: g.id, graphRepeat: g.repeat, weightsRepeat: r, module: w.m.path });
    } else {
      repeatsMissing.push({ nodeId: g.id, weightsRepeat: r, module: w.m.path });
      notes.push(`The released weights show ${r} stacked copies of ${w.m.path}; the graph gives no count for "${g.label}".`);
    }
  }
  // Scopes: each paired block, and everything outside all weight blocks / graph blocks.
  const scopes = pairBlocks.map(([g, w]) => ({
    gNodes: descendants(g.id),
    wMods: flat.filter((x) => x.block === w.m && x.m !== w.m),
    block: w.m,
  }));
  scopes.push({
    gNodes: nodes.filter((n) => !innerBlocks.some((b) => isUnder(n, b.id) || b.id === n.id)),
    wMods: flat.filter((x) => !x.block),
    block: null,
  });
  const order = graphOrder(graph || { nodes: [], edges: [] });
  for (const scope of scopes) {
    for (const cat of ["attention", "mlp", "norm", "embed", "head", "conv"]) {
      let gs = scope.gNodes.filter((n) => cats.get(n.id) === cat);
      gs = gs.filter((n) => !gs.some((o) => o !== n && isUnder(n, o.id)));
      const pool = scope.wMods.filter((x) => moduleCategory(x.m) === cat);
      const ws = cat === "embed" || cat === "head" ? bottommost(pool) : topmost(pool);
      if (!gs.length || !ws.length) continue;
      const add = (n, x, why) => {
        if (matchedNodes.has(n.id) || matchedModules.has(x.m.path)) return;
        matches.push({ nodeId: n.id, module: x.m.path, why });
        matchedNodes.add(n.id);
        matchedModules.add(x.m.path);
      };
      const where = scope.block ? `in each ${scope.block.path} block` : "outside the stacked blocks";
      // 1. Specific words on both sides.
      const subtypes = new Set(gs.map((n) => nodeSubtype(n, cat)).filter(Boolean));
      for (const st of subtypes) {
        const g1 = gs.filter((n) => nodeSubtype(n, cat) === st);
        const w1 = ws.filter((x) => moduleSubtype(x.m, cat) === st);
        if (g1.length === 1 && w1.length === 1) add(g1[0], w1[0], `the released weights have ${w1[0].m.path} ${where} (${mainShape(w1[0].m) || fmtParams(w1[0].m.params)}); the node names the same part (${st})`);
      }
      const gLeft = gs.filter((n) => !matchedNodes.has(n.id));
      const wLeft = ws.filter((x) => !matchedModules.has(x.m.path));
      // 2. The only one of its kind on both sides.
      if (gLeft.length === 1 && wLeft.length === 1 && !(cat === "embed" && nodeSubtype(gLeft[0], cat) && moduleSubtype(wLeft[0].m, cat) && nodeSubtype(gLeft[0], cat) !== moduleSubtype(wLeft[0].m, cat))) {
        const x = wLeft[0];
        let extra = "";
        if (cat === "mlp" && /(^|\.)intermediate(\.dense)?$/.test(x.m.path)) {
          const second = scope.wMods.find((y) => y.m.path === x.m.path.replace(/intermediate(\.dense)?$/, "output.dense"));
          if (second) {
            extra = `; its second layer is ${second.m.path} (${mainShape(second.m).split(" ").pop()})`;
            matchedModules.add(second.m.path);
          }
        }
        add(gLeft[0], x, `the released weights have one ${cat} module ${where}, ${x.m.path} (${fmtParams(x.m.repeat ? x.m.params_each : x.m.params)} parameters), and the graph has one ${cat} node there${extra}`);
      } else if (cat === "norm" && scope.block && gLeft.length === wLeft.length && gLeft.length > 1) {
        // 3. Norms in a block, paired by position when both sides say which comes first.
        const ranks = wLeft.map((x) => normRank(x.m, scope.block.path));
        if (ranks.every((r) => r !== null) && new Set(ranks).size === ranks.length) {
          const wSorted = wLeft.map((x, i) => [x, ranks[i]]).sort((a, b) => a[1] - b[1]).map((p) => p[0]);
          const gSorted = [...gLeft].sort((a, b) => order.get(a.id) - order.get(b.id));
          gSorted.forEach((n, i) => add(n, wSorted[i], `the released weights have ${wLeft.length} norm layers ${where}; ${wSorted[i].m.path} is number ${i + 1} by its name, as this node is in the graph's flow`));
        }
      } else if (cat === "head" && gLeft.length > 1 && wLeft.length === 1) {
        // 4. One released head, several drawn: pick by shape (one linear layer vs an MLP).
        const x = wLeft[0];
        const linear = !x.m.children && (x.m.tensors || 0) <= 2;
        const fit = gLeft.filter((n) => (linear ? n.kind === "linear" : n.kind === "mlp"));
        if (fit.length === 1) add(fit[0], x, `the released weights have one head, ${x.m.path}, which is ${linear ? "a single linear layer" : "several layers"} (${mainShape(x.m)}), like this node`);
      }
      // 5. Still ambiguous: the node's enclosing group names a part of the checkpoint.
      const ctxOf = (n) => {
        const words = [];
        for (let p = n.parent; p; p = byId.get(p)?.parent) {
          const t = nodeText(byId.get(p) || { id: p });
          for (const [w, re] of CONTEXT) if (re.test(t) && !words.includes(w)) words.push(w);
        }
        return words;
      };
      const gRest = gs.filter((n) => !matchedNodes.has(n.id));
      const wRest = ws.filter((x) => !matchedModules.has(x.m.path));
      for (const n of gRest) {
        const words = ctxOf(n);
        if (!words.length) continue;
        const fits = wRest.filter((x) => words.every((w) => x.m.path.toLowerCase().includes(w)));
        const rivals = gRest.filter((o) => o !== n && ctxOf(o).join() === words.join());
        if (fits.length === 1 && !rivals.length) add(n, fits[0], `the released weights have ${fits[0].m.path} (${mainShape(fits[0].m) || fmtParams(fits[0].m.params)}); it is the only ${cat} module under "${words.join(" ")}", where the graph puts this node`);
      }
    }
  }
  // Inside matched attention nodes: Q/K/V and output projection children.
  for (const mt of [...matches]) {
    const n = byId.get(mt.nodeId);
    if (cats.get(n.id) !== "attention") continue;
    const mod = flat.find((x) => x.m.path === mt.module);
    if (!mod) continue;
    const sub = flat.filter((x) => x.m.path.startsWith(`${mod.m.path}.`));
    const find = (re) => sub.filter((x) => re.test(x.m.path.slice(mod.m.path.length + 1)));
    for (const child of descendants(n.id)) {
      const t = nodeText(child);
      let hits = [];
      if (/\bq\b.*\bk\b.*\bv\b|quer(y|ies).*keys?.*values?|\bqkv\b/.test(t) && !/weights? from|weighted sum/.test(t)) hits = find(/(^|\.)(query|key|value|q_proj|k_proj|v_proj|q|k|v|qkv|c_attn|in_proj)$/);
      else if (/output projection|out(put)? proj|concat|\bproj\b/.test(t)) hits = find(/(^|\.)(output\.dense|out_proj|o_proj|o|c_proj|proj|dense)$/);
      hits = topmost(hits);
      if (hits.length && hits.length <= 3 && !matchedNodes.has(child.id)) {
        matches.push({ nodeId: child.id, module: hits.map((h) => h.m.path).join(" + "), why: `the released weights have ${hits.map((h) => `${h.m.name.split(".").pop()} ${mainShape(h.m).split(" ").pop()}`).join(", ")} inside ${mod.m.path}` });
        matchedNodes.add(child.id);
        hits.forEach((h) => matchedModules.add(h.m.path));
      }
    }
  }
  // Config facts, checked against numbers written on the graph.
  const configFacts = [];
  const mentions = nodes.flatMap((n) => graphNumbers(n).map((g) => ({ ...g, nodeId: n.id })));
  for (const [key, names] of Object.entries(CONFIG_FOR)) {
    const name = names.find((k) => typeof config[k] === "number");
    if (!name) continue;
    const value = config[name];
    const fact = { key: name, value, text: `the released weights show ${name} = ${value} (${FACT_NAME[key]})` };
    const said = mentions.filter((g) => g.key === key);
    if (key === "layers") {
      const inBlocks = pairBlocks.filter(([g]) => g.repeat > 1).map(([g]) => ({ nodeId: g.id, value: g.repeat, text: `x${g.repeat}` }));
      said.push(...inBlocks);
    }
    const agree = said.find((g) => g.value === value);
    if (agree) fact.graph = { nodeId: agree.nodeId, value: agree.value, text: agree.text, agrees: true };
    else if (said.length) fact.graph = { nodeId: said[0].nodeId, value: said[0].value, text: said[0].text, agrees: false };
    configFacts.push(fact);
  }
  const PARAM_KINDS = ["attention", "mlp", "norm", "embed", "head", "conv"];
  const unmatchedNodes = nodes
    .filter((n) => PARAM_KINDS.includes(cats.get(n.id)) && !matchedNodes.has(n.id))
    .filter((n) => !nodes.some((o) => matchedNodes.has(o.id) && cats.get(o.id) === cats.get(n.id) && isUnder(n, o.id)))
    .map((n) => n.id);
  const unmatchedModules = flat
    .filter((x) => moduleCategory(x.m) && !matchedModules.has(x.m.path))
    .filter((x) => ![...matchedModules].some((p) => p.startsWith(`${x.m.path}.`)))
    .filter((x) => !flat.some((y) => matchedModules.has(y.m.path) && x.m.path.startsWith(`${y.m.path}.`) && moduleCategory(y.m) === moduleCategory(x.m)))
    .filter((x) => !(x.m.path.split(".").length > 1 && flat.some((y) => y !== x && moduleCategory(y.m) === moduleCategory(x.m) && x.m.path.startsWith(`${y.m.path}.`))))
    .map((x) => x.m.path)
    .slice(0, 12);
  return {
    repo: result.repo || "",
    matches,
    unmatched_nodes: unmatchedNodes,
    unmatched_modules: unmatchedModules,
    repeats_agree: repeatsAgree,
    repeats_differ: repeatsDiffer,
    repeats_missing: repeatsMissing,
    config_facts: configFacts,
    notes,
  };
}

/**
 * One call for a site action: find the paper's released checkpoint, read its tree and
 * compare. Uses only a "release" candidate unless ``repo`` is given.
 *
 * :return: {ok, repo?, candidates, outline?, weights?, comparison?, reason?}
 */
export async function checkReleasedWeights(arxivId, graph, opts = {}) {
  const counter = { bytes: 0 };
  let candidates = [];
  let repo = opts.repo || "";
  if (!repo) {
    candidates = await findWeightRepos(arxivId, { ...opts, counter });
    const release = candidates.find((c) => c.relation === "release");
    if (!release) {
      return {
        ok: false,
        candidates,
        reason: candidates.length
          ? "No checkpoint from an official org is tagged with this paper only; the tagged models look like fine-tunes or later models, so they are not compared."
          : "No public safetensors checkpoint on Hugging Face is tagged with this paper.",
        bytes: counter.bytes,
      };
    }
    repo = release.repo;
  }
  const weights = await readWeightTree(repo, opts);
  const comparison = graph ? compareWithGraph(weights, graph) : null;
  return { ok: true, repo, candidates, outline: treeOutline(weights), weights, comparison, bytes: counter.bytes + weights.bytes };
}
