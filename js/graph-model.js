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
const EDGE_HEAD = new RegExp(`^${DSL_ID}\\s*(?:->|~>|=>|\\?>)`);
const EDGE_OPS = { "->": "data", "~>": "residual", "=>": "gradient", "?>": "condition" };
const OP_OF_KIND = { data: "->", residual: "~>", gradient: "=>", condition: "?>" };
const KIND_TOKEN = /\[([A-Za-z][\w-]*)\]/g;
const CITE = /(^|\s)@(p\d+|\?)(?![\w])/;
const LINE_HINT = 'expected "id: Label [kind] ..." or "a -> b : shape"';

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
    if (!out.parent && (m = new RegExp(`^\\^(${DSL_ID})`).exec(s))) out.parent = m[1];
    else if (!out.repeat && (m = /^[x×*](\d{1,4})(?![\w])/.exec(s))) out.repeat = Number(m[1]);
    else if (out.params === undefined && (m = /^\{([^}]*)\}/.exec(s))) out.params = m[1].trim();
    else return null;
    s = s.slice(m[0].length).trim();
  }
  return out;
}

/**
 * Read one node line (without its indentation).
 *
 * :return: {node, explicitParent, error} — node is null when the line cannot be a node.
 */
function parseNodeLine(body) {
  const head = NODE_HEAD.exec(body);
  const id = head[1];
  let rest = head[2];
  const node = { id };
  let quote = "";
  let passageId = "";
  const cite = CITE.exec(rest);
  if (cite) {
    passageId = cite[2] === "?" ? "" : cite[2];
    quote = unquote(rest.slice(cite.index + cite[0].length));
    rest = rest.slice(0, cite.index);
  }
  let chosen = null;
  let last = null;
  for (const m of rest.matchAll(KIND_TOKEN)) {
    last = m;
    const tail = parseNodeTail(rest.slice(m.index + m[0].length));
    if (tail) {
      chosen = { m, tail };
      break;
    }
  }
  let error = "";
  if (!chosen && !last) return { node: null, error: `node "${id}" has no [kind]; ${LINE_HINT}` };
  if (!chosen) {
    const after = rest.slice(last.index + last[0].length).trim();
    chosen = { m: last, tail: { detail: after.replace(/^\|\s*/, "") } };
    error = `could not read "${after.slice(0, 40)}" after [${last[1]}]; expected ^parent, xN, {params} or | detail`;
  }
  const label = rest.slice(0, chosen.m.index).trim();
  node.label = label || id;
  node.kind = chosen.m[1].toLowerCase();
  const t = chosen.tail;
  if (t.repeat) node.repeat = t.repeat;
  if (t.params) node.params = t.params;
  if (t.detail) node.detail = t.detail;
  if (quote) node.quote = quote;
  if (passageId) node.passage_id = passageId;
  return { node, explicitParent: t.parent || "", error };
}

/**
 * Parse the line DSL into render_dataflow's JSON shape. Draws what it can: bad lines,
 * edges to unknown nodes and broken parents are dropped and reported, never fatal.
 *
 * :param text: DSL text, optionally inside a ``` code fence.
 * :return: {ok, graph: {title, nodes, edges}, errors: [{line, text, message}]}
 */
export function parseDsl(text) {
  const graph = { title: "", nodes: [], edges: [] };
  const errors = [];
  const fail = (line, raw, message) => errors.push({ line, text: raw.trim().slice(0, 120), message: `line ${line}: ${message}` });
  const firstLine = new Map();
  const parents = new Map();
  const edges = [];
  const stack = [];
  String(text || "").replace(/\r\n?/g, "\n").split("\n").forEach((raw, i) => {
    const ln = i + 1;
    const body = raw.trim();
    if (!body || body.startsWith("#") || body.startsWith("%%") || body.startsWith("//") || body.startsWith("```")) return;
    if (/^title(?:\s+|\s*:\s*)\S/i.test(body) && !(/^title\s*:/i.test(body) && /\[[A-Za-z][\w-]*\]/.test(body))) {
      if (graph.title) fail(ln, raw, "the title is already set; give one title line");
      else graph.title = unquote(body.replace(/^title\s*:?\s*/i, "")).slice(0, LIMITS.title);
      return;
    }
    if (EDGE_HEAD.test(body)) {
      const colon = body.indexOf(":");
      const chain = colon >= 0 ? body.slice(0, colon) : body;
      const shape = colon >= 0 ? unquote(body.slice(colon + 1)) : "";
      const parts = chain.split(/\s*(->|~>|=>|\?>)\s*/).map((s) => s.trim());
      const bad = parts.filter((p, k) => k % 2 === 0 && !ID_RE.test(p));
      if (bad.length || parts.length < 3) {
        fail(ln, raw, `edge has "${bad[0] ?? ""}" where a node id belongs; expected "a -> b : shape"`);
        return;
      }
      for (let k = 0; k + 2 < parts.length; k += 2) {
        const e = { from: parts[k], to: parts[k + 2], kind: EDGE_OPS[parts[k + 1]] };
        if (shape && k + 3 === parts.length) e.shape = shape;
        edges.push({ e, ln, raw });
      }
      return;
    }
    if (!NODE_HEAD.test(body)) {
      fail(ln, raw, LINE_HINT);
      return;
    }
    const { node, explicitParent, error } = parseNodeLine(body);
    if (error) fail(ln, raw, error);
    if (!node) return;
    if (firstLine.has(node.id)) {
      fail(ln, raw, `duplicate id "${node.id}" (first on line ${firstLine.get(node.id)}); line skipped`);
      return;
    }
    const indent = raw.length - raw.trimStart().length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const indentParent = stack.length ? stack[stack.length - 1].id : "";
    stack.push({ indent, id: node.id });
    firstLine.set(node.id, ln);
    parents.set(node.id, { explicitParent, indentParent, ln, raw });
    graph.nodes.push(node);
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
  for (const { e, ln, raw } of edges) {
    const missing = [e.from, e.to].find((id) => !firstLine.has(id));
    if (missing) fail(ln, raw, `edge ${e.from} -> ${e.to} names "${missing}", which is not a node`);
    else graph.edges.push(e);
  }
  errors.sort((a, b) => a.line - b.line);
  return { ok: graph.nodes.length > 0, graph, errors };
}

function dslText(text) {
  return String(text).replace(/\s+/g, " ").replace(/@(?=p\d|\?)/g, "@ ").trim();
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
      passageId: raw.passage_id ? String(raw.passage_id).trim() : "",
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
