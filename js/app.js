// app.js — the page object. The page's own buttons and the agents' site actions call
// the same operations, so both follow one set of rules. No DOM here: main.js connects
// the view through `ui` hooks, so Node tests can drive the page directly.

import { Paper } from "./paper.js";
import { classifyLink, loadPaperFromLink } from "./paper-link.js";
import { normalizeGraph, expandToDepth, maxDepth, ancestors, countChildren, depthOf, CATEGORIES, categoryOf } from "./graph-model.js";

const NOOP_UI = { paper() {}, graph() {}, select() {}, expand() {}, busy() {} };
const HISTORY_LIMIT = 10;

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
    this.ui = NOOP_UI;
  }

  /** Load a parsed paper. Clears any graph from an earlier paper. */
  loadPaper(paper) {
    if (!(paper instanceof Paper) || paper.passages.length === 0) {
      return { ok: false, reason: "No readable text was found. If the PDF is a scan, paste the text instead." };
    }
    this.paper = paper;
    this.paperLink = null;
    this.graph = null;
    this.report = null;
    this.history = [];
    this.expanded = new Set();
    this.selected = null;
    this.version += 1;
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
    this.graph = null;
    this.report = null;
    this.history = [];
    this.selected = null;
    this.version += 1;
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
    const overview = { paper_loaded: !!p };
    if (!p) {
      overview.note = "No paper is loaded. The visitor adds one with the Paper panel on the left (upload a PDF, paste a link or text, or try the sample), or gives you an arXiv link or id for website_load_paper_link.";
    } else {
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
      nodes: this.graph.nodes.slice(0, 80).map((n) => ({ id: n.id, label: n.label, kind: n.kind, parent: n.parent || undefined, group: children.get(n.id) ? true : undefined, cited: n.grounded })),
    };
  }

  search(query, max = 5) {
    if (!this.paper) return { ok: false, reason: "No paper is loaded yet. Ask the visitor to add one in the Paper panel." };
    const hits = this.paper.search(query, Math.max(1, Math.min(8, max)));
    return {
      ok: true,
      query,
      results: hits.map(({ passage }) => ({
        passage_id: passage.id,
        section: this.paper.sectionLabel(passage.sectionId),
        page: passage.page,
        text: passage.text.slice(0, 900),
      })),
      note: hits.length ? undefined : "No passage matched. Try the paper's own terms or fewer words.",
    };
  }

  readSection(sectionId, maxChars = 7000) {
    if (!this.paper) return { ok: false, reason: "No paper is loaded yet. Ask the visitor to add one in the Paper panel." };
    const s = this.paper.section(sectionId);
    if (!s) return { ok: false, reason: `There is no section "${sectionId}". Use a section_id from website_get_paper_overview.` };
    const passages = [];
    let used = 0;
    for (const id of s.passageIds) {
      const p = this.paper.passage(id);
      if (used + p.text.length > maxChars && passages.length) break;
      passages.push({ passage_id: p.id, page: p.page, text: p.text });
      used += p.text.length;
    }
    return { ok: true, section: this.paper.sectionLabel(s.id), passages, truncated: passages.length < s.passageIds.length };
  }

  /**
   * Draw a graph from the agent. Checks every quote against the paper; nodes without a
   * found quote are drawn hatched as inferred. The previous graph can be restored.
   */
  render(args) {
    if (!this.paper) return { ok: false, reason: "No paper is loaded yet. Ask the visitor to add one in the Paper panel, then draw." };
    const result = normalizeGraph(args, this.paper);
    if (!result.ok) return result;
    if (this.graph) {
      this.history.push({ graph: this.graph, report: this.report, level: this.level });
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }
    this.graph = result.graph;
    this.report = result.report;
    this.level = Math.min(1, maxDepth(this.graph));
    this.expanded = expandToDepth(this.graph, this.level);
    this.selected = null;
    this.version += 1;
    this.ui.graph(this.graph, { animate: true });
    const r = result.report;
    return {
      ok: true,
      drawn: { title: this.graph.title, nodes: r.nodes, edges: r.edges, levels: r.max_depth + 1 },
      cited_leaves: r.grounded,
      inferred_leaves: r.inferred,
      quotes_not_found: r.quotes_not_found,
      note: r.quotes_not_found.length
        ? "These nodes' quotes were not found word for word in the paper, so they are drawn as inferred. To cite them, search again and copy the exact words."
        : undefined,
    };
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
