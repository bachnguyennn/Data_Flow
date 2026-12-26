// app.js — the page object. The page's own buttons and the agents' site actions call
// the same operations, so both follow one set of rules. No DOM here: main.js connects
// the view through `ui` hooks, so Node tests can drive the page directly.

import { Paper } from "./paper.js";
import { classifyLink, loadPaperFromLink } from "./paper-link.js";
import { normalizeGraph, expandToDepth, maxDepth, ancestors, countChildren, depthOf, CATEGORIES, categoryOf } from "./graph-model.js";
// Namespace import: parseDsl is read at call time, so this module loads even with an
// older graph-model.js.
import * as GraphModel from "./graph-model.js";

const NOOP_UI = { paper() {}, graph() {}, select() {}, expand() {}, busy() {}, weights() {} };
const HISTORY_LIMIT = 10;

/** Budgets for website_get_method_pack, in characters of passage text (about 4 per token). */
export const PACK_LIMITS = { total: 11000, perSection: 2400, abstract: 600, minFill: 0.5 };
/** Search results: how many by default, at most, and how much of each passage. */
export const SEARCH_LIMITS = { default: 3, max: 6, text: 600 };
const PACK_QUERY = "architecture layer encoder decoder input output embedding attention loss training dataset";
const PACK_RELEVANT = new RegExp(`\\b(?:${[
  "method", "methodology", "model", "architecture", "approach", "framework", "network", "encoder", "decoder",
  "training", "objective", "loss", "data", "dataset", "pre-?processing", "implementation", "set-?up",
  "hyper-?parameter", "attention", "embedding", "layer", "module", "block", "backbone", "output", "inference",
  "pipeline", "pre-?training", "fine-?tuning", "overview",
].join("|")})s?\\b`, "i");
// Never packed: what the drawing does not need. related work, conclusions and the like
// still show in omitted_sections; references and acknowledgements do not.
const PACK_SKIP = /^(abstract|related work|prior work|background and related work|conclusions?|conclusions? and future work|future work|discussion and conclusions?|summary and conclusions?|limitations|broader impacts?|ethics statement|references|bibliography|acknowledg(e)?ments?)\b/i;
const PACK_HIDDEN = /^(abstract|references|bibliography|acknowledg(e)?ments?)\b/i;
const LEVEL_NAMES = ["pipeline", "model", "blocks", "layers"];
/** What render() says when an agent draws from a paper the visitor has since replaced. */
export const STALE_PAPER = "The visitor loaded a different paper while you were working. Read the method pack again.";
/** A Hugging Face repo id, "org/name" (js/weights.js checks it again). */
const HF_REPO = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/;
/** How much of the released module tree the agent gets: lines and depth. */
export const WEIGHTS_OUTLINE = { maxLines: 14, maxDepth: 3 };

/** A short, stable id for one loaded paper: FNV-1a of its title, size and load number. */
function paperIdFor(paper, loads) {
  let h = 0x811c9dc5;
  for (const ch of `${paper.title}|${paper.words}|${loads}`) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `pp${h.toString(36)}`;
}

/** Cut text at a word boundary, marking the cut with an ellipsis. */
function clip(text, max) {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf(" ", max - 1);
  return `${text.slice(0, cut > max * 0.6 ? cut : max - 1)}…`;
}

/** Most characters of board.sketch, so a partner request with it fits the 140 a consent card shows. */
export const SKETCH_LIMIT = 112;

/**
 * The partner sites in data_flow.hocon's link_labels, with the page the guide links to
 * when it passes on their answer (the template's partner rules: "give its link from
 * website_get_paper_overview"). tests/partner.test.mjs keeps the two lists in step.
 */
export const LINKED_SITES = [
  { name: "Sketch Desk", tool: "sketch_desk", page: "https://sketch-desk.vercel.app/", use: "opens the board as an editable whiteboard" },
  { name: "Replication Desk", tool: "replication_desk", page: "https://replication-desk.pages.dev/", use: "rechecks reported statistics and seed noise" },
];

/**
 * The board as one short line of boxes and arrows, such as "Transformer: Corpus > Encoder
 * x6 > Decoder x6 > Softmax", for asking a whiteboard site to draw it. Starts from the
 * top-level stages and opens groups while the line stays within `budget` characters.
 * Only data-path arrows are kept, lifted to the boxes shown.
 */
