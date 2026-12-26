// main.js — connects the page object to the board, the rails and the assistant.

import { App } from "./app.js";
import { Paper } from "./paper.js";
import { GraphView } from "./graph-view.js";
import { loadPdfjs } from "./pdf.js";
import { CATEGORIES, categoryOf, visibleGraph, maxDepth, toMermaid, toOutline, toDsl } from "./graph-model.js";
import { shareUrl, readShareParams } from "./share.js";
import { loadExamples, exampleUrl, exampleFor, hasExampleMarker, sameGraphText } from "./examples.js";

const page = App.page;
const $ = (sel) => document.querySelector(sel);
const LEVEL_NAMES = ["Pipeline", "Model", "Blocks", "Layers", "Detail"];
const AGENT_LABELS = { dataflow_guide: "Guide", paper_reader: "Reader", graph_architect: "Architect" };
const DRAW_REQUEST = "Draw the data flow of this paper: the overall pipeline, with the model architecture nested inside it and tensor shapes where the paper gives them.";

/** Build an element: h("p", {class: "x"}, "text", child). Text is always set as text. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function icon(name, cls = "icon") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function announce(text) {
  const live = $("#live");
  live.textContent = "";
  setTimeout(() => { live.textContent = text; }, 30);
}

class Board {
  static view = null;
  static textMode = false;
  static drawing = Promise.resolve();

  static start() {
    if (!window.cytoscape || !window.ELK) {
      $("#crumbs").textContent = "The graph library did not load. Reload the page to try again.";
      return;
    }
    Board.view = new GraphView($("#cy"), {
      onSelect: (id) => page.select(id),
      onOpen: (id) => {
        if (page.graph && page.graph.nodes.some((n) => n.parent === id)) page.toggleGroup(id);
      },
    });
    new ResizeObserver(() => Board.view.resize()).observe($("#cy"));
    Board.legend();
    $("#fit-btn").addEventListener("click", () => Board.view.fit());
    $("#zoom-in").addEventListener("click", () => Board.view.zoomBy(1.25));
    $("#zoom-out").addEventListener("click", () => Board.view.zoomBy(0.8));
    $("#undo-btn").addEventListener("click", () => {
      const r = page.undo();
      if (r.ok) announce(`Back to the earlier drawing: ${r.title}.`);
    });
    $("#view-btn").addEventListener("click", () => Board.setTextMode(!Board.textMode));
  }

  static legend() {
    const list = $("#legend");
    list.replaceChildren();
    for (const key of ["data", "embedding", "attention", "layer", "norm", "objective"]) {
      const c = CATEGORIES[key];
      list.append(h("li", {}, h("i", { class: `sw sw-${key}`, style: `--c:${c.color}` }), c.label));
    }
    list.append(h("li", {}, h("i", { class: "sw sw-inferred" }), "Inferred, not cited"));
    list.append(h("li", {}, h("i", { class: "sw sw-group" }), "Block, double-click to open"));
  }

  static async draw({ animate = true, keepViewport = false } = {}) {
    if (!Board.view || !page.graph) return;
    const view = visibleGraph(page.graph, page.expanded);
    Board.drawing = Board.view.render(view, { animate, keepViewport });
    await Board.drawing;
    Board.view.select(page.selected);
  }

  static async wipeTo(focus) {
    const wipe = $("#wipe");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduce && !Board.textMode) {
      wipe.classList.remove("go");
      void wipe.offsetWidth;
      wipe.classList.add("go");
      await new Promise((r) => setTimeout(r, 240));
    }
    await Board.draw({ animate: !reduce });
    if (focus) Board.view.select(focus, { center: true });
    Side.levels();
    Side.crumbs();
    Side.outline();
  }

  static setTextMode(on) {
    Board.textMode = on;
    $("#view-btn").setAttribute("aria-pressed", String(on));
    $("#view-btn span").textContent = on ? "Graph view" : "Text view";
    $("#view-btn use").setAttribute("href", on ? "#i-graph" : "#i-list");
    $("#outline").hidden = !on || !page.graph;
    $("#cy").classList.toggle("is-hidden", on);
    if (on) {
      Side.outline();
      $("#outline").focus();
    } else {
      Board.view.resize();
      Board.view.fit();
    }
  }
}

class Side {
  static paper(summary) {
    $("#paper-error").hidden = true;
    $("#paper-empty").hidden = !!summary;
    $("#paper-card").hidden = !summary;
    $("#paper-title").textContent = summary ? summary.title : "No paper yet";
    if (summary) {
      $("#paper-name").textContent = summary.link ? summary.title : summary.source;
      $("#paper-meta").textContent = `${summary.link ? `${summary.source} · ` : ""}${summary.pages > 1 ? `${summary.pages} pages · ` : ""}${summary.words.toLocaleString()} words · ${summary.sections} sections`;
      const link = $("#paper-link-out");
      link.hidden = !summary.link;
      if (summary.link) link.href = summary.link;
      announce(`Paper ready: ${summary.title}.`);
    }
    Empty.update();
  }

  static error(text) {
    const el = $("#paper-error");
    el.textContent = text;
    el.hidden = false;
  }

  static sections() {
    const list = $("#sections");
    list.replaceChildren();
    const cited = page.citedSections();
    if (!cited.length) {
      list.append(h("li", { class: "muted" }, page.graph ? "No node cites a passage yet." : "Appears once the graph is drawn."));
      return;
    }
    for (const { section, count } of cited) {
      const ids = page.nodesCiting(section);
      const light = () => Board.view?.light(ids);
      const dim = () => Board.view?.light([]);
      list.append(h("li", {}, h("button", {
        type: "button",
        onmouseenter: light, onfocus: light, onmouseleave: dim, onblur: dim,
        onclick: () => { if (ids[0]) page.focus(ids[0]); },
        "aria-label": `${section}: ${count} ${count === 1 ? "node" : "nodes"}. Select the first.`,
      }, h("span", { class: "sec-name" }, section), h("span", { class: "sec-count" }, String(count)))));
    }
  }

  static levels() {
    const box = $("#levels");
    box.replaceChildren();
    if (!page.graph) {
      box.append(h("p", { class: "muted" }, "Pipeline, model and blocks, once drawn."));
      return;
    }
    const top = maxDepth(page.graph);
    for (let d = 0; d <= Math.min(top, LEVEL_NAMES.length - 1); d += 1) {
      const on = page.level === d;
      box.append(h("button", {
        type: "button", role: "radio", "aria-checked": String(on), class: on ? "on" : "",
        tabindex: on ? "0" : "-1",
        onclick: () => page.setLevel(d),
        onkeydown: (e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); page.setLevel(Math.min(top, d + 1)); box.querySelector('[aria-checked="true"]')?.focus(); }
          if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); page.setLevel(Math.max(0, d - 1)); box.querySelector('[aria-checked="true"]')?.focus(); }
        },
      }, LEVEL_NAMES[d]));
    }
  }

  static crumbs() {
    const el = $("#crumbs");
    el.replaceChildren();
    if (!page.graph) {
      el.textContent = page.paper ? "Ready to draw" : "Board";
      return;
    }
    el.append(h("b", {}, page.graph.title));
    const sel = page.selected && page.nodeDetails(page.selected);
    if (sel) {
      const chain = [];
      let n = page.graph.nodes.find((x) => x.id === page.selected);
      while (n && n.parent) {
        n = page.graph.nodes.find((x) => x.id === n.parent);
        if (n) chain.unshift(n.label);
      }
      for (const label of [...chain, sel.label]) el.append(h("span", { class: "sep", "aria-hidden": "true" }, "›"), label);
    } else {
      el.append(h("span", { class: "sep", "aria-hidden": "true" }, "·"), `${LEVEL_NAMES[page.level] || "Detail"} level`);
    }
  }

  static outline() {
    const box = $("#outline");
    box.replaceChildren();
    if (!page.graph) return;
    box.append(h("h3", {}, `${page.graph.title}: data flow in order`));
    const byId = new Map(page.graph.nodes.map((n) => [n.id, n]));
    const ol = h("ol", {});
    let lastPath = "";
    for (const item of toOutline(page.graph)) {
      if (page.graph.nodes.some((n) => n.parent === item.id)) continue;
      const chain = [];
      let p = byId.get(item.id).parent;
      while (p) {
        const g = byId.get(p);
        chain.unshift(g.repeat ? `${g.label} ×${g.repeat}` : g.label);
        p = g.parent;
      }
      const path = chain.join(" › ");
      if (path !== lastPath) {
        ol.append(h("li", { class: "group", "aria-hidden": "true" }, path || "Pipeline"));
        lastPath = path;
      }
      const meta = [item.category, item.from.length ? `from ${item.from.join(", ")}` : "start", item.grounded ? `cited ${item.where}` : "inferred"].join(" · ");
      ol.append(h("li", {},
        h("button", { type: "button", class: page.selected === item.id ? "on" : "", onclick: () => page.focus(item.id), "aria-label": `${item.label}${path ? `, in ${path}` : ""}` }, item.label),
        h("span", { class: "meta" }, meta)));
    }
    box.append(ol);
  }
}

class Inspector {
  static show(id) {
    const empty = $("#inspector-empty");
    const body = $("#inspector-body");
    const d = id && page.nodeDetails(id);
    if (!d) {
      empty.hidden = false;
      body.hidden = true;
      empty.querySelector("p").textContent = page.graph
        ? "Select a node to see its shapes and the passage it was drawn from."
        : "Select a node once the graph is drawn to see its shapes and the passage it came from.";
      return;
    }
    empty.hidden = true;
    body.hidden = false;
    body.replaceChildren();
    const cat = categoryOf(d.kind);
    const color = CATEGORIES[cat].color;
    const isGroup = d.parts.length > 0;
    const head = h("div", { class: "mod" },
      h("span", { class: "tab", style: `--c:${color}` }, isGroup ? "Block" : d.category),
      h("h3", { class: "ntitle" }, d.repeat ? `${d.label} ×${d.repeat}` : d.label),
      h("p", { class: d.cited ? "badge cited" : "badge inferred" }, d.cited ? `Cited · ${d.where}` : "Inferred: the paper does not state this directly"));
    if (isGroup) {
      const open = page.expanded.has(d.id);
      head.append(h("button", { type: "button", class: "btn btn-ghost btn-s", onclick: () => page.toggleGroup(d.id) },
        icon(open ? "close" : "open"), open ? "Close this block" : `Open this block (${d.parts.length} parts)`));
    }
    body.append(head);

    const rows = [];
    if (d.params) {
      for (const part of d.params.split(/[,;]\s*/)) {
        const m = part.match(/^\s*([^=:]+?)\s*[=:]\s*(.+)$/);
        rows.push(m ? [m[1], m[2]] : ["", part]);
      }
    }
    for (const i of d.inputs) rows.push([`in · ${i.from}`, i.shape || "—"]);
    for (const o of d.outputs) rows.push([`out · ${o.to}`, o.shape || "—"]);
    if (rows.length) {
      const table = h("table", { class: "kv" }, h("caption", { class: "visually-hidden" }, "Parameters and tensor shapes"));
      const tb = h("tbody");
      for (const [k, v] of rows) tb.append(h("tr", {}, h("th", { scope: "row" }, k), h("td", {}, v)));
      table.append(tb);
      body.append(h("div", { class: "mod" }, h("h4", {}, "Shapes & parameters"), table));
    }
    if (d.detail) body.append(h("div", { class: "mod" }, h("h4", {}, "What it does"), h("p", { class: "detail" }, d.detail)));

    const src = h("div", { class: "mod" }, h("h4", {}, d.cited ? "Source passage" : "Nearest passage"));
    if (d.passage) {
      const q = h("blockquote", { class: "passage" });
      Inspector.marked(q, d.passage, d.quote || "");
      src.append(q, h("p", { class: "cite" }, d.where || ""));
    } else {
      src.append(h("p", { class: "detail muted" }, "No passage was linked. Ask the assistant to find where the paper describes this."));
    }
    body.append(src);
  }

  /** Put the passage in el with the quote marked, matching loosely across spaces and case. */
  static marked(el, passage, quote) {
    const words = quote.replace(/[“”"]/g, "").split(/\s*(?:\.\.\.|…)\s*/)[0].trim().split(/\s+/).filter(Boolean);
    if (words.length >= 3) {
      const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const re = new RegExp(esc.join("[\\s-]+"), "i");
      const m = re.exec(passage);
      if (m) {
        el.append(passage.slice(0, m.index), h("mark", {}, m[0]), passage.slice(m.index + m[0].length));
        return;
      }
    }
    el.append(passage);
  }
}

class Empty {
  static update() {
    const hasPaper = !!page.paper;
    const hasGraph = !!page.graph;
    $("#board-empty").hidden = hasGraph;
    $("#legend").hidden = !hasGraph;
    $("#step-paper").classList.toggle("done", hasPaper);
    $("#draw-btn").disabled = !hasPaper;
    $("#draw-hint").textContent = hasPaper ? `Ready: ${page.paper.title}` : "Add a paper first.";
    $("#empty-title").textContent = hasPaper ? "Ready to draw" : "Put a paper on the board";
    const keyStep = $("#step-key");
    keyStep.classList.toggle("done", !Assistant.needsKey());
    $("#examples-empty-h").textContent = Assistant.needsKey() ? "No key? Open an example" : "Or open an example";
  }
}

class PaperInput {
  static start() {
    $("#paper-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) PaperInput.load(file);
      e.target.value = "";
    });
    const drop = $("#drop");
    for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
    for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) PaperInput.load(file);
    });
    $("#paste-load").addEventListener("click", () => {
      const r = page.loadText($("#paste-text").value);
      if (!r.ok) Side.error(r.reason);
    });
    $("#sample-btn").addEventListener("click", PaperInput.sample);
    $("#link-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("#paper-link");
      const value = input.value.trim();
      if (!value) {
        Side.error("Paste an arXiv link or id, or a PDF link.");
        input.focus();
        return;
      }
      $("#paper-error").hidden = true;
      const button = $("#link-load");
      button.disabled = true;
      try {
        const r = await page.loadLink(value);
        if (r.ok) input.value = "";
        else Side.error(r.reason);
      } catch (error) {
        console.error(error);
        Side.error("That paper could not be read. If it is a scanned PDF, paste the text instead.");
      } finally {
        button.disabled = false;
      }
    });
    $("#paper-remove").addEventListener("click", () => page.clearPaper());
  }

  static async load(file) {
    Side.error("");
    $("#paper-error").hidden = true;
    const busy = Busy.show(`Reading ${file.name}…`);
    try {
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      if (file.size > 40 * 1024 * 1024) throw new Error("That file is over 40 MB. Try a smaller PDF, or paste the method section.");
      let result;
      if (isPdf) {
        const data = new Uint8Array(await file.arrayBuffer());
        const paper = await Paper.fromPdf(data, await loadPdfjs(), file.name);
        result = page.loadPaper(paper);
      } else {
        result = page.loadText(await file.text(), { source: file.name });
      }
      if (!result.ok) Side.error(result.reason);
    } catch (error) {
      console.error(error);
      Side.error(error && /password/i.test(String(error.message)) ? "This PDF is password-protected. Remove the password or paste the text." : error.message && error.message.startsWith("That file") ? error.message : "This file could not be read. If it is a scanned PDF, paste the text instead.");
    } finally {
      busy();
    }
  }

  static async sample() {
    try {
      const res = await fetch(new URL("../samples/transformer-summary.txt", import.meta.url));
      if (!res.ok) throw new Error(String(res.status));
      const r = page.loadText(await res.text(), { source: "Sample: Transformer summary (written for this demo)" });
      if (!r.ok) Side.error(r.reason);
    } catch {
      Side.error("The sample could not load. Check your connection and try again.");
    }
  }
}

