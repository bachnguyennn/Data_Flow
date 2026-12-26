// bridge-actions.js — the reads Data Flow shares with other agent sites, through its
// action bridge. bridge/agent-manifest.json (written by the build) names this module, and
// bridge/action-bridge.html loads it in a hidden frame on this site's origin, which has no
// Data Flow page and no paper. So each read takes an arXiv id, fetches the paper inside the
// frame (arxiv.org sends Access-Control-Allow-Origin: * for /html and /pdf), and answers
// from it with the page's own rules: the same method pack, search and quote check.
//
// Every read returns only public arXiv text, so each is shared with every site ("*").

import { Paper } from "../js/paper.js";
import { parseArxiv, arxivHtmlToText } from "../js/paper-link.js";
import { DataFlowPage } from "../js/app.js";
import { parseDsl, normalizeGraph, toMermaid, toDsl } from "../js/graph-model.js";
import { trustedHtml } from "../runtime/trusted-types.js";

const CALLERS = ["*"];
const CACHE_SIZE = 4;
const MAX_BYTES = 40 * 1024 * 1024;
const SEARCH = { default: 3, max: 6, text: 600 };
const ID_HINT = "Give an arXiv id such as 1706.03762 or an arxiv.org link.";

/** Cut text at a word boundary, marking the cut with an ellipsis. */
function clip(text, max) {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf(" ", max - 1);
  return `${text.slice(0, cut > max * 0.6 ? cut : max - 1)}…`;
}

export class BridgeActions {
  /** Loaded papers by arXiv reference ("1706.03762v7"), newest last. Holds promises. */
  static cache = new Map();

  /** The site's folder, for links that open the paper on Data Flow. */
  static SITE = new URL("../", import.meta.url).href;

  /**
   * Register the shared reads with the bridge's registry.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    for (const definition of BridgeActions.definitions()) actions.register(definition);
  }

  static definitions() {
    const arxivId = { type: "string", minLength: 4, maxLength: 200, description: "An arXiv id such as 1706.03762 (version optional) or an arxiv.org link." };
    const read = { effect: "read", availability: "bridge", callerOrigins: CALLERS, timeoutMs: 90000 };
    return [
      {
        name: "read_arxiv_method_pack",
        description: "For callers without the Data Flow page: load an arXiv paper by id and return its abstract and the sections that describe its method, model, data and training, with passage ids to cite.",
        ...read,
        inputSchema: { type: "object", additionalProperties: false, required: ["arxiv_id"], properties: { arxiv_id: arxivId } },
        execute: (args) => BridgeActions.methodPack(args),
      },
      {
        name: "search_arxiv_paper",
        description: "For callers without the Data Flow page: search an arXiv paper, loaded by id, for passages matching a query. Returns passage ids, sections and text to cite.",
        ...read,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["arxiv_id", "query"],
          properties: {
            arxiv_id: arxivId,
            query: { type: "string", minLength: 2, maxLength: 300, description: "Words to look for, in the paper's own terms." },
            max_results: { type: "integer", minimum: 1, maximum: SEARCH.max, description: `How many passages, default ${SEARCH.default}.` },
          },
        },
        execute: (args) => BridgeActions.search(args),
      },
      {
        name: "check_arxiv_graph",
        description: "For callers without the Data Flow page: check a data-flow graph, in Data Flow's line format, against an arXiv paper. Says which nodes' quotes are in the paper, returns Mermaid, and a link that opens the drawing on Data Flow.",
        ...read,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["arxiv_id", "graph"],
          properties: {
            arxiv_id: arxivId,
            graph: {
              type: "string",
              minLength: 8,
              maxLength: 12000,
              description: "One line per node or edge. Node: id: Label [kind] xN {params} | detail @pN anchor (5+ words copied exactly from passage pN). Indent one space to nest. Edge: a -> b : shape.",
            },
          },
        },
        execute: (args) => BridgeActions.checkGraph(args),
      },
    ];
  }

  /** The page's method pack for one arXiv paper. */
  static async methodPack({ arxiv_id }) {
    const got = await BridgeActions.paper(arxiv_id);
    if (!got.ok) return got;
    const page = new DataFlowPage();
    page.loadPaper(got.paper);
    return { ...page.methodPack(), arxiv: got.ref, abs_url: got.abs };
  }

  /** The best passages for a query, at most SEARCH.max, each clipped. */
  static async search({ arxiv_id, query, max_results }) {
    const got = await BridgeActions.paper(arxiv_id);
    if (!got.ok) return got;
    const want = Math.max(1, Math.min(SEARCH.max, Number(max_results) || SEARCH.default));
    const paper = got.paper;
    const results = paper.search(String(query || ""), want).slice(0, want).map(({ passage }) => ({
      passage_id: passage.id,
      section: paper.sectionLabel(passage.sectionId),
      text: clip(passage.text, SEARCH.text),
    }));
    return {
      ok: true,
      arxiv: got.ref,
      results,
      note: results.length ? undefined : "No passage matched. Try the paper's own terms or fewer words.",
    };
  }