export function sketchOutline(graph, budget = SKETCH_LIMIT) {
  if (!graph || !graph.nodes.length) return "";
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const kids = new Map();
  for (const n of graph.nodes) {
    const p = n.parent || null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(n.id);
  }
  const name = (id) => {
    const n = byId.get(id);
    const label = String(n.label).replace(/[>;:]/g, " ").replace(/\s+/g, " ").trim();
    return clip(label, 24) + (n.repeat ? ` x${n.repeat}` : "");
  };
  const render = (shown) => {
    const set = new Set(shown);
    const lift = (id) => {
      let cur = id;
      while (cur && !set.has(cur)) cur = byId.get(cur)?.parent || null;
      return cur;
    };
    const out = new Map(shown.map((id) => [id, []]));
    const indeg = new Map(shown.map((id) => [id, 0]));
    const seen = new Set();
    for (const e of graph.edges) {
      if (e.kind !== "data") continue;
      const a = lift(e.from);
      const b = lift(e.to);
      if (!a || !b || a === b || seen.has(`${a}>${b}`)) continue;
      seen.add(`${a}>${b}`);
      out.get(a).push(b);
      indeg.set(b, indeg.get(b) + 1);
    }
    const used = new Set();
    const mentioned = new Set();
    const chains = [];
    const heads = [...shown.filter((id) => indeg.get(id) === 0), ...shown];
    for (const head of heads) {
      let cur = head;
      const chain = [cur];
      for (;;) {
        const next = out.get(cur).find((to) => !used.has(`${cur}>${to}`));
        if (!next) break;
        used.add(`${cur}>${next}`);
        chain.push(next);
        cur = next;
        if (chain.length > shown.length + 1) break;
      }
      if (chain.length > 1) {
        chains.push(chain);
        chain.forEach((id) => mentioned.add(id));
      }
    }
    const lone = shown.filter((id) => !mentioned.has(id)).map((id) => [id]);
    const body = [...chains, ...lone].map((c) => c.map(name).join(" > ")).join("; ");
    return graph.title ? `${graph.title}: ${body}` : body;
  };
  let shown = kids.get(null) || [];
  let text = render(shown);
  let opened = true;
  while (opened) {
    opened = false;
    for (const id of shown) {
      if (!kids.get(id)) continue;
      const next = shown.flatMap((x) => (x === id ? kids.get(id) : [x]));
      const t = render(next);
      if (t.length <= budget) {
        shown = next;
        text = t;
        opened = true;
        break;
      }
    }
  }
  return clip(text, budget);
}

/**
 * The part of a checkReleasedWeights result an agent needs, phrased as what the released
 * weights show: repo and link, parameter count, a short folded outline, matched nodes,
 * stacked-block counts against the graph, config facts and a one-line summary.
 *
 * :param r: checkReleasedWeights's result.
 * :param W: the js/weights.js module (fmtParams, treeOutline).
 * :param graph: the board's graph, or null.
 */
