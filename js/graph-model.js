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

export function categoryOf(kind) {
  return KINDS[kind] || "other";
}

/**
 * Check a graph from the agent and attach grounding. Refuses only what cannot be drawn.
 * A node whose quote is missing or not found in the paper is kept but marked inferred.
 *
 * :param graph: The render_dataflow arguments.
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
  // Grounding: a node counts as cited only when its quote is really in the paper.
  const downgraded = [];
  for (const n of nodes) {
    n.grounded = false;
    if (n.quote && paper) {
      const hit = paper.verifyQuote(n.quote);
      if (hit.found) {
        n.grounded = true;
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