  /** Parse graph text, check every quote against the paper, and return the report. */
  static async checkGraph({ arxiv_id, graph }) {
    const got = await BridgeActions.paper(arxiv_id);
    if (!got.ok) return got;
    const parsed = parseDsl(graph);
    const errors = Array.isArray(parsed.errors) ? parsed.errors.slice(0, 5) : [];
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason || "The graph text could not be read. Fix the lines and send the whole graph again.", parse_errors: errors };
    }
    const result = normalizeGraph(parsed.graph, got.paper);
    if (!result.ok) return { ...result, parse_errors: errors };
    const r = result.report;
    return {
      ok: true,
      arxiv: got.ref,
      title: result.graph.title,
      nodes: r.nodes,
      cited: r.grounded,
      inferred: r.inferred,
      quotes_not_found: r.quotes_not_found,
      parse_errors: errors,
      mermaid: toMermaid(result.graph),
      open_url: await BridgeActions.openUrl(got.ref, toDsl(result.graph)),
      note: r.quotes_not_found.length ? "Nodes in quotes_not_found have anchors that are not word for word in the paper. Copy the exact words from the passage, or leave them as inferred." : undefined,
    };
  }

  /** A link that opens the paper, and the drawing when it fits, on Data Flow. */
  static async openUrl(ref, graphText) {
    const base = BridgeActions.SITE;
    try {
      const { shareUrl } = await import("../js/share.js");
      const url = typeof shareUrl === "function" ? shareUrl({ base, arxiv: ref, graphText }) : null;
      if (url) return url;
    } catch {
      // share.js is missing or failed to load: link to the paper alone.
    }
    return `${base}?arxiv=${encodeURIComponent(ref)}`;
  }

  /**
   * The paper for an arXiv id, from the cache or arXiv.
   *
   * :return: {ok: true, paper, ref, abs} or {ok: false, reason}
   */
  static async paper(input) {
    const id = parseArxiv(input);
    if (!id) return { ok: false, reason: `"${String(input || "").slice(0, 80)}" is not an arXiv id. ${ID_HINT}` };
    const ref = `${id.id}${id.version}`;
    const abs = `https://arxiv.org/abs/${ref}`;
    const cache = BridgeActions.cache;
    let pending = cache.get(ref);
    if (pending) {
      cache.delete(ref);
    } else {
      pending = BridgeActions.fetchPaper(ref);
    }
    cache.set(ref, pending);
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
    const got = await pending;
    if (!got.ok) {
      if (cache.get(ref) === pending) cache.delete(ref);
      return got;
    }
    return { ok: true, paper: got.paper, ref, abs };
  }

  /**
   * Fetch one arXiv paper: the LaTeXML HTML first, then the PDF through pdf.js.
   *
   * :return: {ok: true, paper} or {ok: false, reason}
   */
  static async fetchPaper(ref) {
    const label = `arXiv:${ref}`;
    const html = await BridgeActions.get(`https://arxiv.org/html/${ref}`, "text/html");
    if (html.ok) {
      const type = (html.res.headers.get("content-type") || "").toLowerCase();
      const body = await html.res.text();
      let parsed = null;
      // arXiv sends HTML. A plain-text answer (a mirror, or a test) is read as it is.
      if (type.startsWith("text/plain")) parsed = { title: "", text: body };
      else if (typeof DOMParser === "function") parsed = arxivHtmlToText(new DOMParser().parseFromString(trustedHtml(body), "text/html"));
      if (parsed && parsed.text.length > 1500) {
        const paper = new Paper(parsed.text, { title: parsed.title || undefined, source: `${label} (HTML)` });
        if (paper.passages.length) return { ok: true, paper };
      }
    }
    const pdf = await BridgeActions.get(`https://arxiv.org/pdf/${ref}`, "application/pdf");
    if (!pdf.ok) {
      if (pdf.status === 404 || html.status === 404) return { ok: false, reason: `arXiv has no paper ${label}. Check the id.` };
      if (pdf.tooBig) return { ok: false, reason: `The PDF of ${label} is over 40 MB.` };
      return { ok: false, reason: `arXiv did not answer for ${label}. Try again later.` };
    }
    try {
      const { loadPdfjs } = await import("../js/pdf.js");
      const pdfjs = await loadPdfjs();
      const paper = await Paper.fromPdf(new Uint8Array(await pdf.res.arrayBuffer()), pdfjs, `${label} (PDF)`);
      if (!paper.passages.length) return { ok: false, reason: `No readable text was found in the PDF of ${label}.` };
      return { ok: true, paper };
    } catch (error) {
      return { ok: false, reason: `The PDF of ${label} could not be read: ${String(error?.message || error).slice(0, 160)}` };
    }
  }

  static async get(url, accept) {
    let res;
    try {
      res = await fetch(url, { headers: { Accept: accept }, credentials: "omit", referrerPolicy: "no-referrer" });
    } catch {
      return { ok: false, blocked: true };
    }
    if (!res.ok) return { ok: false, status: res.status };
    if (Number(res.headers.get("content-length") || 0) > MAX_BYTES) return { ok: false, tooBig: true };
    return { ok: true, res };
  }
}

export const registerActions = BridgeActions.registerActions;