function compactWeights(r, W, graph) {
  if (!r.ok) {
    return {
      ok: false,
      reason: r.reason,
      candidates: (r.candidates || []).slice(0, 3).map((c) => `${c.repo} (${c.relation})`),
      note: r.candidates && r.candidates.length ? "Pass one of these as repo only if the visitor names it or agrees it is the paper's model." : undefined,
    };
  }
  const w = r.weights;
  const c = r.comparison;
  const label = (id) => (graph && graph.nodes.find((n) => n.id === id)?.label) || id;
  const params = `${W.fmtParams(w.params)}${w.params_complete ? "" : " (some shards not read)"}`;
  const out = {
    ok: true,
    repo: r.repo,
    link: `https://huggingface.co/${r.repo}`,
    params,
    outline: W.treeOutline(w, WEIGHTS_OUTLINE),
  };
  const bits = [`${r.repo} has ${params} parameters`];
  if (c) {
    out.matches = c.matches.slice(0, 10).map((m) => `${m.nodeId} = ${m.module}`);
    if (c.repeats_agree.length) out.repeats_agree = c.repeats_agree.map((x) => `${x.nodeId} x${x.repeat} (${x.module})`);
    if (c.repeats_differ.length) out.repeats_differ = c.repeats_differ.map((x) => `${x.nodeId}: graph x${x.graphRepeat}, weights x${x.weightsRepeat} (${x.module})`);
    if (c.repeats_missing.length) out.repeats_missing = c.repeats_missing.map((x) => `${x.nodeId}: weights x${x.weightsRepeat} (${x.module}), graph gives no count`);
    for (const x of c.repeats_agree) bits.push(`${x.module} stacked ${x.repeat} times, as drawn for "${label(x.nodeId)}"`);
    for (const x of c.repeats_differ) bits.push(`${x.module} stacked ${x.weightsRepeat} times where the graph says x${x.graphRepeat} for "${label(x.nodeId)}"`);
    for (const x of c.repeats_missing) bits.push(`${x.module} stacked ${x.weightsRepeat} times; the graph gives no count for "${label(x.nodeId)}"`);
    const differ = c.config_facts.filter((f) => f.graph && !f.graph.agrees);
    for (const f of differ.slice(0, 2)) bits.push(`${f.key} = ${f.value} where the graph says ${f.graph.text} on ${f.graph.nodeId}`);
    bits.push(`${c.matches.length} drawn node${c.matches.length === 1 ? "" : "s"} match a released module`);
  }
  const config = (c ? c.config_facts : []).map((f) => `${f.key}=${f.value}${f.graph ? (f.graph.agrees ? " (agrees with graph)" : ` (graph: ${f.graph.text})`) : ""}`);
  if (!c && w.config) {
    for (const k of ["model_type", "hidden_size", "num_hidden_layers", "num_attention_heads", "intermediate_size", "patch_size", "image_size", "vocab_size"]) {
      if (w.config[k] !== undefined) config.push(`${k}=${w.config[k]}`);
    }
  }
  if (config.length) out.config = config.slice(0, 8);
  out.summary = clip(`The released weights show ${bits.join("; ")}.`, 320);
  out.note = "These facts come from the released checkpoint, not the paper: name the repo, never cite them as @pN.";
  return out;
}

export class DataFlowPage {
  constructor() {
    this.paper = null;
    this.graph = null;
    this.report = null;
    this.history = [];
    this.expanded = new Set();
    this.level = 0;
    this.selected = null;
    this.version = 0;
    // Counts paper loads, so loading the same paper twice still gives a new paper_id.
    this.loads = 0;
    this.paperId = null;
    this.ui = NOOP_UI;
    // Passage ids whose text an agent already got in this task, so search does not send
    // them again. Reset when a task starts over: paper load, overview, method pack, render.
    this.shown = new Set();
    // The last released-weights check (checkWeights), for the view.
    this.weights = null;
  }

  /** Load a parsed paper. Clears any graph from an earlier paper. */
  loadPaper(paper) {
    if (!(paper instanceof Paper) || paper.passages.length === 0) {
      return { ok: false, reason: "No readable text was found. If the PDF is a scan, paste the text instead." };
    }
    this.paper = paper;
    this.loads += 1;
    this.paperId = paperIdFor(paper, this.loads);
    this.paperLink = null;
    this.graph = null;
    this.report = null;
    this.history = [];
    this.expanded = new Set();
    this.selected = null;
    this.shown = new Set();
    this.version += 1;
    this.clearWeights();
    this.ui.paper(this.paperSummary());
    this.ui.graph(null);
    return { ok: true, paper: this.paperSummary() };
  }

  loadText(text, meta = {}) {
    const clean = String(text || "").trim();
    if (clean.length < 200) {
      return { ok: false, reason: "That text is too short to be a paper. Paste at least the method section (200+ characters)." };
    }
    return this.loadPaper(new Paper(clean, { source: meta.source || "pasted text", title: meta.title }));
  }

  /**
   * Load a paper from a pasted arXiv link or id, or a PDF link whose host allows browser
   * access. Replaces the current paper and graph.
   */
  async loadLink(input, onStep = () => {}) {
    const link = classifyLink(input);
    if (link.kind === "none") return { ok: false, reason: "That is not a link or an arXiv id. Paste an arXiv link or id, or a PDF link." };
    this.ui.busy(true, `Fetching ${link.label}…`);
    try {
      const { loadPdfjs } = await import("./pdf.js");
      const r = await loadPaperFromLink(input, loadPdfjs, (msg) => { this.ui.busy(true, msg); onStep(msg); });
      if (!r.ok) return r;
      const loaded = this.loadPaper(r.paper);
      if (!loaded.ok) return loaded;
      this.paperLink = r.link;
      this.ui.paper(this.paperSummary());
      return { ok: true, paper: this.paperSummary() };
    } finally {
      this.ui.busy(false);
    }
  }

