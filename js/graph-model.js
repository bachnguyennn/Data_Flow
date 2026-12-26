// graph-model.js — the data-flow graph: its schema, its grounding check, nesting levels
// and text exports. Pure functions, so Node tests can run them.

/** Node kinds the agents may use, grouped into the legend's categories. */
export const KINDS = {
  input: "data", data: "data", preprocess: "data", augmentation: "data",
  embedding: "embedding", tokenizer: "embedding", positional: "embedding",
  attention: "attention",
  conv: "layer", recurrent: "layer", mlp: "layer", linear: "layer", pooling: "layer", activation: "layer", block: "layer",
  norm: "norm", residual: "norm", dropout: "norm",
  loss: "objective", optimizer: "objective", metric: "objective", output: "objective", sampling: "objective",
  group: "group", other: "other",
};

export const CATEGORIES = {
  data: { label: "Data & input", color: "#C7B4F0", shape: "barrel" },
  embedding: { label: "Embedding", color: "#F2D46B", shape: "round-rectangle" },
  attention: { label: "Attention", color: "#F49AB0", shape: "round-hexagon" },
  layer: { label: "Layers", color: "#A9DA8E", shape: "rectangle" },
  norm: { label: "Norm & residual", color: "#8CC6EA", shape: "ellipse" },
  objective: { label: "Output & objective", color: "#F5A36C", shape: "round-tag" },
  other: { label: "Other", color: "#ECEEE6", shape: "round-rectangle" },
  group: { label: "Stage / block", color: "#2E4A3F", shape: "round-rectangle" },
};

export const EDGE_KINDS = ["data", "residual", "gradient", "condition"];
export const LIMITS = { nodes: 70, edges: 120, label: 60, id: 40, detail: 400, params: 160, quote: 400, title: 120 };

/**
 * The render_dataflow input schema, in the subset of JSON Schema the runtime accepts
 * (no pattern, no oneOf, additionalProperties only false, depth up to 8).
 */