class Busy {
  static count = 0;
  static show(text) {
    Busy.count += 1;
    $("#busy-text").textContent = text;
    $("#board-busy").hidden = false;
    return () => {
      Busy.count = Math.max(0, Busy.count - 1);
      if (!Busy.count) $("#board-busy").hidden = true;
    };
  }
  static text(text) {
    $("#busy-text").textContent = text;
  }
}

class Assistant {
  static engine = null;
  static running = new Map();
  static release = null;

  /** Count node lines in the graph text (or nodes in the legacy JSON form). */
  static nodeCount(args = {}) {
    if (Array.isArray(args.nodes)) return args.nodes.length;
    if (typeof args.graph !== "string") return "";
    return args.graph.split("\n").filter((l) => /^\s*[A-Za-z][\w-]*\s*:/.test(l)).length || "";
  }
  static linkRelease = null;

  static needsKey() {
    const e = Assistant.engine;
    if (!e) return true;
    return !e.mockLLM && !e.publisherFundedLLM && (!e.byokKey || e.byokKey === "demo");
  }

  static ready({ engine, trace }) {
    Assistant.engine = engine;
    Empty.update();
    trace.addEventListener("event", (ev) => Assistant.onTrace(ev.detail));
    // The key can be saved at any time in the settings panel.
    $("#model-settings").addEventListener("click", () => setTimeout(Empty.update, 400));
  }