  clearPaper() {
    this.paper = null;
    this.paperId = null;
    this.graph = null;
    this.report = null;
    this.history = [];
    this.selected = null;
    this.shown = new Set();
    this.version += 1;
    this.clearWeights();
    this.ui.paper(null);
    this.ui.graph(null);
    return { ok: true };
  }

  paperSummary() {
    const p = this.paper;
    if (!p) return null;
    const link = this.paperLink && this.paperLink.kind === "arxiv" ? this.paperLink.abs : undefined;
    return { title: p.title, source: p.source, pages: p.pages, words: p.words, passages: p.passages.length, sections: p.sections.length, link };
  }

  /** What the agents read first: the paper outline and what the board shows now. */
  getOverview() {
    const p = this.paper;
    this.shown = new Set();
    const overview = { paper_loaded: !!p };
    if (!p) {
      overview.note = "No paper is loaded. The visitor adds one with the Paper panel on the left (upload a PDF, paste a link or text, or try the sample), or gives you an arXiv link or id for website_load_paper_link.";
    } else {
      overview.paper_id = this.paperId;
      overview.paper = {
        title: p.title,
        source: p.source,
        link: this.paperLink && this.paperLink.kind === "arxiv" ? this.paperLink.abs : undefined,
        pages: p.pages,
        words: p.words,
        abstract: p.abstract(1200),
        sections: p.sections.map((s) => ({ section_id: s.id, title: s.number ? `${s.number} ${s.title}` : s.title, page: s.page, passages: s.passageIds.length })),
      };
    }
    overview.board = this.boardSummary();
    overview.linked_sites = LINKED_SITES;
    return overview;
  }

  boardSummary() {
    if (!this.graph) return { drawn: false };
    const children = countChildren(this.graph);
    return {
      drawn: true,
      title: this.graph.title,
      level: this.level,
      selected: this.selected,
      cited_leaves: this.report.grounded,
      inferred_leaves: this.report.inferred.length,
      sketch: sketchOutline(this.graph),
      nodes: this.graph.nodes.slice(0, 80).map((n) => ({ id: n.id, label: n.label, kind: n.kind, parent: n.parent || undefined, group: children.get(n.id) ? true : undefined, cited: n.grounded })),
    };
  }