export function graphInputSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["title", "nodes", "edges"],
    properties: {
      title: { type: "string", minLength: 1, maxLength: LIMITS.title, description: "Model or method name, from the paper." },
      nodes: {
        type: "array",
        minItems: 1,
        maxItems: LIMITS.nodes,
        description: "Components. Use parent to nest: a pipeline stage or block (kind group) holds its parts.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "label", "kind"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: LIMITS.id, description: "Short unique id, such as enc_attn." },
            label: { type: "string", minLength: 1, maxLength: LIMITS.label, description: "Name as the paper uses it." },
            kind: { type: "string", enum: Object.keys(KINDS) },
            parent: { type: "string", maxLength: LIMITS.id, description: "id of the group node this sits inside. Omit at top level." },
            repeat: { type: "integer", minimum: 1, maximum: 1000, description: "For a group stacked N times, such as 6 encoder layers." },
            params: { type: "string", maxLength: LIMITS.params, description: "Hyperparameters the paper states, such as h=8, d_k=64." },
            detail: { type: "string", maxLength: LIMITS.detail, description: "One or two sentences on what it does." },
            quote: { type: "string", maxLength: LIMITS.quote, description: "Exact words copied from a passage that supports this node. Omit if the paper does not say it." },
            passage_id: { type: "string", maxLength: 12, description: "passage_id of the passage the quote comes from." },
          },
        },
      },
      edges: {
        type: "array",
        maxItems: LIMITS.edges,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["from", "to"],
          properties: {
            from: { type: "string", maxLength: LIMITS.id },
            to: { type: "string", maxLength: LIMITS.id },
            shape: { type: "string", maxLength: 60, description: "Tensor shape or data on this edge, such as B x n x 512, only if the paper gives it." },
            kind: { type: "string", enum: EDGE_KINDS, description: "data (default), residual (skip connection), gradient (training signal), condition." },
          },
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------------------
// Line DSL: the same graph as render_dataflow's JSON in far fewer output tokens.
//
//   title Transformer
//   model: Transformer [group]
//    enc: Encoder layer [group] x6 @p7 The encoder is a stack of N = 6 identical layers
//     attn: Multi-head self-attention [attention] {h=8, d_k=64} | Eight heads. @p9 We use h = 8 parallel attention heads
//   emb -> attn -> ffn : B x n x 512
//
// Nesting: a node is a child of the nearest less-indented node above it (a tab counts as one
// space), or of ^parentId written after its [kind]. In a chain the shape belongs to the
// last hop only.
// ---------------------------------------------------------------------------------------

const DSL_ID = "[A-Za-z][\\w-]{0,39}";
const ID_RE = new RegExp(`^${DSL_ID}$`);
const NODE_HEAD = new RegExp(`^(${DSL_ID})\\s*:\\s*(.*)$`);
const EDGE_OPS = { "->": "data", "~>": "residual", "=>": "gradient", "?>": "condition" };
const OP_OF_KIND = { data: "->", residual: "~>", gradient: "=>", condition: "?>" };
const OP_SPLIT = /\s*(->|~>|=>|\?>)\s*/;
// A [kind] token: letters, digits, spaces and dashes ("[MLP]", "[loss function]").
const KIND_TOKEN = /\[\s*([A-Za-z][\w -]{0,30}?)\s*\]/g;
const HAS_KIND = /\[\s*[A-Za-z][\w -]{0,30}?\s*\]/;
// The citation as the guide writes it, read anywhere on a node line.
const CITE = /(^|\s)@(p\d+|\?)(?![\w])/;
// Looser citations, read only after the [kind]: @P12, @ p12, @12, (p12), [p12], #p12, passage p12.
const LOOSE_CITE = /(^|\s)(?:@\s*p?(\d{1,4})|@\?|[([]\s*@?p(\d{1,4})\s*[)\]]|#p(\d{1,4})|passage(?:_id)?\s*[:=]?\s*p?(\d{1,4}))(?![\w])\s*(?:[:,–—-](?=\s|["“'])\s*|:)?/i;
const REPEAT = /^(?:[x×*]\s?(\d{1,4})|\(\s*[x×*]\s?(\d{1,4})\s*\)|(\d{1,4})\s?[x×](?![\w])|\(?\s*(?:repeated|stacked|repeats?)\s*(?:[x×]\s*)?(\d{1,4})(?:\s*(?:times|x|×|layers))?\s*\)?)(?![\w])/i;
const LINE_HINT = 'expected "id: Label [kind] ..." or "a -> b : shape"';
const SECTION_WORD = /^(?:nodes?|edges?|connections?|components?|links?|flows?|graph|data ?flow|layers?)\s*:?$/i;
const COMMENT_LINE = /^(?:#(?!p\d)|%%|\/\/|```|~~~)/;
const QUOTE_TAIL = /\s*(["“])([^"“”]{8,})["”]\s*[.,;)]*\s*$/;

/** A compact plain-text grammar with an example, to paste into agent instructions. */
export const DSL_GUIDE = `One line per node or edge.
title <model name>
id: Label [kind] xN {params} | detail @pN anchor
Only "id: Label [kind]" is required. Indent one space to nest inside the group above (or ^parentId after [kind]). xN: stacked N times. {params}: stated hyperparameters. | detail: one sentence. @pN: passage_id, then 5-12 exact words from it.
Edges: a -> b : shape (data), ~> residual, => gradient, ?> condition. a -> b -> c : shape puts shape on the last hop.
kinds: ${Object.keys(KINDS).join(" ")}
Example:
title Transformer
model: Transformer [group]
 enc: Encoder layer [group] x6 @p7 The encoder is a stack of N = 6 identical layers
  attn: Multi-head self-attention [attention] {h=8, d_k=64} @p9 We use h = 8 parallel attention heads
  ffn: Feed-forward [mlp] {d_ff=2048}
attn -> ffn : B x n x 512`;

/** The input schema for drawing from DSL text: one string, the graph. */
export function dslInputSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["graph"],
    properties: {
      graph: {
        type: "string",
        minLength: 8,
        maxLength: 12000,
        description:
          "The graph, one line per node or edge. Optional first line: title <name>. Node: id: Label [kind] xN {params} | detail @pN anchor; only id: Label [kind] is required. Indent one space under a group to nest (or ^parentId after [kind]). xN: stacked N times. @pN: passage_id, then 5+ words copied exactly from it. Edge: a -> b : shape; ~> residual, => gradient, ?> condition; a -> b -> c chains, shape on the last hop. kinds: " +
          Object.keys(KINDS).join(" "),
      },
    },
  };
}

function unquote(text) {
  const t = text.trim();
  const m = /^(["“'])(.*)(["”'])$/s.exec(t);
  return m && (m[1] === m[3] || (m[1] === "“" && m[3] === "”")) ? m[2].trim() : t;
}

/** unquote for citation anchors: also drops punctuation after the closing quote and a lone opening quote. */
function unquoteAnchor(text) {
  let t = text.trim().replace(/^[:–—-](?=\s|["“'])\s*/, "");
  const closed = /^(["“])(.*?)(["”])[\s.,;)]*$/s.exec(t);
  if (closed) return closed[2].trim();
  t = unquote(t);
  if (/^["“]/.test(t) && !/["”]/.test(t.slice(1))) t = t.slice(1).trim();
  return t;
}

// Kind words small models use instead of ours, checked in order (first match wins).
const KIND_RULES = [
  [/attention|attn|\bmha\b|multi ?head|self ?att|cross ?att/, "attention"],
  [/dropout/, "dropout"],
  [/norm/, "norm"],
  [/residual|\bskip|shortcut/, "residual"],
  [/position/, "positional"],
  [/embed/, "embedding"],
  [/tokeni[sz]|\bbpe\b|byte ?pair|wordpiece|sentencepiece|vocab/, "tokenizer"],
  [/conv|\bcnn/, "conv"],
  [/\brnn|lstm|\bgru\b|recurren/, "recurrent"],
  [/mlp|\bffn|feed ?forward|perceptron/, "mlp"],
  [/pool/, "pooling"],
  [/relu|gelu|silu|swish|sigmoid|tanh|softmax|activation|nonlinear/, "activation"],
  [/loss|criterion|objective|cross ?entropy|\bnll\b|likelihood/, "loss"],
  [/optimi[sz]|\badam|\bsgd\b|scheduler|learning rate/, "optimizer"],
  [/metric|\bbleu\b|accuracy|\bf1\b|rouge|perplexity|evaluat/, "metric"],
  [/augment/, "augmentation"],
  [/preprocess|pre process|cleaning|resiz|\bcrop/, "preprocess"],
  [/sampl|\bbeam|decoding|generation/, "sampling"],
  [/output|logit|predict|classifier|\bhead\b|readout/, "output"],
  [/linear|dense|projection|\bfc\b|fully connected/, "linear"],
  [/input|source|prompt/, "input"],
  [/data|corpus|batch/, "data"],
  [/group|stage|stack|module|subgraph|container|section|pipeline|phase/, "group"],
  [/block|layer|transformer|encoder|decoder|network|backbone|model/, "block"],
];

/**
 * Map a kind word to one of KINDS: exact ("mlp"), case or plural ("MLP", "embeddings"),
 * or a synonym ("self-attention", "LayerNorm", "conv2d", "loss function").
 *
 * :return: The kind, or "" when nothing matches.
 */
export function resolveKind(raw) {
  const k = String(raw || "").trim().toLowerCase();
  if (Object.hasOwn(KINDS, k)) return k;
  const s = k.replace(/[_\-./&+()]+/g, " ").replace(/\s+/g, " ").trim();
  if (Object.hasOwn(KINDS, s)) return s;
  if (Object.hasOwn(KINDS, s.replace(/e?s$/, ""))) return s.replace(/e?s$/, "");
  for (const [re, kind] of KIND_RULES) if (re.test(s)) return kind;
  return "";
}

/** A node id made from a label: "Multi-head attention" -> "multi_head_attention". */
function slugId(text, taken) {
  let base = String(text || "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  if (!base) base = "node";
  if (!/^[a-z]/.test(base)) base = `n_${base}`;
  base = base.slice(0, 34).replace(/_+$/, "");
  let id = base;
  for (let k = 2; taken && taken.has(id); k += 1) id = `${base}_${k}`;
  return id;
}

/** Normalise arrow spellings to ours: --> ---> → ⟶ to ->, ==> ⇒ to =>, -.-> ~~> to ~>. */
function normalizeArrows(s) {
  return s
    .replace(/\s*-\.+->\s*/g, " ~> ")
    .replace(/\s*~{2,}>\s*/g, " ~> ")
    .replace(/\s*-{2,}>\s*/g, " -> ")
    .replace(/\s*={2,}>\s*/g, " => ")
    .replace(/\s*(?:→|⟶|➔|➜|➝|➞|—>|–>)\s*/g, " -> ")
    .replace(/\s*(?:⇒|⟹)\s*/g, " => ");
}

const EDGE_KIND_WORD = { residual: "residual", skip: "residual", "skip connection": "residual", shortcut: "residual", gradient: "gradient", gradients: "gradient", condition: "condition", conditioning: "condition", conditional: "condition" };

/** Read what follows a node's [kind]: ^parent, xN, {params} in any order, then | detail. */
function parseNodeTail(tail) {
  const out = {};
  let s = tail.trim();
  while (s) {
    if (s[0] === "|") {
      out.detail = s.slice(1).trim();
      break;
    }
    let m;
    if ((m = /^(?:--?|–|—)\s+(\S.*)$/s.exec(s))) {
      out.detail = m[1].trim();
      out.dashDetail = true;
      break;
    }
    if (!out.parent && (m = new RegExp(`^\\^\\s?(${DSL_ID})`).exec(s))) out.parent = m[1];
    else if (!out.repeat && (m = REPEAT.exec(s))) out.repeat = Number(m[1] || m[2] || m[3] || m[4]);
    else if (out.params === undefined && (m = /^\{([^}]*)\}/.exec(s))) out.params = m[1].trim();
    else if (out.params === undefined && (m = /^[([]([^)\]]*=[^)\]]*)[)\]]/.exec(s))) out.params = m[1].trim();
    else if (out.params === undefined && (m = /^(?:[A-Za-z_\\][\w\\^{}.]*\s*=\s*[^\s,;|{}()[\]]+(?:\s*[,;]\s*|\s+|$))+/.exec(s))) out.params = m[0].trim().replace(/[,;]$/, "");
    else return null;
    s = s.slice(m[0].length).trim();
  }
  return out;
}

/**
 * Read one node line (without its indentation).
 *
 * :return: {node, explicitParent, error, notes} — node is null when the line cannot be a
 *   node; notes are repairs worth a warning.
 */
function parseNodeLine(body) {
  const head = NODE_HEAD.exec(body);
  const id = head[1];
  let rest = head[2];
  const node = { id };
  const notes = [];
  let quote = "";
  let passageId = "";
  let cited = false;
  const cite = CITE.exec(rest);
  if (cite) {
    cited = true;
    passageId = cite[2] === "?" ? "" : cite[2];
    quote = rest.slice(cite.index + cite[0].length);
    rest = rest.slice(0, cite.index);
  }
  // Try each [kind] token; the first one followed by a readable tail is the kind.
  let chosen = null;
  let last = null;
  for (const m of rest.matchAll(KIND_TOKEN)) {
    last = m;
    let after = rest.slice(m.index + m[0].length);
    let c = { quote, passageId, cited };
    if (!cited) {
      const lc = LOOSE_CITE.exec(after);
      if (lc) {
        c = { quote: after.slice(lc.index + lc[0].length), passageId: (lc[2] || lc[3] || lc[4] || lc[5]) ? `p${Number(lc[2] || lc[3] || lc[4] || lc[5])}` : "", cited: true };
        after = after.slice(0, lc.index);
        notes.push(`citation "${lc[0].trim()}" read as @${c.passageId || "?"}`);
      }
    }
    // The anchor written before the citation: ... "exact words" @p9
    if (c.cited && !unquoteAnchor(c.quote)) {
      const q = QUOTE_TAIL.exec(after);
      if (q) {
        c.quote = q[2];
        after = after.slice(0, q.index);
      }
    }
    let tail = parseNodeTail(after);
    // A quoted anchor with no citation at all: keep it, without a passage.
    if (!tail && !c.cited) {
      const q = QUOTE_TAIL.exec(after);
      if (q && q[2].trim().split(/\s+/).length >= 3) {
        const t2 = parseNodeTail(after.slice(0, q.index));
        if (t2) {
          tail = t2;
          c = { quote: q[2], passageId: "", cited: true };
          notes.push("quoted anchor has no @pN; kept without a passage");
        }
      }
    }
    if (tail) {
      chosen = { m, tail, c, after };
      break;
    }
    if (notes.length && /^citation/.test(notes[notes.length - 1])) notes.pop();
  }
  let error = "";
  if (!chosen && !last) {
    const guess = resolveKind(rest.replace(/\|.*$/, "")) || resolveKind(id);
    const label = rest.replace(/\|.*$/, "").trim();
    const words = label.split(/\s+/).filter(Boolean).length;
    if (guess && label && words <= 6 && !/[.!?]$/.test(label)) {
      node.label = label.slice(0, LIMITS.label);
      node.kind = guess;
      const detail = /\|(.*)$/.exec(rest);
      if (detail && detail[1].trim()) node.detail = detail[1].trim();
      if (quote.trim()) node.quote = unquoteAnchor(quote);
      if (passageId) node.passage_id = passageId;
      notes.push(`no [kind]; guessed [${guess}] from the label`);
      return { node, explicitParent: "", error, notes };
    }
    return { node: null, error: `node "${id}" has no [kind]; ${LINE_HINT}`, notes };
  }
  if (!chosen) {
    const after = rest.slice(last.index + last[0].length).trim();
    // The label written after the [kind]: "enc: [group] Encoder layer x6".
    if (!rest.slice(0, last.index).trim()) {
      const words = after.split(/\s+/);
      for (let k = 1; k <= words.length; k += 1) {
        const tail = parseNodeTail(words.slice(k).join(" "));
        if (tail) {
          chosen = { m: last, tail, c: { quote, passageId, cited }, label: words.slice(0, k).join(" ") };
          notes.push("label written after [kind]; read it as the label");
          break;
        }
      }
    }
    if (!chosen) {
      chosen = { m: last, tail: { detail: after.replace(/^\|\s*/, "") }, c: { quote, passageId, cited } };
      error = `could not read "${after.slice(0, 40)}" after [${last[1]}]; expected ^parent, xN, {params} or | detail`;
    }
  }
  let label = chosen.label ?? rest.slice(0, chosen.m.index).trim();
  const rawKind = chosen.m[1].trim();
  const kind = resolveKind(rawKind);
  node.kind = kind || rawKind.toLowerCase();
  if (kind && kind !== rawKind.toLowerCase()) notes.push(`[${rawKind}] read as [${kind}]`);
  else if (!kind) notes.push(`[${rawKind}] is not a kind; it will be drawn as other`);
  const t = chosen.tail;
  if (t.dashDetail) notes.push('detail after "-" read as "| detail"');
  // Repeat and params written into the label: "Encoder layer x6 [group]", "Attention (h=8) [attention]".
  let m;
  if (!t.repeat && (node.kind === "group" || node.kind === "block") && (m = /^(.*\S)\s+(?:\(\s*)?(?:[x×]\s?(\d{1,4})|(\d{1,4})\s?[x×])(?:\s*\))?$/i.exec(label))) {
    label = m[1];
    t.repeat = Number(m[2] || m[3]);
    notes.push(`repeat written in the label; read as x${t.repeat}`);
  }
  if (t.params === undefined && (m = /^(.*\S)\s*(?:\(([^()]*=[^()]*)\)|\{([^{}]*)\})$/.exec(label))) {
    label = m[1];
    t.params = (m[2] ?? m[3]).trim();
  }
  node.label = label || id;
  if (t.repeat) node.repeat = t.repeat;
  if (t.params) node.params = t.params;
  if (t.detail) node.detail = t.detail;
  let q = unquoteAnchor(chosen.c.quote || "");
  const more = /\s(?:@p?\d|\(p\d+\)|\[p\d+\])/i.exec(q);
  if (more) {
    q = unquoteAnchor(q.slice(0, more.index));
    notes.push("more than one citation; kept the first");
  }
  if (q) node.quote = q;
  if (chosen.c.passageId) node.passage_id = chosen.c.passageId;
  return { node, explicitParent: t.parent || "", error, notes };
}

/** Read the parts of an edge line: refs as written (ids or labels), resolved later. */
function parseEdgeLine(body) {
  let s = body.replace(/\s+(?:#|\/\/)\s.*$/, "");
  let shape = "";
  let chain = s;
  const colon = s.search(/:(?![^[]*\])/);
  if (colon >= 0 && OP_SPLIT.test(normalizeArrows(s.slice(0, colon)))) {
    chain = s.slice(0, colon);
    shape = unquote(s.slice(colon + 1));
  }
  chain = normalizeArrows(chain).trim();
  const parts = chain.split(OP_SPLIT);
  const refs = [];
  const hopShape = [];
  for (let k = 0; k < parts.length; k += 2) {
    let p = parts[k].trim();
    // Mermaid-style hop label right after the arrow: a ->|x| b
    const pipe = /^\|([^|]*)\|\s*/.exec(p);
    if (pipe) {
      hopShape[k / 2 - 1] = pipe[1].trim();
      p = p.slice(pipe[0].length);
    }
    // A shape or edge kind in brackets after the last node: a -> b [B x 512], a -> b (residual)
    if (k + 1 === parts.length && !shape) {
      const br = /^(.*?\S)\s+[[(]([^\])]+)[\])]$/.exec(p);
      if (br) {
        p = br[1];
        shape = br[2].trim();
      }
    }
    refs.push(p.replace(/^["“`]+|["”`]+$/g, "").trim());
  }
  const hops = [];
  for (let k = 0; k + 1 < refs.length; k += 1) {
    const hop = { from: refs[k], to: refs[k + 1], kind: EDGE_OPS[parts[2 * k + 1]] };
    let sh = hopShape[k] || (k + 2 === refs.length ? shape : "");
    const word = EDGE_KIND_WORD[sh.toLowerCase()];
    if (word && hop.kind === "data") {
      hop.kind = word;
      sh = "";
    }
    if (sh) hop.shape = sh;
    hops.push(hop);
  }
  return { refs, hops };
}

/** Split "a: A [x]; b: B [y]" and "a -> b; b -> c" into statements (not inside quotes or citations). */
function splitStatements(body) {
  const out = [];
  let s = body;
  for (;;) {
    const m = /;\s*(?=(?:title\b|[A-Za-z][\w-]*\s*(?::|->|~>|=>|\?>|-->|→)))/.exec(s);
    if (!m || /[@"“]/.test(s.slice(0, m.index))) break;
    out.push(s.slice(0, m.index).trim());
    s = s.slice(m.index + m[0].length);
  }
  out.push(s.trim());
  return out.filter(Boolean);
}

const NODE_HEAD_LOOSE = /^([A-Za-z][^:[\]@|>]{0,59}?)\s*:\s*(.*)$/;
const BARE_NODE = /^([A-Za-z][^:[\]@|]{0,59}?)\s*(\[.*)$/;

/** What kind of statement a cleaned line is, before it is read. */
function classify(body) {
  if (!body || COMMENT_LINE.test(body)) return { type: "skip" };
  if (/^title(?:\s+|\s*[:=]\s*)\S/i.test(body) && !(/^title\s*:/i.test(body) && HAS_KIND.test(body))) return { type: "title" };
  if (SECTION_WORD.test(body)) return { type: "header" };
  const head = NODE_HEAD.exec(body);
  if (head) {
    if (!head[2].trim()) return { type: "label-colon", label: head[1] };
    return { type: HAS_KIND.test(head[2]) ? "node" : "weak", id: head[1], rest: head[2] };
  }
  const chainEnd = body.search(/:(?![^[]*\])/);
  const chain = normalizeArrows(chainEnd >= 0 ? body.slice(0, chainEnd) : body);
  if (OP_SPLIT.test(chain) && chain.split(OP_SPLIT).every((p, k) => k % 2 === 1 || p.trim().split(/\s+/).length <= 8)) return { type: "edge" };
  const loose = NODE_HEAD_LOOSE.exec(body);
  if (loose && HAS_KIND.test(loose[2])) return { type: "node", slugHead: loose[1].trim(), rest: loose[2] };
  if (loose && !loose[2].trim()) return { type: "label-colon", label: loose[1].trim() };
  const bare = BARE_NODE.exec(body);
  if (bare) {
    const k = /^\[\s*([A-Za-z][\w -]{0,30}?)\s*\]/.exec(bare[2]);
    const after = k ? bare[2].slice(k[0].length) : "";
    const readable = k && (parseNodeTail(after) || CITE.test(after) || LOOSE_CITE.test(after));
    if (readable && resolveKind(k[1]) && bare[1].trim().split(/\s+/).length <= 8) return { type: "node", bareLabel: bare[1].trim(), rest: bare[2] };
  }
  return { type: "other" };
}

/** Indentation width of a tab: the smallest space indent in the text when tabs and spaces mix, else 1. */
function tabWidthOf(lines) {
  let min = 0;
  let tabs = false;
  for (const l of lines) {
    const ws = /^[ \t]*/.exec(l)[0];
    if (!l.trim() || !ws) continue;
    if (ws.includes("\t")) tabs = true;
    else if (!min || ws.length < min) min = ws.length;
  }
  return tabs && min ? min : 1;
}

/**
 * Turn graph text a model may send in another shape into the line format: a JSON graph
 * ({nodes, edges}), a Mermaid flowchart, a code fence with prose around it, or the whole
 * text on one line with literal \n escapes.
 *
 * :param text: The graph text as received.
 * :return: {text, format: "dsl"|"json"|"mermaid", warnings: [{line, text, message}], error?}.
 *   error is set only when the text cannot be read at all (such as broken JSON).
 */
export function coerceGraphText(input) {
  const warnings = [];
  const warn = (message, line = 0, text = "") => warnings.push({ line, text: String(text).trim().slice(0, 120), message });
  let text = String(input ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if ((text.match(/\n/g) || []).length <= 1 && (text.match(/\\n/g) || []).length >= 2 && !/^\s*[[{]/.test(text)) {
    text = text.replace(/\\r\\n|\\n|\\r/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"');
    warn("the graph came on one line with \\n escapes; read them as line breaks");
  }
  const lines = text.split("\n");
  let lang = "";
  const fences = lines.map((l, i) => (/^\s*(?:```|~~~)/.test(l) ? i : -1)).filter((i) => i >= 0);
  if (fences.length) {
    const inside = new Array(lines.length).fill(false);
    let open = false;
    lines.forEach((l, i) => {
      if (fences.includes(i)) {
        if (!open && !lang) lang = (/^\s*(?:```|~~~)\s*([\w-]*)/.exec(l)[1] || "").toLowerCase();
        open = !open;
        return;
      }
      inside[i] = open;
    });
    if (lines.some((l, i) => inside[i] && l.trim())) {
      const dropped = lines.map((l, i) => ({ l, i })).filter(({ l, i }) => !inside[i] && !fences.includes(i) && l.trim());
      if (dropped.length) warn(`ignored ${dropped.length} line(s) of text outside the code fence`, dropped[0].i + 1, dropped[0].l);
      text = lines.map((l, i) => (inside[i] ? l : "")).join("\n");
    }
  }
  let body = text.trim();
  if (!fences.length && /"nodes"\s*:/.test(body) && !/^[{[]/.test(body)) {
    const a = body.indexOf("{");
    const b = body.lastIndexOf("}");
    if (a >= 0 && b > a) {
      warn("ignored text around the JSON graph");
      body = body.slice(a, b + 1);
    }
  }
  if (lang === "json" || /^\{\s*["}]/.test(body) || /^\[\s*\{[\s\S]*\}\s*\]$/.test(body)) {
    const r = jsonToGraph(body);
    if (r.text !== undefined) {
      const inner = coerceGraphText(r.text);
      return { ...inner, warnings: [...warnings, { line: 0, text: "", message: "the graph was a JSON string holding graph text; read the text" }, ...inner.warnings] };
    }
    if (r.graph) {
      warn(`the graph was JSON, not graph text; converted ${r.graph.nodes.length} nodes and ${r.graph.edges.length} edges${r.notes.length ? ` (${r.notes.join("; ")})` : ""}`);
      return { text: toDsl(r.graph), format: "json", warnings };
    }
    return { text, format: "json", warnings, error: r.error };
  }
  if (lang === "mermaid" || looksMermaid(text)) {
    const g = mermaidToGraph(text);
    if (g.nodes.length) {
      warn(`the graph was a Mermaid flowchart, not graph text; converted ${g.nodes.length} nodes and ${g.edges.length} edges, kinds guessed from labels`);
      return { text: toDsl(g), format: "mermaid", warnings };
    }
  }
  return { text, format: "dsl", warnings };
}

/** True when the text reads as a Mermaid flowchart rather than the line format. */
function looksMermaid(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  if (!lines.length) return false;
  if (/^(?:graph|flowchart)(?:\s+(?:TD|TB|BT|LR|RL))?\s*(?:;|$)/i.test(lines[0])) return true;
  const stmts = lines.flatMap((l) => l.split(";")).map((l) => l.trim()).filter(Boolean);
  if (stmts.some((l) => /^(?:[-*•]\s+|\d{1,3}[.)]\s+)?[A-Za-z][\w-]*\s*:\s*\S/.test(l))) return false;
  if (stmts.some((l) => /^subgraph\b/i.test(l))) return true;
  const arrow = /[\w)\]}]\s*(?:-{2,}>|-{3,}|={2,}>|-\.+->)/;
  // Mermaid node shapes or |labels| on an arrow line; or nothing but bare "A --> B" lines.
  if (stmts.some((l) => arrow.test(l) && (/\w[[({]/.test(l) || /(?:-->|==>)\s*\|/.test(l)))) return true;
  return stmts.some((l) => arrow.test(l)) && stmts.every((l) => /^[\w-]+(?:\s*(?:-{2,}>|->|==>|-\.->)\s*[\w-]+)+$/.test(l) || /^title\b/i.test(l));
}

function mermaidLabel(shape) {
  let t = shape.trim().replace(/^[[({>/\\]{1,2}/, "").replace(/[\])}/\\]{1,2}$/, "").trim();
  t = unquote(t).replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/[*`]/g, "");
  return t.replace(/\s+/g, " ").trim();
}

/** Read a Mermaid flowchart into render_dataflow's JSON shape (kinds guessed from labels). */
function mermaidToGraph(text) {
  const nodes = new Map();
  const edges = [];
  const stack = [];
  const idOf = new Map();
  let title = "";
  const ourId = (mid) => {
    if (!idOf.has(mid)) {
      let id = /^[A-Za-z]/.test(mid) ? mid.replace(/[^\w-]/g, "_").slice(0, 40) : slugId(mid);
      const taken = new Set(idOf.values());
      for (let k = 2, base = id; taken.has(id); k += 1) id = `${base}_${k}`;
      idOf.set(mid, id);
    }
    return idOf.get(mid);
  };
  const touch = (chunk) => {
    const c = chunk.replace(/:::[\w-]+\s*$/, "").trim();
    const m = /^([A-Za-z0-9_][\w-]*)\s*(.*)$/s.exec(c);
    if (!m) return null;
    const id = ourId(m[1]);
    let n = nodes.get(id);
    if (!n) {
      n = { id, label: "", parent: stack[stack.length - 1] || "" };
      nodes.set(id, n);
    }
    const label = m[2] ? mermaidLabel(m[2]) : "";
    if (label && !n.label) n.label = label;
    return id;
  };
  let lines = text.split("\n");
  if (lines.find((l) => l.trim())?.trim() === "---") {
    const start = lines.findIndex((l) => l.trim() === "---");
    const end = lines.findIndex((l, i) => i > start && l.trim() === "---");
    if (end > start) {
      const t = lines.slice(start + 1, end).map((l) => /^\s*title\s*:\s*(.+)$/i.exec(l)).find(Boolean);
      if (t) title = unquote(t[1]);
      lines = lines.slice(end + 1);
    }
  }
  for (const line of lines) {
    for (let stmt of line.replace(/%%.*$/, "").split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
      stmt = stmt.trim();
      if (!stmt || /^(?:graph|flowchart)\b(?!\s*:)/i.test(stmt) || /^(?:classDef|class|style|linkStyle|click|direction|accTitle|accDescr)\b/.test(stmt)) continue;
      let m;
      if ((m = /^title\s*:?\s+(.+)$/i.exec(stmt))) {
        title = unquote(m[1]);
        continue;
      }
      if ((m = /^subgraph\s+(.*)$/i.exec(stmt))) {
        const s = m[1].trim();
        const idm = /^([A-Za-z0-9_][\w-]*)\s*(\[.*\])?$/.exec(s);
        const label = idm ? (idm[2] ? mermaidLabel(idm[2]) : idm[1]) : mermaidLabel(s);
        const id = ourId(idm ? idm[1] : slugId(label));
        const n = nodes.get(id) || { id, label: "", parent: stack[stack.length - 1] || "" };
        n.label = n.label || label;
        n.group = true;
        nodes.set(id, n);
        stack.push(id);
        continue;
      }
      if (/^end$/i.test(stmt)) {
        stack.pop();
        continue;
      }
      // "A -- text --> B" to "A -->|text| B".
      stmt = stmt.replace(/\s(--|==|-\.)\s+([^-=.>|\s][^>|]*?)\s+(-->|==>|\.->|---)\s/g, (all, a, lbl) => ` ${a === "-." ? "-.->" : a === "==" ? "==>" : "-->"}|${lbl}| `);
      const parts = stmt.split(/\s*(-\.+->|-\.+-|<?-{2,}>|<?={2,}>|-{3,}|={3,}|--[ox]|~~~)\s*(?:\|([^|]*)\|)?\s*/);
      const groups = [];
      for (let k = 0; k < parts.length; k += 3) groups.push(parts[k].split(/\s*&\s*/).map(touch).filter(Boolean));
      for (let k = 0; k + 1 < groups.length; k += 1) {
        const arrow = parts[3 * k + 1];
        let shape = (parts[3 * k + 2] || "").trim().replace(/^"|"$/g, "");
        let kind = /^-\./.test(arrow) ? "residual" : "data";
        if (EDGE_KIND_WORD[shape.toLowerCase()]) {
          kind = EDGE_KIND_WORD[shape.toLowerCase()];
          shape = "";
        }
        for (const from of groups[k]) for (const to of groups[k + 1]) edges.push(shape ? { from, to, kind, shape } : { from, to, kind });
      }
    }
  }
  const parents = new Set([...nodes.values()].map((n) => n.parent).filter(Boolean));
  const out = [...nodes.values()].map((n) => {
    let label = n.label || n.id;
    const node = { id: n.id, label, kind: "other" };
    if (n.group || parents.has(n.id)) {
      node.kind = "group";
      const r = /^(.*\S)\s+\(?[x×]\s?(\d{1,4})\)?$/i.exec(label);
      if (r) {
        node.label = label = r[1];
        node.repeat = Number(r[2]);
      }
    } else node.kind = resolveKind(label) || resolveKind(n.id) || "other";
    if (n.parent) node.parent = n.parent;
    return node;
  });
  return { title, nodes: out, edges };
}

/** Read a JSON graph (as a small model may write it) into render_dataflow's JSON shape. */
function jsonToGraph(body) {
  let data;
  try {
    data = JSON.parse(body);
  } catch (e1) {
    try {
      data = JSON.parse(body.replace(/[“”]/g, '"').replace(/,(\s*[}\]])/g, "$1").replace(/^\s*\/\/.*$/gm, ""));
    } catch {
      return { error: `the graph looks like JSON but is not valid JSON (${String(e1.message).slice(0, 80)}); send graph text, one line per node or edge` };
    }
  }
  if (typeof data === "string") return { text: data };
  if (data && typeof data.graph === "string") return { text: data.graph };
  if (data && data.graph && typeof data.graph === "object") data = { title: data.title, ...data.graph };
  if (Array.isArray(data)) data = { nodes: data };
  const rawNodes = data && (data.nodes ?? data.components ?? data.layers);
  if (!rawNodes || typeof rawNodes !== "object") return { error: 'the graph is JSON with no "nodes" list; send graph text, one line per node or edge' };
  const notes = [];
  const nodes = [];
  const taken = new Set();
  const idOf = new Map();
  const str = (v) => (v === undefined || v === null ? "" : typeof v === "object" ? "" : String(v).trim());
  const pid = (v) => {
    const m = /p?\s*(\d{1,4})/i.exec(str(v));
    return m ? `p${Number(m[1])}` : "";
  };
  const guessed = [];
  const walk = (list, parent) => {
    const items = Array.isArray(list) ? list : Object.entries(list).map(([k, v]) => (v && typeof v === "object" ? { id: k, ...v } : { id: k, label: str(v) }));
    for (const raw0 of items) {
      const raw = typeof raw0 === "string" ? { label: raw0 } : raw0 && typeof raw0 === "object" ? raw0 : null;
      if (!raw) continue;
      const rawId = str(raw.id ?? raw.key ?? raw.name ?? raw.label);
      const label = str(raw.label ?? raw.name ?? raw.title ?? raw.text) || rawId;
      if (!rawId && !label) continue;
      const id = ID_RE.test(rawId) && !taken.has(rawId) ? rawId : slugId(rawId || label, taken);
      taken.add(id);
      if (rawId) idOf.set(rawId, id);
      const kids = raw.children ?? raw.nodes ?? raw.contains ?? raw.parts;
      const rawKind = str(raw.kind ?? raw.type ?? raw.category ?? raw.layer_type);
      let kind = resolveKind(rawKind);
      if (!kind) {
        kind = kids && typeof kids === "object" ? "group" : resolveKind(label) || "other";
        if (rawKind) guessed.push(rawKind);
      } else if (rawKind && kind !== rawKind.toLowerCase()) guessed.push(`${rawKind}->${kind}`);
      const node = { id, label: label.slice(0, LIMITS.label), kind };
      const p = str(raw.parent ?? raw.parent_id ?? raw.parentId ?? raw.group) || parent;
      if (p) node.parent = p;
      const rep = Number(/\d+/.exec(str(raw.repeat ?? raw.repeats ?? raw.times ?? raw.count ?? raw.num_layers))?.[0]);
      if (rep > 1) node.repeat = rep;
      const params = raw.params ?? raw.hyperparameters ?? raw.parameters ?? raw.config;
      if (params && typeof params === "object") node.params = Object.entries(params).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(", ");
      else if (str(params)) node.params = str(params);
      const detail = str(raw.detail ?? raw.description ?? raw.desc ?? raw.summary);
      if (detail) node.detail = detail;
      let q = raw.quote ?? raw.anchor ?? raw.evidence ?? raw.citation;
      let qPid = raw.passage_id ?? raw.passageId ?? raw.passage ?? raw.source ?? raw.cite;
      if (q && typeof q === "object") {
        qPid = qPid ?? q.passage_id ?? q.passageId ?? q.passage;
        q = q.quote ?? q.text ?? q.anchor;
      }
      if (str(q)) node.quote = unquoteAnchor(str(q));
      if (pid(qPid)) node.passage_id = pid(qPid);
      nodes.push(node);
      if (kids && typeof kids === "object") walk(kids, id);
    }
  };
  walk(rawNodes, "");
  const labelOf = new Map(nodes.map((n) => [n.label.toLowerCase(), n.id]));
  const ref = (v) => {
    const s = str(v);
    return idOf.get(s) ?? (nodes.some((n) => n.id === s) ? s : labelOf.get(s.toLowerCase()) ?? s);
  };
  for (const n of nodes) if (n.parent) n.parent = ref(n.parent);
  const edges = [];
  for (const e of data.edges ?? data.links ?? data.connections ?? data.flows ?? []) {
    let from;
    let to;
    let shape = "";
    let kind = "data";
    if (typeof e === "string") {
      const parts = normalizeArrows(e).split(OP_SPLIT);
      if (parts.length < 3) continue;
      for (let k = 0; k + 2 < parts.length; k += 2) edges.push({ from: ref(parts[k]), to: ref(parts[k + 2].split(":")[0]), kind: EDGE_OPS[parts[k + 1]] });
      continue;
    }
    if (Array.isArray(e)) [from, to, shape = ""] = e;
    else if (e && typeof e === "object") {
      from = e.from ?? e.source ?? e.src ?? e.input;
      to = e.to ?? e.target ?? e.dst ?? e.output;
      shape = str(e.shape ?? e.label ?? e.tensor ?? e.data);
      const k = str(e.kind ?? e.type).toLowerCase();
      kind = EDGE_KINDS.includes(k) ? k : EDGE_KIND_WORD[k] || "data";
    }
    if (!str(from) || !str(to)) continue;
    const edge = { from: ref(from), to: ref(to), kind };
    if (str(shape)) edge.shape = str(shape);
    edges.push(edge);
  }
  if (guessed.length) notes.push(`kinds read: ${[...new Set(guessed)].slice(0, 6).join(", ")}`);
  const title = str(data.title ?? data.name ?? data.model);
  return { graph: { title, nodes, edges }, notes };
}

/** Strip markdown a model may wrap lines in: list markers, numbering, bold, backticks. */
function cleanLine(raw, tabWidth) {
  const ws = /^[ \t]*/.exec(raw)[0];
  let indent = 0;
  for (const c of ws) indent += c === "\t" ? tabWidth : 1;
  let body = raw.trim();
  let cleaned = false;
  const marker = /^(?:[-*•+]|\d{1,3}[.)])\s+(?=\S)/.exec(body);
  if (marker && !/^-+>/.test(body)) {
    body = body.slice(marker[0].length);
    cleaned = true;
  }
  if (/\*\*|`/.test(body) && !COMMENT_LINE.test(body)) {
    body = body.replace(/\*\*|`/g, "").trim();
    cleaned = true;
  }
  // A trailing // comment (not part of a URL).
  body = body.replace(/(?<!:)\s+\/\/\s.*$/, "").trim();
  return { indent, body, cleaned };
}

/**
 * Parse the line DSL into render_dataflow's JSON shape. Draws what it can: bad lines,
 * edges to unknown nodes and broken parents are dropped and reported, never fatal.
 * Forgiving: JSON or Mermaid input, code fences with prose around them, markdown list
 * markers, kind synonyms, other arrow, repeat, params and citation spellings and edges that
 * name nodes by label are read and reported in warnings, which do not stop a clean drawing.
 *
 * :param text: DSL text, optionally inside a ``` code fence.
 * :return: {ok, graph: {title, nodes, edges}, errors: [{line, text, message}],
 *   warnings: [{line, text, message}]}
 */
export function parseDsl(text) {
  const pre = coerceGraphText(text);
  if (pre.error) {
    return { ok: false, graph: { title: "", nodes: [], edges: [] }, errors: [{ line: 0, text: "", message: pre.error }], warnings: pre.warnings };
  }
  const out = parseLines(pre.text);
  out.warnings = [...pre.warnings, ...out.warnings];
  return out;
}

function parseLines(text) {
  const graph = { title: "", nodes: [], edges: [] };
  const errors = [];
  const warnings = [];
  const entry = (line, raw, message) => ({ line, text: String(raw).trim().slice(0, 120), message: `line ${line}: ${message}` });
  const fail = (line, raw, message) => errors.push(entry(line, raw, message));
  const warn = (line, raw, message) => warnings.push(entry(line, raw, message));
  const firstLine = new Map();
  const parents = new Map();
  const edges = [];
  const stack = [];
  const rawLines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const tabWidth = tabWidthOf(rawLines);
  const items = [];
  const cleanedLines = [];
  rawLines.forEach((raw, i) => {
    const { indent, body, cleaned } = cleanLine(raw, tabWidth);
    if (cleaned && body) cleanedLines.push(i + 1);
    for (const part of splitStatements(body)) items.push({ ln: i + 1, raw, indent, body: part, ...classify(part) });
  });
  if (cleanedLines.length) warn(cleanedLines[0], rawLines[cleanedLines[0] - 1], `removed markdown (list markers, bold, backticks) from ${cleanedLines.length} line(s)`);
  // "Encoder:" over indented node lines is a group header.
  items.forEach((it, k) => {
    if (it.type !== "label-colon") return;
    const next = items.slice(k + 1).find((x) => x.type !== "skip");
    if (next && next.indent > it.indent && ["node", "weak"].includes(next.type)) it.type = "group-header";
  });
  const strong = items.map((it, k) => (["title", "node", "edge", "group-header"].includes(it.type) ? k : -1)).filter((k) => k >= 0);
  const first = strong.length ? strong[0] : Infinity;
  const lastStrong = strong.length ? strong[strong.length - 1] : -1;
  const addNode = (it, body, extraNote) => {
    const { node, explicitParent, error, notes } = parseNodeLine(body);
    if (error) fail(it.ln, it.raw, error);
    if (!node) return;
    if (extraNote) notes.unshift(extraNote);
    if (firstLine.has(node.id)) {
      const prev = graph.nodes.find((n) => n.id === node.id);
      if (prev && prev.label.toLowerCase() === node.label.toLowerCase() && prev.kind === node.kind) {
        for (const k of ["repeat", "params", "detail", "quote", "passage_id"]) if (prev[k] === undefined && node[k] !== undefined) prev[k] = node[k];
        warn(it.ln, it.raw, `"${node.id}" repeats line ${firstLine.get(node.id)}; merged`);
      } else fail(it.ln, it.raw, `duplicate id "${node.id}" (first on line ${firstLine.get(node.id)}); line skipped`);
      return;
    }
    for (const n of notes) warn(it.ln, it.raw, n);
    while (stack.length && stack[stack.length - 1].indent >= it.indent) stack.pop();
    const indentParent = stack.length ? stack[stack.length - 1].id : "";
    stack.push({ indent: it.indent, id: node.id });
    firstLine.set(node.id, it.ln);
    parents.set(node.id, { explicitParent, indentParent, ln: it.ln, raw: it.raw });
    graph.nodes.push(node);
  };
  items.forEach((it, k) => {
    const { ln, raw, body } = it;
    const outside = k < first || k > lastStrong;
    if (it.type === "skip") return;
    if (it.type === "title") {
      if (graph.title) fail(ln, raw, "the title is already set; give one title line");
      else graph.title = unquote(body.replace(/^title\s*[:=]?\s*/i, "")).slice(0, LIMITS.title);
      return;
    }
    if (it.type === "header") {
      warn(ln, raw, "section label ignored");
      return;
    }
    if (it.type === "group-header") {
      const id = ID_RE.test(it.label) ? it.label : slugId(it.label, firstLine);
      addNode(it, `${id}: ${it.label} [group]`, `"${it.label}:" holds the indented lines below; drawn as group "${id}"`);
      return;
    }
    if (it.type === "label-colon") {
      warn(ln, raw, outside ? "text before or after the graph ignored" : "section label ignored");
      return;
    }
    if (it.type === "other") {
      if (outside && strong.length) warn(ln, raw, "text before or after the graph ignored");
      else fail(ln, raw, LINE_HINT);
      return;
    }
    if (it.type === "weak" && outside && strong.length) {
      const label = it.rest.trim();
      const plausible = /^[a-z][\w-]*$/.test(it.id) && label.split(/\s+/).length <= 6 && !/[.!?]$/.test(label) && resolveKind(label);
      if (!plausible) {
        warn(ln, raw, "text before or after the graph ignored");
        return;
      }
    }
    if (it.type === "edge") {
      const { hops, refs } = parseEdgeLine(body);
      if (refs.some((r) => !r) || hops.length === 0) {
        fail(ln, raw, `edge has "${refs.find((r) => !r) ?? refs[0] ?? ""}" where a node id belongs; expected "a -> b : shape"`);
        return;
      }
      for (const e of hops) edges.push({ e, ln, raw });
      return;
    }
    if (it.slugHead !== undefined) {
      const id = slugId(it.slugHead, firstLine);
      const rest = it.rest.trim();
      const lead = rest.startsWith("[") ? `${it.slugHead} ` : "";
      addNode(it, `${id}: ${lead}${rest}`, `"${it.slugHead}" is not an id (letters, digits, _ and -); used id "${id}"`);
      return;
    }
    if (it.bareLabel !== undefined) {
      const id = slugId(it.bareLabel, firstLine);
      addNode(it, `${id}: ${it.bareLabel} ${it.rest}`, `no "id:" before the label; used id "${id}"`);
      return;
    }
    addNode(it, body);
  });
  // Parents: an explicit ^parent must name a node; then no loops.
  for (const n of graph.nodes) {
    const p = parents.get(n.id);
    let parent = p.indentParent;
    if (p.explicitParent) {
      if (firstLine.has(p.explicitParent) && p.explicitParent !== n.id) parent = p.explicitParent;
      else fail(p.ln, p.raw, `^${p.explicitParent} is not a node id${parent ? `; nested under "${parent}" by indentation instead` : ""}`);
    }
    if (parent) n.parent = parent;
  }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const n of graph.nodes) {
    const seen = new Set([n.id]);
    for (let p = n.parent; p; p = byId.get(p).parent) {
      if (seen.has(p)) {
        const at = parents.get(n.id);
        fail(at.ln, at.raw, `the parents of "${n.id}" form a loop; "${n.id}" moved to the top level`);
        delete n.parent;
        break;
      }
      seen.add(p);
    }
  }
  // Reorder keys so nodes read like the JSON form.
  graph.nodes = graph.nodes.map((n) => {
    const out = { id: n.id, label: n.label, kind: n.kind };
    for (const k of ["parent", "repeat", "params", "detail", "quote", "passage_id"]) if (n[k] !== undefined) out[k] = n[k];
    return out;
  });
  // Edges: refs are ids, or else a node's id in other case, its exact label, or its label as an id.
  const lower = new Map();
  const labels = new Map();
  const flat = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
  for (const n of graph.nodes) {
    lower.set(n.id.toLowerCase(), lower.has(n.id.toLowerCase()) ? null : n.id);
    labels.set(flat(n.label), labels.has(flat(n.label)) ? null : n.id);
  }
  const resolveOne = (r) => {
    if (firstLine.has(r)) return r;
    const mer = /^([A-Za-z][\w-]*)\s*[[({].*[\])}]$/.exec(r);
    if (mer && firstLine.has(mer[1])) return mer[1];
    return lower.get(r.toLowerCase()) || labels.get(flat(r)) || (firstLine.has(slugId(r)) ? slugId(r) : "") || "";
  };
  const resolve = (r) => {
    const one = resolveOne(r);
    if (one) return [one];
    const pieces = r.split(/\s*(?:,|&|\band\b)\s*/).filter(Boolean);
    if (pieces.length > 1) {
      const ids = pieces.map(resolveOne);
      if (ids.every(Boolean)) return ids;
    }
    return null;
  };
  const edgeKeys = new Set();
  for (const { e, ln, raw } of edges) {
    const from = resolve(e.from);
    const to = resolve(e.to);
    if (!from || !to) {
      fail(ln, raw, `edge ${e.from} -> ${e.to} names "${!from ? e.from : e.to}", which is not a node`);
      continue;
    }
    for (const [ref, ids] of [[e.from, from], [e.to, to]]) {
      if (ids.length !== 1 || ids[0] !== ref) warn(ln, raw, `"${ref}" read as ${ids.map((i) => `"${i}"`).join(", ")}`);
    }
    for (const f of from) {
      for (const t of to) {
        const out = { from: f, to: t, kind: e.kind };
        if (e.shape) out.shape = e.shape;
        const key = `${f}>${t}>${e.kind}>${e.shape || ""}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        graph.edges.push(out);
      }
    }
  }
  if (!graph.title) {
    const roots = graph.nodes.filter((n) => !n.parent);
    if (roots.length === 1 && graph.nodes.length > 1) {
      graph.title = roots[0].label.slice(0, LIMITS.title);
      warnings.push({ line: 0, text: "", message: `no title line; used "${graph.title}"` });
    }
  }
  errors.sort((a, b) => a.line - b.line);
  warnings.sort((a, b) => a.line - b.line);
  return { ok: graph.nodes.length > 0, graph, errors, warnings };
}

function dslText(text) {
  return String(text)
    .replace(/\s+/g, " ")
    .replace(/@\s*(?=p?\d|\?)/gi, "at ")
    .replace(/([[(])\s*(p)(\d)/gi, "$1$2 $3")
    .replace(/#(?=p\d)/gi, "# ")
    .trim();
}

/**
 * Write a graph (render_dataflow JSON or a normalized graph) as DSL text that parseDsl
 * reads back to the same graph. Keeps node order; nests by indentation where it can.
 */
export function toDsl(graph) {
  const lines = [];
  if (graph.title) lines.push(`title ${dslText(graph.title)}`);
  const stack = [];
  for (const n of graph.nodes) {
    const parent = n.parent || "";
    let explicit = false;
    if (!parent) stack.length = 0;
    else {
      const at = stack.lastIndexOf(parent);
      if (at >= 0) stack.length = at + 1;
      else {
        stack.length = 0;
        explicit = true;
      }
    }
    let line = `${" ".repeat(stack.length)}${n.id}: ${dslText(n.label || n.id)} [${n.kind || "other"}]`;
    if (explicit) line += ` ^${parent}`;
    if (n.repeat > 1) line += ` x${n.repeat}`;
    if (n.params) line += ` {${dslText(n.params).replace(/[{}]/g, "")}}`;
    if (n.detail) line += ` | ${dslText(n.detail)}`;
    const quote = n.anchor || n.quote;
    const pid = n.passage_id || n.passageId;
    if (quote) line += ` @${pid || "?"} ${dslText(quote)}`;
    else if (pid) line += ` @${pid}`;
    lines.push(line);
    stack.push(n.id);
  }
  const edges = graph.edges || [];
  for (let i = 0; i < edges.length; i += 1) {
    let cur = edges[i];
    let line = `${cur.from} ${OP_OF_KIND[cur.kind] || "->"} ${cur.to}`;
    while (!cur.shape && edges[i + 1] && edges[i + 1].from === cur.to) {
      cur = edges[i + 1];
      i += 1;
      line += ` ${OP_OF_KIND[cur.kind] || "->"} ${cur.to}`;
    }
    if (cur.shape) line += ` : ${dslText(cur.shape)}`;
    lines.push(line);
  }
  return `${lines.join("\n")}\n`;
}

export function categoryOf(kind) {
  return KINDS[kind] || "other";
}

/**
 * Check a graph from the agent and attach grounding. Refuses only what cannot be drawn.
 * A node whose quote is missing or not found in the paper is kept but marked inferred.
 * A found quote is checked against its cited passage_id first; the node keeps the agent's
 * words in anchor and gets the whole source sentence as quote. report.citation_mismatch
 * lists nodes whose words were found in another passage than the one cited.
 *
 * :param graph: The render_dataflow arguments (or parseDsl's graph).
 * :param paper: The loaded Paper, or null.
 * :return: {ok: true, graph, report} or {ok: false, reason}
 */
export function normalizeGraph(graph, paper) {
  if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    return { ok: false, reason: "The graph has no nodes." };
  }
  const ids = new Set();
  const nodes = [];
  for (const raw of graph.nodes) {
    const id = String(raw.id || "").trim();
    if (!id) return { ok: false, reason: "A node has no id." };
    if (ids.has(id)) return { ok: false, reason: `Duplicate node id "${id}". Give each node its own id.` };
    ids.add(id);
    nodes.push({
      id,
      label: String(raw.label || id).trim().slice(0, LIMITS.label),
      kind: KINDS[raw.kind] ? raw.kind : "other",
      parent: raw.parent ? String(raw.parent).trim() : null,
      repeat: Number.isInteger(raw.repeat) && raw.repeat > 1 ? raw.repeat : null,
      params: raw.params ? String(raw.params).trim() : "",
      detail: raw.detail ? String(raw.detail).trim() : "",
      quote: raw.quote ? String(raw.quote).trim() : "",
      anchor: raw.quote ? String(raw.quote).trim() : "",
      passageId: raw.passage_id ? String(raw.passage_id).trim().replace(/^@?\s*p?\s*(\d{1,5})$/i, "p$1") : "",
    });
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    if (n.parent && !byId.has(n.parent)) {
      return { ok: false, reason: `Node "${n.id}" names parent "${n.parent}", which is not a node. Add the group node or drop parent.` };
    }
    if (n.parent === n.id) return { ok: false, reason: `Node "${n.id}" is its own parent.` };
  }
  for (const n of nodes) {
    const seen = new Set([n.id]);
    let p = n.parent;
    while (p) {
      if (seen.has(p)) return { ok: false, reason: `The parents of "${n.id}" form a loop.` };
      seen.add(p);
      p = byId.get(p).parent;
    }
  }
  const edges = [];
  const edgeKeys = new Set();
  for (const raw of graph.edges || []) {
    const from = String(raw.from || "").trim();
    const to = String(raw.to || "").trim();
    if (!byId.has(from) || !byId.has(to)) {
      return { ok: false, reason: `Edge ${from} -> ${to} names a node that does not exist.` };
    }
    if (from === to) continue;
    const key = `${from}>${to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push({ id: `e${edges.length + 1}`, from, to, shape: raw.shape ? String(raw.shape).trim() : "", kind: EDGE_KINDS.includes(raw.kind) ? raw.kind : "data" });
  }
  // Grounding: a node counts as cited only when its quote is really in the paper. The
  // agent's words stay in anchor; quote becomes the whole sentence they come from.
  const downgraded = [];
  const mismatched = [];
  for (const n of nodes) {
    n.grounded = false;
    if (n.quote && paper) {
      const hit = paper.verifyQuote(n.quote, n.passageId || undefined);
      if (hit.found) {
        n.grounded = true;
        if (hit.sentence) n.quote = hit.sentence;
        if (hit.mismatch) mismatched.push(n.id);
        n.passageId = hit.passageId || n.passageId;
        n.page = hit.page || null;
        n.section = hit.sectionId ? paper.sectionLabel(hit.sectionId) : "";
      } else {
        downgraded.push(n.id);
      }
    }
    if (!n.grounded && n.passageId && paper && !paper.passage(n.passageId)) n.passageId = "";
    if (!n.grounded && n.passageId && paper) {
      const p = paper.passage(n.passageId);
      n.page = p.page;
      n.section = paper.sectionLabel(p.sectionId);
    }
  }
  const out = { title: String(graph.title || "Data flow").slice(0, LIMITS.title), nodes, edges };
  const childCount = countChildren(out);
  const leaves = nodes.filter((n) => !childCount.get(n.id));
  const report = {
    nodes: nodes.length,
    edges: edges.length,
    grounded: leaves.filter((n) => n.grounded).length,
    inferred: leaves.filter((n) => !n.grounded).map((n) => n.id),
    quotes_not_found: downgraded,
    citation_mismatch: mismatched,
    max_depth: maxDepth(out),
  };
  return { ok: true, graph: out, report };
}

export function countChildren(graph) {
  const counts = new Map();
  for (const n of graph.nodes) if (n.parent) counts.set(n.parent, (counts.get(n.parent) || 0) + 1);
  return counts;
}

export function depthOf(graph, id) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  let d = 0;
  let p = byId.get(id)?.parent;
  while (p) {
    d += 1;
    p = byId.get(p)?.parent;
  }
  return d;
}

export function maxDepth(graph) {
  return graph.nodes.reduce((m, n) => Math.max(m, depthOf(graph, n.id)), 0);
}

export function ancestors(graph, id) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = [];
  let p = byId.get(id)?.parent;
  while (p) {
    out.push(p);
    p = byId.get(p)?.parent;
  }
  return out;
}

/**
 * Work out what to draw: which groups are open, which nodes show, and the edges between
 * them. An edge into a closed group's child is drawn to the closed group instead.
 *
 * :param graph: A normalized graph.
 * :param expanded: Set of open group ids.
 * :return: {nodes: [{...node, compound, collapsed, hidden}], edges: [{...edge, from, to, merged}]}
 */
export function visibleGraph(graph, expanded) {
  const children = countChildren(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // A node shows when every ancestor is open.
  const shownAs = new Map();
  for (const n of graph.nodes) {
    let target = n.id;
    for (const a of ancestors(graph, n.id).reverse()) {
      if (!expanded.has(a)) {
        target = a;
        break;
      }
    }
    shownAs.set(n.id, target);
  }
  const nodes = [];
  for (const n of graph.nodes) {
    if (shownAs.get(n.id) !== n.id) continue;
    const kids = children.get(n.id) || 0;
    nodes.push({ ...n, compound: kids > 0 && expanded.has(n.id), collapsed: kids > 0 && !expanded.has(n.id), childCount: kids });
  }
  const edges = [];
  const seen = new Map();
  for (const e of graph.edges) {
    const from = shownAs.get(e.from);
    const to = shownAs.get(e.to);
    if (from === to) continue;
    // Skip edges between a node and its own open ancestor group.
    if (ancestors(graph, to).includes(from) || ancestors(graph, from).includes(to)) continue;
    const key = `${from}>${to}`;
    if (seen.has(key)) {
      seen.get(key).merged += 1;
      continue;
    }
    const edge = { ...e, id: `v${edges.length + 1}`, from, to, merged: 1, original: e.id };
    if (from !== e.from || to !== e.to) edge.shape = e.shape && byId.get(e.from) && byId.get(e.to) ? e.shape : "";
    seen.set(key, edge);
    edges.push(edge);
  }
  return { nodes, edges };
}

/** Groups to open so that everything down to the given depth shows. */
export function expandToDepth(graph, depth) {
  const children = countChildren(graph);
  const open = new Set();
  for (const n of graph.nodes) {
    if (children.get(n.id) && depthOf(graph, n.id) < depth) open.add(n.id);
  }
  return open;
}

/** Order nodes so each comes after the nodes that feed it (cycles broken by input order). */
export function topoOrder(nodes, edges) {
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  const out = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!indeg.has(e.from) || !indeg.has(e.to) || e.kind === "residual") continue;
    indeg.set(e.to, indeg.get(e.to) + 1);
    out.get(e.from).push(e.to);
  }
  const order = [];
  const queue = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const done = new Set();
  while (order.length < nodes.length) {
    if (!queue.length) {
      const next = nodes.find((n) => !done.has(n.id));
      queue.push(next.id);
      indeg.set(next.id, 0);
    }
    const id = queue.shift();
    if (done.has(id)) continue;
    done.add(id);
    order.push(id);
    for (const to of out.get(id)) {
      indeg.set(to, indeg.get(to) - 1);
      if (indeg.get(to) <= 0 && !done.has(to)) queue.push(to);
    }
  }
  return order;
}

function mermaidId(id) {
  return id.replace(/[^A-Za-z0-9_]/g, "_");
}

function mermaidText(text) {
  return String(text).replace(/"/g, "'").replace(/[<>]/g, "");
}

/** Export the whole graph as a Mermaid flowchart, groups as subgraphs. */
export function toMermaid(graph) {
  const children = countChildren(graph);
  const lines = ["flowchart TD"];
  const write = (parent, indent) => {
    for (const n of graph.nodes.filter((x) => (x.parent || null) === parent)) {
      const label = mermaidText(n.repeat ? `${n.label} ×${n.repeat}` : n.label) + (n.grounded ? "" : " (inferred)");
      if (children.get(n.id)) {
        lines.push(`${indent}subgraph ${mermaidId(n.id)}["${label}"]`);
        write(n.id, `${indent}  `);
        lines.push(`${indent}end`);
      } else {
        lines.push(`${indent}${mermaidId(n.id)}["${label}"]`);
      }
    }
  };
  write(null, "  ");
  for (const e of graph.edges) {
    const arrow = e.kind === "residual" || e.kind === "gradient" ? "-.->" : "-->";
    const label = e.shape ? `|"${mermaidText(e.shape)}"|` : "";
    lines.push(`  ${mermaidId(e.from)} ${arrow}${label} ${mermaidId(e.to)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** A plain-text outline of the graph, in data-flow order, for screen readers and copying. */
export function toOutline(graph) {
  const order = topoOrder(graph.nodes, graph.edges);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return order.map((id) => {
    const n = byId.get(id);
    const ins = graph.edges.filter((e) => e.to === id).map((e) => `${byId.get(e.from).label}${e.shape ? ` (${e.shape})` : ""}`);
    return {
      id,
      label: n.label,
      category: CATEGORIES[categoryOf(n.kind)].label,
      depth: depthOf(graph, id),
      from: ins,
      grounded: n.grounded,
      where: n.section || "",
    };
  });
}