  static onTrace(ev) {
    if (ev.kind === "agent" && AGENT_LABELS[ev.agent]) {
      const chip = document.querySelector(`.chip[data-agent="${ev.agent}"]`);
      if (ev.phase === "start") {
        Assistant.running.set(ev.id, ev.agent);
        chip?.classList.add("on");
        chip?.classList.remove("done");
        if (!Assistant.release) Assistant.release = Busy.show(`${AGENT_LABELS[ev.agent]} is thinking…`);
        else Busy.text(`${AGENT_LABELS[ev.agent]} is thinking…`);
      } else if (ev.phase === "end") {
        Assistant.running.delete(ev.id);
        if (![...Assistant.running.values()].includes(ev.agent)) {
          chip?.classList.remove("on");
          chip?.classList.add(ev.status === "error" ? "err" : "done");
        }
        if (!Assistant.running.size && Assistant.release) {
          Assistant.release();
          Assistant.release = null;
          setTimeout(() => document.querySelectorAll(".chip.done").forEach((c) => c.classList.remove("done")), 4000);
        }
      }
    }
    if (ev.kind === "tool" && ev.phase === "start" && typeof ev.tool === "string") {
      const args = ev.args || {};
      const who = AGENT_LABELS[Assistant.agentOf(ev.parent)] || "Agent";
      const lines = {
        website_search_paper: `${who} is searching the paper for “${String(args.query || "").slice(0, 48)}”`,
        website_read_section: `${who} is reading a section`,
        website_get_paper_overview: `${who} is reading the paper outline`,
        website_render_dataflow: `${who} is drawing ${Assistant.nodeCount(args)} nodes`.replace("  ", " "),
        website_get_method_pack: `${who} is reading the method sections`,
        website_load_paper_link: `${who} is fetching the paper from arXiv`,
        website_focus_node: `${who} is pointing at a node`,
        paper_reader: "Guide asked the Reader",
        graph_architect: "Guide asked the Architect",
      };
      if (lines[ev.tool]) Busy.text(lines[ev.tool]);
    }
  }