  /**
   * What the architect reads to draw: the abstract and the sections that describe the
   * method, model, data and training, with passage ids to cite. Sections are picked by
   * heading, then by a fixed BM25 query; papers with weak headings get their best
   * matching passages instead. Deterministic, and capped near PACK_LIMITS.total chars.
   */
  methodPack(limits = PACK_LIMITS) {
    const p = this.paper;
    if (!p) return { ok: false, paper_loaded: false, reason: "No paper is loaded. The visitor adds one in the Paper panel or gives an arXiv link." };
    const L = { ...PACK_LIMITS, ...limits };
    const byNumber = new Map(p.sections.filter((s) => s.number).map((s) => [s.number, s]));
    // A numbered subsection takes its relevance from its own heading or any parent's.
    const lineage = (s) => {
      const out = [s];
      const parts = s.number ? s.number.split(".") : [];
      for (let i = parts.length - 1; i > 0; i -= 1) {
        const parent = byNumber.get(parts.slice(0, i).join("."));
        if (parent) out.push(parent);
      }
      return out;
    };
    const skipped = (s) => lineage(s).some((x) => PACK_SKIP.test(x.title));
    const relevant = (s) => !skipped(s) && lineage(s).some((x) => PACK_RELEVANT.test(x.title));
    const score = new Map(p.search(PACK_QUERY, p.passages.length).map((h) => [h.passage.id, h.score]));
    const sectionScore = (s) => s.passageIds.reduce((m, id) => Math.max(m, score.get(id) || 0), 0);

    const picked = new Map(); // section id -> {ids: [], chars, truncated}
    let used = 0;
    const take = (s, ids, perSection) => {
      const entry = picked.get(s.id) || { ids: [], chars: 0, clipTo: new Map() };
      for (const id of ids) {
        if (entry.ids.includes(id)) continue;
        const room = Math.min(perSection - entry.chars, L.total - used);
        const len = p.passage(id).text.length;
        if (len > room) {
          // Only a section's first passage may be clipped, so one long passage still fits.
          if (entry.ids.length === 0 && room >= 400) {
            entry.ids.push(id);
            entry.clipTo.set(id, room);
            entry.chars += room;
            used += room;
          }
          break;
        }
        entry.ids.push(id);
        entry.chars += len;
        used += len;
      }
      if (entry.ids.length) picked.set(s.id, entry);
    };
    // Breadth first: every relevant section's first passage, best sections first, then
    // their second passages, and so on, so a long section cannot crowd out the rest.
    const ranked = p.sections.filter(relevant).sort((a, b) => sectionScore(b) - sectionScore(a) || p.sections.indexOf(a) - p.sections.indexOf(b));
    const full = new Set();
    for (let round = 0; full.size < ranked.length && L.total - used >= 400; round += 1) {
      for (const s of ranked) {
        if (full.has(s.id)) continue;
        const before = picked.get(s.id)?.ids.length || 0;
        if (round < s.passageIds.length && L.total - used >= 400) take(s, [s.passageIds[round]], L.perSection);
        const after = picked.get(s.id)?.ids.length || 0;
        if (after === before) full.add(s.id);
      }
    }
    // Weak headings: fill with the passages that best match the drawing query. A short
    // paper whose relevant sections are simply small is not filled.
    const available = p.passages.filter((x) => !skipped(p.section(x.sectionId))).reduce((n, x) => n + x.text.length, 0);
    if (used < Math.min(L.total, available) * L.minFill) {
      const hits = p.passages.filter((x) => (score.get(x.id) || 0) > 0 && !skipped(p.section(x.sectionId)))
        .sort((a, b) => score.get(b.id) - score.get(a.id));
      for (const x of hits) {
        if (L.total - used < 400) break;
        take(p.section(x.sectionId), [x.id], L.total);
      }
    }
    const sections = [];
    const omitted = [];
    for (const s of p.sections) {
      const entry = picked.get(s.id);
      if (entry) {
        const order = entry.ids.slice().sort((a, b) => s.passageIds.indexOf(a) - s.passageIds.indexOf(b));
        const passages = order.map((id) => {
          const text = p.passage(id).text;
          return { id, text: entry.clipTo.has(id) ? clip(text, entry.clipTo.get(id)) : text };
        });
        const truncated = entry.ids.length < s.passageIds.length || entry.clipTo.size > 0;
        sections.push({ section_id: s.id, title: p.sectionLabel(s.id), passages, truncated: truncated || undefined });
      } else if (!PACK_HIDDEN.test(s.title)) {
        omitted.push({ section_id: s.id, title: p.sectionLabel(s.id) });
      }
    }
    this.shown = new Set(sections.flatMap((s) => s.passages.map((x) => x.id)));
    return {
      ok: true,
      paper_loaded: true,
      paper_id: this.paperId,
      title: p.title,
      abstract: p.abstract(L.abstract),
      sections,
      omitted_sections: omitted,
      note: "Cite with @pN and words copied exactly from these passages. Read or search only for something essential that is missing.",
    };
  }

  search(query, max = SEARCH_LIMITS.default) {
    if (!this.paper) return { ok: false, reason: "No paper is loaded yet. Ask the visitor to add one in the Paper panel." };
    const want = Math.max(1, Math.min(SEARCH_LIMITS.max, Number(max) || SEARCH_LIMITS.default));
    const results = [];
    let fresh = 0;
    for (const { passage } of this.paper.search(query, want + 8)) {
      if (fresh >= want) break;
      // Text the agent already has (pack, section or earlier search) is named, not resent.
      if (this.shown.has(passage.id)) {
        results.push({ passage_id: passage.id, note: "already shown" });
        continue;
      }
      this.shown.add(passage.id);
      fresh += 1;
      results.push({
        passage_id: passage.id,
        section: this.paper.sectionLabel(passage.sectionId),
        page: passage.page,
        text: clip(passage.text, SEARCH_LIMITS.text),
      });
    }
    return {
      ok: true,
      query,
      results,
      note: results.length ? undefined : "No passage matched. Try the paper's own terms or fewer words.",
    };
  }

  readSection(sectionId, maxChars = 7000) {
    if (!this.paper) return { ok: false, reason: "No paper is loaded yet. Ask the visitor to add one in the Paper panel." };
    const s = this.paper.section(sectionId);
    if (!s) return { ok: false, reason: `There is no section "${sectionId}". Use a section_id from the paper's section list.` };
    const passages = [];
    let used = 0;
    for (const id of s.passageIds) {
      const p = this.paper.passage(id);
      if (used + p.text.length > maxChars && passages.length) break;
      passages.push({ passage_id: p.id, page: p.page, text: p.text });
      this.shown.add(p.id);
      used += p.text.length;
    }
    return { ok: true, section: this.paper.sectionLabel(s.id), passages, truncated: passages.length < s.passageIds.length };
  }

  /**
   * Draw a graph from the agent: graph text ({graph: "<text>"}, see graph-model.js
   * parseDsl) or the older object form {title, nodes, edges}. Checks every quote against
   * the paper; nodes without a found quote are drawn hatched as inferred. Lines that
   * cannot be read are skipped and returned as parse_errors. The previous graph can be
   * restored. A clean drawing carries end_agent_with, which ends the drawing agent's turn
   * with that summary and no further model call.
   *
   * options.requirePaperId: set by the agents' render_dataflow action. The call must then
   * carry the paper_id the agent read, so a drawing of a paper the visitor has since
   * replaced is refused. The page's own callers (share links, buttons) leave it unset.
   */
  render(args, options = {}) {
    if (!this.paper) return { ok: false, reason: "No paper is loaded yet. Ask the visitor to add one in the Paper panel, then draw." };
    if (args && typeof args === "object" && "paper_id" in args) {
      const { paper_id: paperId, ...rest } = args;
      if (options.requirePaperId && paperId !== this.paperId) return { ok: false, reason: STALE_PAPER };
      args = rest;
    } else if (options.requirePaperId) {
      return { ok: false, reason: "paper_id is missing. Read the method pack and pass its paper_id." };
    }
    let input = args;
    let parseErrors = [];
    let parseWarnings = [];
    if (args && typeof args.graph === "string") {
      if (typeof GraphModel.parseDsl !== "function") return { ok: false, reason: "This page cannot read graph text yet." };
      const parsed = GraphModel.parseDsl(args.graph);
      const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
      if (!parsed.ok) {
        return {
          ok: false,
          reason: parsed.reason || `The graph text could not be drawn${errors.length ? `: ${errors.length} line(s) have errors` : ""}. Fix them and call again with the whole graph.`,
          errors: errors.slice(0, 5),
        };
      }
      input = parsed.graph;
      parseErrors = errors;
      parseWarnings = Array.isArray(parsed.warnings) ? parsed.warnings : [];
    }
    const result = normalizeGraph(input, this.paper);
    if (!result.ok) return parseErrors.length ? { ...result, parse_errors: parseErrors.slice(0, 5) } : result;
    if (this.graph) {
      this.history.push({ graph: this.graph, report: this.report, level: this.level });
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }
    this.graph = result.graph;
    this.report = result.report;
    this.level = Math.min(1, maxDepth(this.graph));
    this.expanded = expandToDepth(this.graph, this.level);
    this.selected = null;
    this.shown = new Set();
    this.version += 1;
    this.ui.graph(this.graph, { animate: true });
    const r = result.report;
    const notes = [];
    if (parseErrors.length) notes.push(`${parseErrors.length} line(s) could not be read and were left out. Send the whole graph again with them fixed.`);
    if (r.quotes_not_found.length) notes.push("These nodes' anchors were not found word for word in the paper, so they are drawn as inferred. To cite them, copy the exact words from the passage.");
    const out = {
      ok: true,
      drawn: { title: this.graph.title, nodes: r.nodes, edges: r.edges, levels: r.max_depth + 1 },
      cited_leaves: r.grounded,
      inferred_leaves: r.inferred,
      quotes_not_found: r.quotes_not_found,
      parse_errors: parseErrors.length ? parseErrors.slice(0, 5) : undefined,
      // Repairs the parser made (such as JSON or a code fence instead of graph text). They
      // do not stop end_agent_with; they tell the agent which format slips to avoid.
      parse_warnings: parseWarnings.length ? parseWarnings.slice(0, 5) : undefined,
      citation_mismatch: r.citation_mismatch && r.citation_mismatch.length ? r.citation_mismatch : undefined,
      note: notes.length ? notes.join(" ") : undefined,
    };
    if (!parseErrors.length && !r.quotes_not_found.length) out.end_agent_with = this.drawSummary();
    return out;
  }