  static agentOf(spanId) {
    return Assistant.running.get(spanId) || [...Assistant.running.values()].pop();
  }

  static ask(text) {
    const input = document.querySelector("#ns-input");
    const send = document.querySelector("#ns-send");
    if (!input || !send) {
      $("#assistant-status").textContent = "The assistant is not ready yet. Wait a moment and try again.";
      return;
    }
    if (Assistant.needsKey()) {
      $("#model-settings").open = true;
      $("#model-settings").scrollIntoView({ block: "nearest" });
      $("#draw-hint").textContent = "Add your AI provider key in AI model settings, then press Draw again.";
      document.querySelector("#ns-key")?.focus();
      return;
    }
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    send.click();
  }
}

class Exporter {
  static start() {
    for (const btn of document.querySelectorAll("[data-export]")) {
      btn.addEventListener("click", () => {
        Exporter.run(btn.dataset.export);
        $("#export-menu").open = false;
      });
    }
  }

  static name(ext) {
    const base = (page.graph ? page.graph.title : "data-flow").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "data-flow";
    return `${base}.${ext}`;
  }

  static save(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = h("a", { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  static async run(kind) {
    if (!page.graph) {
      announce("Nothing to export yet. Draw the data flow first.");
      return;
    }
    if (kind === "png") Exporter.save(await Board.view.png(), Exporter.name("png"));
    if (kind === "svg") Exporter.save(new Blob([Board.view.svg(page.graph.title)], { type: "image/svg+xml" }), Exporter.name("svg"));
    if (kind === "mermaid") Exporter.save(new Blob([toMermaid(page.graph)], { type: "text/plain" }), Exporter.name("mmd"));
    if (kind === "json") {
      const data = { paper: page.paperSummary(), graph: page.graph, report: page.report };
      Exporter.save(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), Exporter.name("json"));
    }
  }
}

/** A short note on the board, such as "Opened from a shared link". */
class Note {
  static show(text, { example = false } = {}) {
    $("#board-note-text").textContent = text;
    $("#board-note > .icon use").setAttribute("href", example ? "#i-chalk" : "#i-link");
    $("#board-note").hidden = false;
    announce(text);
  }
  static hide() {
    $("#board-note").hidden = true;
  }
  static start() {
    $("#board-note-close").addEventListener("click", Note.hide);
  }
}

/**
 * Example drawings for visitors with no AI key: links on the empty board and in the paper
 * rail. Each opens a share link with the example marker; see examples.js.
 */
class Examples {
  static async start() {
    const list = await loadExamples();
    if (!list.length) return;
    const base = Share.base();
    const fill = (ul, make) => {
      ul.replaceChildren();
      for (const e of list) {
        const href = exampleUrl(base, e, e.graphText);
        if (!href) continue;
        const id = e.arxiv.replace(/v\d+$/, "");
        ul.append(h("li", {}, make(href, e, id)));
      }
      return ul.children.length > 0;
    };
    $("#examples-empty").hidden = !fill($("#examples-empty .examples-list"), (href, e, id) =>
      h("a", { class: "example", href, "aria-label": `${e.title}, arXiv ${id}: open the example drawing` },
        h("span", { class: "ex-title" }, e.title), h("span", { class: "ex-id" }, `arXiv:${id}`)));
    $("#examples-rail").hidden = !fill($("#examples-rail .rail-examples-list"), (href, e, id) =>
      h("a", { href, "aria-label": `${e.short || e.title}, arXiv ${id}: open the example drawing of ${e.title}` }, e.short || e.title, " ", h("span", { class: "ex-id" }, id)));
    Empty.update();
  }
}

/**
 * Share links: "Copy share link" in the Export menu, and opening a shared link on load.
 * A link holds the arXiv id and the graph text, so opening one makes no model call: the
 * paper comes from arXiv again and the page checks every citation against it.
 */
class Share {
  // While the page shows a shared link's paper and drawing, the address keeps the link,
  // so reloading opens it again. Changing the paper or the drawing clears the address.
  static version = null;
  static opening = false;
  static resetTimer = 0;

  static start() {
    $("#share-btn").addEventListener("click", Share.copy);
    Share.update();
    Share.open();
  }

  /** The reason the share item is off, or "" when a link can be made. */
  static blocker() {
    if (!page.paper || page.paperLink?.kind !== "arxiv") return "Share links work for papers loaded from arXiv.";
    if (!page.graph) return "Draw the data flow first.";
    return "";
  }

  static update() {
    const btn = $("#share-btn");
    const why = Share.blocker();
    btn.setAttribute("aria-disabled", String(!!why));
    btn.title = why || "Copy a link that opens this paper and drawing";
    $("#share-help").textContent = why || "Opens this paper and drawing with no AI call.";
    if (Share.version !== null && !Share.opening && page.version !== Share.version) {
      Share.version = null;
      Note.hide();
      history.replaceState(null, "", Share.base());
    }
  }

  /** The site root, without the query or hash. */
  static base() {
    const url = new URL(".", location.href);
    url.search = "";
    url.hash = "";
    return url.href;
  }

  static async copy() {
    const why = Share.blocker();
    if (why) {
      announce(why);
      return;
    }
    const link = page.paperLink;
    const url = shareUrl({ base: Share.base(), arxiv: `${link.id}${link.version || ""}`, graphText: toDsl(page.graph) });
    if (!url) {
      announce("A link could not be made for this paper.");
      return;
    }
    const whole = url.includes("#g=");
    const done = whole ? "Paste it anywhere. It opens this drawing with no AI call." : "Copied a link to the paper only: the drawing is too large for a link.";
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      copied = false;
    }
    const btn = $("#share-btn");
    const help = $("#share-help");
    clearTimeout(Share.resetTimer);
    if (copied) {
      btn.querySelector("span").textContent = "Link copied";
      btn.querySelector("use").setAttribute("href", "#i-check");
      btn.classList.add("ok");
      help.textContent = done;
      announce(`Link copied. ${done}`);
      Share.resetTimer = setTimeout(() => {
        btn.querySelector("span").textContent = "Copy share link";
        btn.querySelector("use").setAttribute("href", "#i-link");
        btn.classList.remove("ok");
        Share.update();
      }, 2600);
    } else {
      // No clipboard access: show the link to copy by hand.
      const field = h("input", { class: "menu-field", type: "text", readonly: true, value: url, "aria-label": "Share link" });
      help.replaceChildren("Copy this link:", field);
      field.focus();
      field.select();
      announce("The browser blocked copying. The link is selected in the menu: press Control+C or Command+C.");
    }
  }

  /** Open a shared link from the address, if there is one. */
  static async open() {
    const params = readShareParams(location);
    const { arxiv } = params;
    let { graphText } = params;
    if (!arxiv) return;
    // An example link is labelled as one only when its drawing is the shipped example
    // file for that paper, so a hand-edited link cannot borrow the example label.
    let example = false;
    if (hasExampleMarker(location)) {
      const shipped = await exampleFor(arxiv);
      if (shipped && (!graphText || sameGraphText(graphText, shipped.graphText))) {
        example = true;
        graphText = shipped.graphText;
      }
    }
    Share.opening = true;
    try {
      $("#paper-error").hidden = true;
      let r;
      try {
        r = await page.loadLink(arxiv);
      } catch (error) {
        console.error(error);
        r = { ok: false, reason: "Check your connection and reload the page." };
      }
      if (!r.ok) {
        Side.error(`This ${example ? "example" : "shared link"} opens arXiv:${arxiv}, but the paper could not be loaded from arXiv. ${r.reason}`);
        return;
      }
      if (!graphText) {
        Note.show("Opened the paper from a shared link. Press Draw the data flow to draw it.");
      } else {
        const drawn = page.render({ graph: graphText });
        if (drawn.ok) {
          const lost = drawn.parse_errors ? ` ${drawn.parse_errors.length} line(s) of the drawing could not be read and were left out.` : "";
          const r = page.report;
          const counts = `${r.grounded} cited, ${r.inferred.length} inferred.${lost}`;
          if (example) Note.show(`Example drawing — prepared in advance, not drawn by the agents just now. Every citation is checked again in your browser: ${counts}`, { example: true });
          else Note.show(`Opened from a shared link. Citations were checked again in your browser: ${counts}`);
        } else {
          Note.show("Opened the paper from a shared link, but its drawing could not be read. Press Draw the data flow to draw it again.");
        }
      }
      Share.version = page.version;
    } finally {
      Share.opening = false;
      Share.update();
    }
  }
}

/**
 * Node ids, node labels and passage refs in the assistant's replies become small buttons
 * that point at the node on the board. Only text nodes of finished replies change; the
 * reply's words stay as they are and no model call is made.
 */
class ChatLinks {
  static seen = new WeakMap();
  static timer = 0;
  static SKIP = ".ns-turn-status, .ns-consent, .ns-linker, .ns-private-note, .ns-action-window";