  /** One short factual line about the drawing, for the agent that asked for it. */
  drawSummary() {
    const g = this.graph;
    const r = this.report;
    const inferred = r.inferred.length
      ? `, ${r.inferred.length} inferred: ${r.inferred.slice(0, 6).join(", ")}${r.inferred.length > 6 ? "…" : ""}`
      : ", none inferred";
    const levels = LEVEL_NAMES.slice(0, Math.min(r.max_depth + 1, LEVEL_NAMES.length)).join(", ");
    const top = g.nodes.filter((n) => !n.parent).map((n) => n.label);
    const head = `Drew "${clip(g.title, 60)}": ${r.nodes} nodes (${r.grounded} cited ${r.grounded === 1 ? "leaf" : "leaves"}${inferred}). Levels: ${levels}.`;
    const flow = ` Pipeline: ${top.join(" → ")}.`;
    return clip(head.length + flow.length <= 300 ? head + flow : head, 300);
  }

  /** Forget the last weights check: it described another paper. */
  clearWeights() {
    if (!this.weights) return;
    this.weights = null;
    this.uiWeights(null);
  }

  /** Call ui.weights when the view has it (an older main.js may not). */
  uiWeights(result) {
    if (typeof this.ui.weights === "function") this.ui.weights(result);
  }

  /**
   * Check the board against the paper's released weights on Hugging Face (js/weights.js):
   * finds the official checkpoint tagged with the loaded arXiv paper, or reads `repo`,
   * from the safetensors headers only (about 25 KB, never the weights), and compares its
   * module tree with the drawing. Stores the full result in this.weights for the view and
   * returns a compact one for the agent. Weights facts are not paper citations.
   *
   * :param args: {repo?: "org/name"}
   * :param opts: {fetch?} for tests; the browser's fetch otherwise.
   */
  async checkWeights(args = {}, opts = {}) {
    const repo = typeof args?.repo === "string" ? args.repo.trim().replace(/^https:\/\/huggingface\.co\//, "").replace(/\/+$/, "") : "";
    if (repo && !HF_REPO.test(repo)) return { ok: false, reason: `"${clip(repo, 60)}" is not a Hugging Face repo id. Use the form org/name, such as google/vit-base-patch16-224.` };
    const arxiv = this.paperLink && this.paperLink.kind === "arxiv" ? this.paperLink.id : null;
    if (!repo && !arxiv) {
      return {
        ok: false,
        reason: this.paper
          ? "The loaded paper did not come from arXiv, so its released weights cannot be looked up. Give a Hugging Face repo id (org/name) to check against."
          : "No paper is loaded. Load an arXiv paper first, or give a Hugging Face repo id (org/name).",
      };
    }
    const paperId = this.paperId;
    const fetchFn = opts.fetch || ((url, init) => globalThis.fetch(url, init));
    const graph = this.graph;
    let W;
    let full;
    try {
      W = await import("./weights.js");
      full = await W.checkReleasedWeights(arxiv, graph, { fetch: fetchFn, repo: repo || undefined });
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      const blocked = e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg);
      return { ok: false, reason: blocked ? "Hugging Face did not answer. Try again later." : `The released weights could not be read: ${clip(msg, 200)}` };
    }
    if (this.paperId !== paperId) return { ok: false, reason: "The visitor loaded a different paper while the weights were read. Check again if they ask." };
    // graph: the drawing compared, so the view can tell when the board has changed since.
    this.weights = { ...full, paperId, arxiv: arxiv || undefined, graph };
    this.uiWeights(this.weights);
    return compactWeights(full, W, graph);
  }

  undo() {
    const prev = this.history.pop();
    if (!prev) return { ok: false, reason: "There is no earlier drawing to go back to." };
    this.graph = prev.graph;
    this.report = prev.report;
    this.level = prev.level;
    this.expanded = expandToDepth(this.graph, this.level);
    this.selected = null;
    this.version += 1;
    this.ui.graph(this.graph, { animate: false });
    return { ok: true, title: this.graph.title };
  }

  setLevel(level) {
    if (!this.graph) return { ok: false, reason: "Nothing is drawn yet." };
    const top = maxDepth(this.graph);
    this.level = Math.max(0, Math.min(top, level));
    this.expanded = expandToDepth(this.graph, this.level);
    this.ui.expand({ wipe: true });
    return { ok: true, level: this.level };
  }

  /** Open or close one group. */
  toggleGroup(id, open) {
    if (!this.graph) return { ok: false, reason: "Nothing is drawn yet." };
    if (!countChildren(this.graph).get(id)) return { ok: false, reason: `"${id}" has nothing inside to open.` };
    const shouldOpen = open === undefined ? !this.expanded.has(id) : open;
    if (shouldOpen) {
      this.expanded.add(id);
      for (const a of ancestors(this.graph, id)) this.expanded.add(a);
    } else {
      this.expanded.delete(id);
      for (const n of this.graph.nodes) if (ancestors(this.graph, n.id).includes(id)) this.expanded.delete(n.id);
    }
    this.ui.expand({ wipe: true, focus: id });
    return { ok: true, open: shouldOpen };
  }

  /** Select a node, opening the groups around it, and return what the inspector shows. */
  focus(nodeId) {
    if (!this.graph) return { ok: false, reason: "Nothing is drawn yet. Draw the data flow first." };
    const node = this.graph.nodes.find((n) => n.id === nodeId);
    if (!node) return { ok: false, reason: `There is no node "${nodeId}". Use an id from website_get_paper_overview's board.nodes.` };
    let opened = false;
    for (const a of ancestors(this.graph, nodeId)) {
      if (!this.expanded.has(a)) {
        this.expanded.add(a);
        opened = true;
      }
    }
    this.selected = nodeId;
    if (opened) this.ui.expand({ wipe: true, focus: nodeId });
    this.ui.select(nodeId, { center: true });
    return { ok: true, node: this.nodeDetails(nodeId) };
  }

  select(nodeId) {
    this.selected = nodeId && this.graph && this.graph.nodes.some((n) => n.id === nodeId) ? nodeId : null;
    this.ui.select(this.selected, { center: false });
  }

  nodeDetails(id) {
    const g = this.graph;
    const n = g && g.nodes.find((x) => x.id === id);
    if (!n) return null;
    const label = (x) => g.nodes.find((m) => m.id === x)?.label || x;
    const passage = n.passageId && this.paper ? this.paper.passage(n.passageId) : null;
    return {
      id: n.id,
      label: n.label,
      kind: n.kind,
      category: CATEGORIES[categoryOf(n.kind)].label,
      repeat: n.repeat || undefined,
      params: n.params || undefined,
      detail: n.detail || undefined,
      cited: n.grounded,
      quote: n.grounded ? n.quote : undefined,
      where: n.section ? `${n.section}${n.page && this.paper && this.paper.pages > 1 ? `, page ${n.page}` : ""}` : undefined,
      passage: passage ? passage.text : undefined,
      parent: n.parent ? label(n.parent) : undefined,
      depth: depthOf(g, id),
      inputs: g.edges.filter((e) => e.to === id).map((e) => ({ from: label(e.from), shape: e.shape || undefined, kind: e.kind })),
      outputs: g.edges.filter((e) => e.from === id).map((e) => ({ to: label(e.to), shape: e.shape || undefined, kind: e.kind })),
      parts: g.nodes.filter((m) => m.parent === id).map((m) => m.label),
    };
  }

  /** Nodes that cite a given section, for lighting the board from the section list. */
  nodesCiting(sectionLabel) {
    if (!this.graph) return [];
    return this.graph.nodes.filter((n) => n.grounded && n.section === sectionLabel).map((n) => n.id);
  }

  citedSections() {
    if (!this.graph) return [];
    const counts = new Map();
    for (const n of this.graph.nodes) {
      if (n.grounded && n.section) counts.set(n.section, (counts.get(n.section) || 0) + 1);
    }
    const order = this.paper ? this.paper.sections.map((s) => this.paper.sectionLabel(s.id)) : [];
    return [...counts.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([section, count]) => ({ section, count }));
  }
}

export class App {
  static page = new DataFlowPage();
}