  static start() {
    const root = document.querySelector('#agent-app [data-ns-slot="chat"]') || $("#agent-app");
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "characterData" || [...r.addedNodes].some((n) => !(n instanceof Element && n.classList.contains("df-ref")))) {
          ChatLinks.schedule();
          return;
        }
      }
    }).observe(root, { childList: true, subtree: true, characterData: true });
    root.addEventListener("click", (e) => {
      const btn = e.target instanceof Element && e.target.closest(".df-ref");
      if (btn) ChatLinks.go(btn.dataset.node);
    });
  }

  static schedule(wait = 300) {
    clearTimeout(ChatLinks.timer);
    ChatLinks.timer = setTimeout(ChatLinks.scan, wait);
  }

  static go(id) {
    const r = page.focus(id);
    if (!r.ok) {
      announce("That node is not on the current drawing.");
      return;
    }
    if (matchMedia("(max-width: 900px)").matches) {
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      $("#board").scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    }
  }

  static scan() {
    if (!page.graph) return;
    // The runtime adds a reply whole when its turn completes; wait out a running turn.
    if (document.querySelector('#agent-app [data-turn-active="true"]')) {
      ChatLinks.schedule(800);
      return;
    }
    let match = null;
    for (const msg of document.querySelectorAll("#agent-app .ns-msg.bot")) {
      if (msg.matches(ChatLinks.SKIP)) continue;
      const mark = `${page.version}:${msg.textContent.length}`;
      if (ChatLinks.seen.get(msg) === mark) continue;
      ChatLinks.seen.set(msg, mark);
      match ||= ChatLinks.matcher();
      ChatLinks.link(msg, match);
    }
  }

  /** What to look for in the current graph. */
  static matcher() {
    const nodes = page.graph.nodes;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const byLabel = new Map();
    for (const n of nodes) {
      const key = String(n.label || "").trim().toLowerCase();
      if (key.length >= 3 && !byLabel.has(key)) byLabel.set(key, n);
    }
    const byPassage = new Map();
    for (const n of nodes) if (n.grounded && n.passageId && !byPassage.has(n.passageId)) byPassage.set(n.passageId, n);
    // In plain prose only ids that read as identifiers (enc_attn, layer2, ffnBlock), so
    // ordinary words such as "encoder" stay text unless they are in code, bold or quotes.
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const plainIds = nodes.map((n) => n.id).filter((id) => id.length >= 2 && /[_\d-]|[a-z][A-Z]/.test(id)).sort((a, b) => b.length - a.length);
    const parts = ['(["“])([^"”\\n]{3,80})["”]', "(?<![\\w-])(p\\d{1,4})(?![\\w-])", "(§\\d+(?:\\.\\d+)*)"];
    if (plainIds.length) parts.push(`(?<![\\w-])(${plainIds.map(esc).join("|")})(?![\\w-])`);
    const sectionNode = (ref) => nodes.find((n) => n.grounded && n.section && (n.section === ref || n.section.startsWith(`${ref} `)));
    return { byId, byLabel, byPassage, sectionNode, re: new RegExp(parts.join("|"), "g") };
  }

  /** The node a whole piece of text names: an id, or a label in any case. */
  static named(text, m) {
    const t = text.trim();
    return m.byId.get(t) || m.byLabel.get(t.toLowerCase()) || null;
  }

  static button(node, visible, kind) {
    const name = visible === node.label ? `${visible}: show it on the board` : `${visible}: show ${node.label} on the board`;
    return h("button", { type: "button", class: `df-ref df-ref-${kind}`, "data-node": node.id, "aria-label": name, title: `Show ${node.label} on the board` });
  }

  static link(msg, m) {
    // Code, bold and italic spans whose whole text names a node.
    for (const el of msg.querySelectorAll("code, strong, b, em")) {
      if (el.closest("pre, a, button, .df-ref")) continue;
      const node = ChatLinks.named(el.textContent, m);
      if (!node) continue;
      const btn = ChatLinks.button(node, el.textContent.trim(), el.tagName === "CODE" ? "id" : "label");
      el.replaceWith(btn);
      btn.append(el);
    }
    // Plain text: quoted labels, identifier-like ids, passage ids and section numbers.
    const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT, {
      acceptNode: (t) => (t.parentElement.closest("pre, a, button, code, .df-ref, input, textarea") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    const linked = new Set();
    for (const t of texts) {
      const text = t.data;
      const out = [];
      let end = 0;
      m.re.lastIndex = 0;
      let hit;
      while ((hit = m.re.exec(text))) {
        let node = null;
        let start = hit.index;
        let word = hit[0];
        let kind = "id";
        if (hit[1]) {
          node = m.byLabel.get(hit[2].trim().toLowerCase()) || m.byId.get(hit[2].trim());
          if (!node) {
            m.re.lastIndex = hit.index + 1;
            continue;
          }
          start = hit.index + 1;
          word = hit[2];
          kind = "label";
        } else if (hit[3]) {
          node = m.byPassage.get(hit[3]);
          kind = "ref";
        } else if (hit[4]) {
          node = m.sectionNode(hit[4]);
          kind = "ref";
        } else if (hit[5]) {
          node = m.byId.get(hit[5]);
          // Link a bare id once per reply; repeating buttons would make prose hard to read.
          if (node && linked.has(node.id)) node = null;
        }
        if (!node) continue;
        linked.add(node.id);
        out.push(text.slice(end, start));
        const btn = ChatLinks.button(node, word, kind);
        btn.textContent = word;
        out.push(btn);
        end = start + word.length;
        if (hit[1]) m.re.lastIndex = end + 1;
      }
      if (!out.length) continue;
      out.push(text.slice(end));
      t.replaceWith(...out.filter((x) => x !== ""));
    }
  }
}

// Connect the page object's hooks to the view.
page.ui = {
  paper: (summary) => {
    Side.paper(summary);
    Share.update();
  },
  graph: async (graph, opts = {}) => {
    $("#undo-btn").disabled = page.history.length === 0;
    $("#export-menu").classList.toggle("disabled", !graph);
    Share.update();
    ChatLinks.schedule();
    Empty.update();
    Side.levels();
    Side.sections();
    Side.crumbs();
    Inspector.show(null);
    if (!graph) {
      Board.view?.clear();
      $("#outline").hidden = true;
      return;
    }
    if (Board.textMode) $("#outline").hidden = false;
    Side.outline();
    await Board.draw({ animate: opts.animate !== false });
    const r = page.report;
    announce(`Drew ${graph.title}: ${r.nodes} nodes, ${r.grounded} cited, ${r.inferred.length} inferred.`);
  },
  select: (id, { center } = {}) => {
    Board.view?.select(id, { center });
    Inspector.show(id);
    Side.crumbs();
    if (Board.textMode) Side.outline();
  },
  expand: ({ focus } = {}) => {
    Board.wipeTo(focus);
  },
  busy: (on, text) => {
    if (on && !Assistant.linkRelease) Assistant.linkRelease = Busy.show(text || "Working…");
    else if (on) Busy.text(text);
    else if (Assistant.linkRelease) {
      Assistant.linkRelease();
      Assistant.linkRelease = null;
    }
  },
};

Board.start();
PaperInput.start();
Exporter.start();
Note.start();
ChatLinks.start();
Side.levels();
Empty.update();
Share.start();
Examples.start();
document.addEventListener("dataflow:assistant-ready", (e) => Assistant.ready(e.detail));
if (window.__dataflowAssistant) Assistant.ready(window.__dataflowAssistant);
$("#draw-btn").addEventListener("click", () => Assistant.ask(DRAW_REQUEST));
