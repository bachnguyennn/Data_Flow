// main.js — connects the page object to the board, the rails and the assistant.

import { App } from "./app.js";
import { Paper } from "./paper.js";
import * as GraphViewModule from "./graph-view.js";
import { loadPdfjs } from "./pdf.js";
import { CATEGORIES, categoryOf, visibleGraph, maxDepth, toMermaid, toOutline, toDsl, topoOrder } from "./graph-model.js";
import { shareUrl, readShareParams } from "./share.js";
import { loadExamples, exampleUrl, exampleFor, hasExampleMarker, sameGraphText } from "./examples.js";

const page = App.page;
const $ = (sel) => document.querySelector(sel);
const LEVEL_NAMES = ["Pipeline", "Model", "Blocks", "Layers", "Detail"];
const AGENT_LABELS = { dataflow_guide: "Guide", paper_reader: "Reader", graph_architect: "Architect" };
const NARROW = matchMedia("(max-width: 900px)");
const TOUCH_OR_NARROW = matchMedia("(pointer: coarse), (max-width: 900px)");
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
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

/**
 * The graph libraries (Cytoscape and ELK, about 1.9 MB) load on first use, not with the
 * page: graph-view.js loads them when it offers loadGraphLibs, else they load here.
 */
const libScripts = new Map();
function loadScript(path) {
  const src = new URL(path, import.meta.url).href;
  if (!libScripts.has(src)) {
    libScripts.set(src, new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.onload = resolve;
      el.onerror = () => {
        libScripts.delete(src);
        el.remove();
        reject(new Error(`Could not load ${path}`));
      };
      document.head.append(el);
    }));
  }
  return libScripts.get(src);
}
function graphLibs() {
  if (typeof GraphViewModule.loadGraphLibs === "function") return GraphViewModule.loadGraphLibs();
  if (window.cytoscape && window.ELK) return Promise.resolve();
  return Promise.all([loadScript("../vendor/cytoscape.min.js"), loadScript("../vendor/elk.bundled.js")]);
}

class Board {
  static view = null;
  static textMode = false;
  static drawing = Promise.resolve();
  static ready = null;
  static lastInsets = null;

  static start() {
    Board.legend();
    TOUCH_OR_NARROW.addEventListener("change", Board.legend);
    $("#fit-btn").addEventListener("click", () => Board.fit());
    $("#zoom-in").addEventListener("click", () => Board.view?.zoomBy(1.25));
    $("#zoom-out").addEventListener("click", () => Board.view?.zoomBy(0.8));
    $("#undo-btn").addEventListener("click", () => {
      const r = page.undo();
      if (r.ok) announce(`Back to the earlier drawing: ${r.title}.`);
    });
    $("#view-btn").addEventListener("click", () => Board.setTextMode(!Board.textMode));
    const watch = new ResizeObserver(() => Board.insets());
    for (const el of [$("#board"), $("#board .board-bar"), $("#legend")]) watch.observe(el);
  }

  /** Load the libraries and make the board, once. Later calls share the same promise. */
  static ensure() {
    if (!Board.ready) {
      Board.ready = (async () => {
        const slow = setTimeout(() => { Board.release = Busy.show("Setting up the board…"); }, 250);
        try {
          await graphLibs();
          if (!window.cytoscape || !window.ELK) throw new Error("The graph libraries are missing.");
          Board.view = new GraphViewModule.GraphView($("#cy"), {
            onSelect: (id) => page.select(id),
            onOpen: (id) => {
              if (page.graph && page.graph.nodes.some((n) => n.parent === id)) page.toggleGroup(id);
            },
          });
          // A reworked view may finish setting up after construction.
          if (Board.view.ready && typeof Board.view.ready.then === "function") await Board.view.ready;
          new ResizeObserver(() => Board.view.resize()).observe($("#cy"));
          if (Board.lastInsets && typeof Board.view.setInsets === "function") Board.view.setInsets(Board.lastInsets);
        } catch (error) {
          console.error(error);
          Board.ready = null;
          $("#crumbs").textContent = "The graph library did not load. Check your connection and try again.";
          throw error;
        } finally {
          clearTimeout(slow);
          Board.release?.();
          Board.release = null;
        }
      })();
    }
    return Board.ready;
  }

  /** Start loading the libraries early, when a drawing is likely soon. */
  static prefetch() {
    Board.ensure().catch(() => {});
  }

  static fit() {
    const v = Board.view;
    if (!v) return;
    if (typeof v.fitAll === "function") v.fitAll();
    else if (typeof v.setInsets === "function" || !Board.lastInsets) v.fit();
    else Board.fitInside(Board.lastInsets);
  }

  /** Fit clear of the insets, for a view that cannot take them itself. */
  static fitInside({ top, bottom, left, right }) {
    const cy = Board.view?.cy;
    if (!cy || !cy.elements().length) return;
    const W = cy.width();
    const H = cy.height();
    const bb = cy.elements().boundingBox({ includeLabels: true });
    if (!bb.w || !bb.h) return;
    const zoom = Math.max(cy.minZoom(), Math.min(1.25, (W - left - right) / bb.w, (H - top - bottom) / bb.h));
    cy.viewport({
      zoom,
      pan: { x: left + (W - left - right - bb.w * zoom) / 2 - bb.x1 * zoom, y: top + (H - top - bottom - bb.h * zoom) / 2 - bb.y1 * zoom },
    });
  }

  /**
   * Tell the view what covers the board: the toolbar strip (with the note) above and the
   * legend below, so fitting keeps the graph clear of both.
   */
  static insets() {
    const board = $("#board");
    const box = board.getBoundingClientRect();
    if (!box.height) return;
    const bar = board.querySelector(".board-bar").getBoundingClientRect();
    const top = Math.ceil(bar.bottom - box.top) + 10;
    board.style.setProperty("--bar-h", `${top}px`);
    const legend = $("#legend");
    const bottom = legend.hidden ? 20 : Math.ceil(box.bottom - legend.getBoundingClientRect().top) + 12;
    const next = { top, bottom, left: 24, right: 24 };
    const last = Board.lastInsets;
    if (last && last.top === top && last.bottom === bottom) return;
    Board.lastInsets = next;
    if (typeof Board.view?.setInsets === "function") Board.view.setInsets(next);
  }

  /** On a phone, pan so the selected node sits above the bottom sheet. */
  static reveal(id) {
    const cy = Board.view?.cy;
    if (!cy || !id || !$("#inspector").classList.contains("sheet")) return;
    const node = cy.getElementById(id);
    if (!node || !node.length) return;
    const box = $("#cy").getBoundingClientRect();
    const top = (Board.lastInsets?.top || 56);
    const bottom = Math.min(box.height, $("#inspector").getBoundingClientRect().top - box.top) - 16;
    if (bottom - top < 60) return;
    const p = node.renderedPosition();
    const dy = p.y < top || p.y > bottom ? (top + bottom) / 2 - p.y : 0;
    const dx = p.x < 16 || p.x > box.width - 16 ? box.width / 2 - p.x : 0;
    if (!dx && !dy) return;
    if (reducedMotion()) cy.panBy({ x: dx, y: dy });
    else cy.animate({ panBy: { x: dx, y: dy }, duration: 260, easing: "ease-out-cubic" });
  }

  static legend() {
    const list = $("#legend");
    list.replaceChildren();
    for (const key of ["data", "embedding", "attention", "layer", "norm", "objective"]) {
      const c = CATEGORIES[key];
      list.append(h("li", {}, h("i", { class: `sw sw-${key}`, style: `--c:${c.color}` }), c.label));
    }
    list.append(h("li", {}, h("i", { class: "sw sw-inferred" }), "Inferred, not cited"));
    list.append(h("li", {}, h("i", { class: "sw sw-group" }), TOUCH_OR_NARROW.matches ? "Block: select it, then Open" : "Block: double-click to open"));
  }

  static async draw({ animate = true, keepViewport = false } = {}) {
    if (!page.graph) return;
    try {
      await Board.ensure();
    } catch {
      return;
    }
    if (!page.graph) return;
    const view = visibleGraph(page.graph, page.expanded);
    Board.drawing = Board.view.render(view, { animate, keepViewport });
    await Board.drawing;
    if (!keepViewport && typeof Board.view.setInsets !== "function") Board.fit();
    Board.view.select(page.selected);
  }

  static async wipeTo(focus) {
    const wipe = $("#wipe");
    const reduce = reducedMotion();
    if (!reduce && !Board.textMode) {
      wipe.classList.remove("go");
      void wipe.offsetWidth;
      wipe.classList.add("go");
      await new Promise((r) => setTimeout(r, 240));
    }
    await Board.draw({ animate: !reduce });
    if (focus) Board.view?.select(focus, { center: true });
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
    $("#legend").hidden = on || !page.graph;
    if (on) {
      Side.outline();
      $("#outline").focus();
    } else if (Board.view) {
      Board.view.resize();
      Board.fit();
    }
  }
}

class Side {
  static paper(summary) {
    Side.clearError();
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
      // A drawing usually follows a paper: fetch the graph libraries meanwhile.
      Board.prefetch();
    }
    Empty.update();
  }

  /** Show an error under the link row; field "link" also marks the link box invalid. */
  static error(text, { field = null } = {}) {
    if (!text) {
      Side.clearError();
      return;
    }
    const el = $("#paper-error");
    el.textContent = text;
    el.hidden = false;
    const input = $("#paper-link");
    if (field === "link") {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", "paper-error link-help");
    }
  }

  static clearError() {
    const el = $("#paper-error");
    el.hidden = true;
    el.textContent = "";
    const input = $("#paper-link");
    input.removeAttribute("aria-invalid");
    input.setAttribute("aria-describedby", "link-help");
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
        title: "Select the first node that cites it",
      }, h("span", { class: "sec-name" }, section), h("span", { class: "visually-hidden" }, " · "),
      h("span", { class: "sec-count" }, String(count)), h("span", { class: "visually-hidden" }, count === 1 ? " node" : " nodes"))));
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
    box.style.setProperty("--n", String(Math.min(top + 1, LEVEL_NAMES.length, 4)));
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

  /**
   * The text view: the hierarchy depth-first, each level in data-flow order, as nested
   * lists. Blocks are rows too, so a keyboard user can select one and open it.
   */
  static outline() {
    const box = $("#outline");
    const keep = document.activeElement?.closest?.("#outline button")?.dataset.id;
    box.replaceChildren();
    if (!page.graph) return;
    const g = page.graph;
    box.append(h("h3", {}, `${g.title}: data flow in order`));
    const info = new Map(toOutline(g).map((x) => [x.id, x]));
    const matched = Weights.matchedIds();
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const parentOf = (n) => (n.parent && byId.has(n.parent) ? n.parent : null);
    const kids = new Map();
    for (const n of g.nodes) {
      const p = parentOf(n);
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(n);
    }
    // The child of parent that is id or holds it, or null when id is elsewhere.
    const under = (id, parent) => {
      let n = byId.get(id);
      while (n) {
        if (parentOf(n) === parent) return n.id;
        n = parentOf(n) ? byId.get(parentOf(n)) : null;
      }
      return null;
    };
    const ordered = (parent) => {
      const list = kids.get(parent) || [];
      const edges = [];
      for (const e of g.edges) {
        const a = under(e.from, parent);
        const b = under(e.to, parent);
        if (a && b && a !== b) edges.push({ from: a, to: b, kind: e.kind });
      }
      return topoOrder(list, edges).map((id) => byId.get(id));
    };
    const list = (parent) => {
      const ol = h("ol", {});
      for (const n of ordered(parent)) {
        const it = info.get(n.id);
        const parts = kids.get(n.id);
        const from = it.from.length ? `from ${it.from.join(", ")}` : parent ? "" : "start";
        const meta = [parts ? `Block · ${parts.length} parts` : it.category, from, it.grounded ? `cited ${it.where}` : "inferred"].filter(Boolean).join(" · ");
        const li = h("li", { class: parts ? "block" : "" }, h("div", { class: "row" },
          h("button", { type: "button", "data-id": n.id, "aria-current": page.selected === n.id ? "true" : null, onclick: () => page.focus(n.id) },
            n.repeat ? `${n.label} ×${n.repeat}` : n.label),
          h("span", { class: "meta" }, matched.has(n.id) ? Weights.tag() : null, meta)));
        if (parts) li.append(list(n.id));
        ol.append(li);
      }
      return ol;
    };
    box.append(list(null));
    if (keep) box.querySelector(`button[data-id="${CSS.escape(keep)}"]`)?.focus();
  }

  /** Mark the selected row in the text view without rebuilding it, so focus stays put. */
  static markOutline() {
    for (const b of document.querySelectorAll("#outline button[data-id]")) {
      if (b.dataset.id === page.selected) b.setAttribute("aria-current", "true");
      else b.removeAttribute("aria-current");
    }
  }
}

class Inspector {
  static show(id) {
    const empty = $("#inspector-empty");
    const body = $("#inspector-body");
    const d = id && page.nodeDetails(id);
    const rail = $(".rail-right");
    if (!d) {
      rail.classList.remove("has-node");
      Sheet.close();
      empty.hidden = false;
      body.hidden = true;
      empty.querySelector("p").textContent = page.graph
        ? "Select a node to see its shapes and the passage it was drawn from."
        : "Select a node once the graph is drawn to see its shapes and the passage it came from.";
      return;
    }
    rail.classList.add("has-node");
    empty.hidden = true;
    body.hidden = false;
    body.replaceChildren();
    const cat = categoryOf(d.kind);
    const isGroup = d.parts.length > 0;
    // A block's own colour is a dark field tint; its tab is chalk so the label reads.
    const color = isGroup || cat === "group" ? "var(--chalk-2)" : CATEGORIES[cat].color;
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

    // The passage comes first: it is why the node can be trusted.
    const src = h("div", { class: "mod" }, h("h4", {}, d.cited ? "Source passage" : "Nearest passage"));
    let quote = null;
    if (d.passage) {
      quote = h("blockquote", { class: "passage" });
      Inspector.marked(quote, d.passage, d.quote || "");
      src.append(quote, h("p", { class: "cite" }, d.where || ""));
    } else {
      src.append(h("p", { class: "detail muted" }, "No passage was linked. Ask the assistant to find where the paper describes this."));
    }
    body.append(src);
    if (d.detail) body.append(h("div", { class: "mod" }, h("h4", {}, "What it does"), h("p", { class: "detail" }, d.detail)));
    // What the released checkpoint shows for this node, when a weights check matched it.
    body.append(Inspector.weightsMod(d.id));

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
      // When the paper states no shape at all, the table stays folded.
      if (rows.every(([, v]) => v === "—")) {
        body.append(h("details", { class: "mod mod-fold" },
          h("summary", {}, h("span", { class: "fold-h" }, "Shapes & parameters ", h("span", { class: "fold-note" }, "· not stated")), icon("chevron")),
          table));
      } else {
        body.append(h("div", { class: "mod" }, h("h4", {}, "Shapes & parameters"), table));
      }
    }
    Sheet.open();
    // A long passage scrolls; let keyboard users reach it.
    requestAnimationFrame(() => {
      if (quote && quote.scrollHeight > quote.clientHeight + 1) {
        quote.tabIndex = 0;
        quote.setAttribute("aria-label", "Source passage");
      }
    });
  }

  /**
   * The "Released weights" module for a node: the checkpoint module it matched, and how
   * the checkpoint's repeat count and config compare with the graph. Labelled as the
   * checkpoint's facts. An empty, hidden placeholder when the node did not match.
   */
  static weightsMod(id) {
    const f = Weights.forNode(id);
    if (!f) return h("div", { id: "insp-weights", hidden: true });
    const mod = h("div", { class: "mod mod-weights", id: "insp-weights" },
      h("h4", {}, "Released weights"),
      h("p", { class: "wt-module" }, dotted(f.match.module)),
      h("p", { class: "wt-from" }, `In the checkpoint ${f.repo}, not the paper.`));
    for (const line of f.lines) {
      mod.append(h("p", { class: "wt-line" }, line.agrees ? icon("check", "icon icon-s") : null, line.text));
    }
    if (f.match.why) mod.append(h("p", { class: "wt-why" }, Weights.sentence(f.match.why)));
    return mod;
  }

  /** Redo the weights module of the open inspector, without moving focus. */
  static refreshWeights() {
    const old = $("#insp-weights");
    if (old && page.selected) old.replaceWith(Inspector.weightsMod(page.selected));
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
    const needKey = Assistant.needsKey();
    $("#board-empty").hidden = hasGraph;
    $("#legend").hidden = !hasGraph || Board.textMode;
    // Steps: the first one not done yet is the current one.
    const steps = [["#step-paper", hasPaper], ["#step-key", !needKey], ["#step-draw", hasGraph]];
    const current = steps.find(([, done]) => !done)?.[0];
    for (const [sel, done] of steps) {
      const li = $(sel);
      li.classList.toggle("done", done);
      li.classList.toggle("current", sel === current);
      if (sel === current) li.setAttribute("aria-current", "step");
      else li.removeAttribute("aria-current");
    }
    const draw = $("#draw-btn");
    const setup = hasPaper && needKey;
    draw.disabled = !hasPaper;
    draw.classList.toggle("needs-key", setup);
    $("#draw-label").textContent = setup ? "Add your AI key to draw" : "Draw the data flow";
    draw.querySelector("use").setAttribute("href", setup ? "#i-settings" : "#i-chalk");
    const hint = $("#draw-hint");
    hint.classList.toggle("warn", setup);
    hint.textContent = !hasPaper ? "Add a paper first." : setup ? `Paper ready: ${page.paper.title}. Next, add your key in AI model settings.` : `Ready: ${page.paper.title}`;
    $("#empty-title").textContent = hasPaper ? "Ready to draw" : "Put a paper on the board";
    $("#examples-empty-h").textContent = needKey ? "No key? Open an example" : "Or open an example";
    Examples.rail();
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
        Side.error("Paste an arXiv link or id, or a PDF link.", { field: "link" });
        input.focus();
        return;
      }
      Side.clearError();
      const button = $("#link-load");
      button.disabled = true;
      try {
        const r = await page.loadLink(value);
        if (r.ok) input.value = "";
        else Side.error(r.reason, { field: "link" });
      } catch (error) {
        console.error(error);
        Side.error("That paper could not be read. If it is a scanned PDF, paste the text instead.", { field: "link" });
      } finally {
        button.disabled = false;
      }
    });
    $("#paper-link").addEventListener("input", () => {
      if ($("#paper-link").getAttribute("aria-invalid")) Side.clearError();
    });
    $("#paper-remove").addEventListener("click", () => page.clearPaper());
  }

  static async load(file) {
    Side.clearError();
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
    // The list of website actions is detail for the curious: it lives in Agent trace.
    const actions = document.querySelector("#agent-app .ns-action-status");
    const traceBox = document.querySelector(".assistant-trace");
    if (actions && traceBox) traceBox.insertBefore(actions, traceBox.querySelector('[data-ns-slot="agents"]'));
    // The conversation scrolls: keyboard users need to reach it.
    const msgs = $("#ns-msgs");
    if (msgs && !msgs.hasAttribute("tabindex")) {
      msgs.tabIndex = 0;
      msgs.setAttribute("role", "region");
      msgs.setAttribute("aria-label", "Conversation");
    }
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
        website_check_released_weights: `${who} is reading the released weights' headers`,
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
      Board.prefetch();
      $("#model-settings").scrollIntoView({ block: "nearest" });
      $("#draw-hint").textContent = "Add your key in AI model settings and select Save and start. Then press Draw the data flow.";
      document.querySelector("#ns-key")?.focus();
      return;
    }
    Board.prefetch();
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
  static shownAt = 0;
  static show(text, { example = false } = {}) {
    $("#board-note-text").textContent = text;
    $("#board-note > .icon use").setAttribute("href", example ? "#i-chalk" : "#i-link");
    $("#board-note").hidden = false;
    Note.shownAt = performance.now();
    Board.insets();
    announce(text);
  }
  static hide() {
    if ($("#board-note").hidden) return;
    $("#board-note").hidden = true;
    Board.insets();
  }
  /** The note has done its job once the visitor pans, zooms or selects. */
  static settle() {
    if (!$("#board-note").hidden && performance.now() - Note.shownAt > 1200) Note.hide();
  }
  static start() {
    $("#board-note-close").addEventListener("click", () => {
      Note.hide();
      $("#board").focus({ preventScroll: true });
    });
    $("#cy").addEventListener("pointerdown", Note.settle);
    $("#cy").addEventListener("wheel", Note.settle, { passive: true });
  }
}

/** On a phone the inspector opens as a bottom sheet over the board when a node is selected. */
class Sheet {
  static returnTo = null;
  static open() {
    const ins = $("#inspector");
    if (!NARROW.matches) return;
    if (!ins.classList.contains("sheet")) {
      Sheet.returnTo = document.activeElement;
      ins.classList.add("sheet");
    }
    ins.scrollTop = 0;
    ins.focus({ preventScroll: true });
    const id = page.selected;
    setTimeout(() => Board.reveal(id), 320);
  }
  static close() {
    const ins = $("#inspector");
    if (!ins.classList.contains("sheet")) return;
    const hadFocus = ins.contains(document.activeElement);
    ins.classList.remove("sheet");
    const back = Sheet.returnTo;
    Sheet.returnTo = null;
    if (hadFocus) (back && back !== document.body && document.contains(back) ? back : $("#board")).focus({ preventScroll: true });
  }
  static start() {
    $("#sheet-close").addEventListener("click", () => page.select(null));
    $("#inspector").addEventListener("keydown", (e) => {
      if (e.key === "Escape" && $("#inspector").classList.contains("sheet")) {
        e.preventDefault();
        page.select(null);
      }
    });
    NARROW.addEventListener("change", () => {
      if (!NARROW.matches) Sheet.close();
      else if (page.selected) Sheet.open();
    });
  }
}

/**
 * Example drawings for visitors with no AI key: links on the empty board and in the paper
 * rail. Each opens a share link with the example marker; see examples.js.
 */
class Examples {
  static list = [];
  static async start() {
    const list = await loadExamples();
    if (!list.length) return;
    Examples.list = list;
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
      h("a", { class: "example", href, onpointerenter: Board.prefetch, onfocus: Board.prefetch },
        h("span", { class: "ex-title" }, e.title), h("span", { class: "visually-hidden" }, ", "), h("span", { class: "ex-id" }, `arXiv:${id}`)));
    Empty.update();
  }

  /**
   * The board lists the examples while it is empty. Once a drawing is up, the paper rail
   * keeps a compact list of the other examples.
   */
  static rail() {
    const box = $("#examples-rail");
    const base = Share.base();
    const current = page.paperLink?.kind === "arxiv" ? page.paperLink.id : null;
    const ul = box.querySelector("ul");
    ul.replaceChildren();
    if (page.paper && page.graph) {
      for (const e of Examples.list) {
        const id = e.arxiv.replace(/v\d+$/, "");
        if (id === current) continue;
        const href = exampleUrl(base, e, e.graphText);
        if (href) ul.append(h("li", {}, h("a", { href, title: e.title }, e.short || e.title)));
      }
    }
    box.hidden = !ul.children.length;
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
    Board.prefetch();
    try {
      Side.clearError();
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

/** Readable names for the config keys js/weights.js compares with the graph. */
const FACT_LABELS = {
  hidden_size: "Width", d_model: "Width", n_embd: "Width",
  num_hidden_layers: "Layers", num_layers: "Layers", n_layer: "Layers", encoder_layers: "Layers",
  num_attention_heads: "Attention heads", num_heads: "Attention heads", n_head: "Attention heads", encoder_attention_heads: "Attention heads",
  intermediate_size: "MLP width", d_ff: "MLP width", n_inner: "MLP width", encoder_ffn_dim: "MLP width",
  patch_size: "Patch size", image_size: "Image size", vocab_size: "Vocabulary",
};
const TREE_LINES = 12;
const MATCH_LINES = 5;

/** Compact parameter count: 86.6M, 1.2B, 590K (as js/weights.js, which loads on first use). */
function fmtParams(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K`;
  return String(n);
}

/** A module path or repo id that wraps after a dot or slash, never inside a name. */
function dotted(path, { keep = false } = {}) {
  const out = [];
  String(path).split(/(?<=[./])(?=[A-Za-z_])/).forEach((part, i) => {
    if (i) out.push(h("wbr"));
    // keep: short parts never break inside (a repo name at its hyphens, say).
    out.push(keep && part.length <= 28 ? h("span", { class: "nowrap" }, part) : part);
  });
  return out;
}

/**
 * "Check against released weights": the paper rail's button and panel for App.page's
 * checkWeights (js/weights.js), plus the inspector row and text-view tag for matched
 * nodes. Everything here is phrased as the checkpoint's facts, never the paper's. The
 * agents' check_released_weights action runs the same page operation, so their checks
 * show here too.
 */
class Weights {
  static running = 0;
  static failure = null; // {text, detail?, final?, paperId} from the last check that found no weights
  static allLines = false;
  static allMatches = false;
  static key = null;

  static start() {
    $("#weights-btn").addEventListener("click", Weights.check);
    // Wrap the page operation so a check started by an agent shows the busy state and
    // its failure too (the page only calls ui.weights once it has a result).
    const run = page.checkWeights.bind(page);
    page.checkWeights = async (...args) => {
      Weights.running += 1;
      Weights.failure = null;
      Weights.render();
      let result = null;
      try {
        result = await run(...args);
        return result;
      } finally {
        Weights.running -= 1;
        Weights.settle(result);
      }
    };
    Weights.render();
  }

  static async check() {
    if (Weights.running) return;
    try {
      await page.checkWeights({});
    } catch (error) {
      console.error(error);
      Weights.failure = { paperId: page.paperId, text: "The released weights could not be read. Try again later." };
      Weights.render();
    }
  }

  /** After a check: keep a failure to show inline, in the visitor's terms. */
  static settle(r) {
    if (r && !r.ok && !/^The visitor loaded a different paper/.test(r.reason || "")) {
      // A result with candidates came back from Hugging Face: nothing official was found.
      const notFound = Array.isArray(r.candidates);
      const n = notFound ? r.candidates.length : 0;
      const others = n === 1
        ? " Hugging Face lists one tagged model, but it looks like a fine-tune or a later paper's model, so it is not compared."
        : ` Hugging Face lists ${n} tagged models, but they look like fine-tunes or later papers' models, so they are not compared.`;
      // final: checking again would find the same; a network failure may pass.
      Weights.failure = notFound
        ? { paperId: page.paperId, final: true, text: "No official checkpoint is tagged with this paper.", detail: n ? others.trim() : "" }
        : { paperId: page.paperId, text: r.reason };
    }
    Weights.render();
  }

  /** ui.weights: a new result (or null when the paper changed). */
  static update(result) {
    if (result && result.ok) Weights.failure = null;
    Weights.allLines = false;
    Weights.allMatches = false;
    Weights.render();
    Side.outline();
    Inspector.refreshWeights();
  }

  /** The last successful check of the loaded paper, or null. */
  static current() {
    const w = page.weights;
    return w && w.ok && w.paperId === page.paperId ? w : null;
  }

  /** current(), only while it describes the drawing on the board. */
  static fresh() {
    const w = Weights.current();
    return w && w.comparison && page.graph && w.graph === page.graph ? w : null;
  }

  static matchedIds() {
    const w = Weights.fresh();
    return new Set(w ? w.comparison.matches.map((m) => m.nodeId) : []);
  }

  /** The text view's small "weights" tag for a matched row. */
  static tag() {
    return h("span", { class: "wt-tag" }, icon("check"), "weights", h("span", { class: "visually-hidden" }, ": matches a module in the released checkpoint. "));
  }

  static sentence(text) {
    const t = String(text).trim();
    return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}`;
  }

  /** How the checkpoint's stacked copies compare with the node's ×N, or null. */
  static repeatOf(c, id) {
    const a = c.repeats_agree.find((x) => x.nodeId === id);
    if (a) return { agrees: true, text: `The released weights stack ${a.repeat} copies, as the graph does.` };
    const d = c.repeats_differ.find((x) => x.nodeId === id);
    if (d) return { text: `The released weights stack ${d.weightsRepeat} copies; the graph gives ×${d.graphRepeat}.` };
    const m = c.repeats_missing.find((x) => x.nodeId === id);
    if (m) return { text: `The released weights stack ${m.weightsRepeat} copies; the graph gives no count.` };
    return null;
  }

  /** What the inspector shows for a node: its matched module and notes, or null. */
  static forNode(id) {
    const w = Weights.fresh();
    if (!w) return null;
    const c = w.comparison;
    const match = c.matches.find((m) => m.nodeId === id);
    if (!match) return null;
    const lines = [];
    const rep = Weights.repeatOf(c, id);
    if (rep) lines.push(rep);
    for (const f of c.config_facts) {
      if (!f.graph || f.graph.nodeId !== id) continue;
      // The layer count read off a block's ×N is the repeat line above.
      if (rep && /^x\d+$/.test(f.graph.text)) continue;
      lines.push(f.graph.agrees
        ? { agrees: true, text: `The released config gives ${f.key} = ${f.value}, as the graph does (${f.graph.text}).` }
        : { text: `The released config gives ${f.key} = ${f.value}; the graph says ${f.graph.text}.` });
    }
    return { repo: w.repo, match, lines };
  }

  /** Config facts to list when no drawing was compared: one per readable name. */
  static configFacts(config) {
    const out = [];
    const seen = new Set();
    for (const [key, label] of Object.entries(FACT_LABELS)) {
      if (seen.has(label) || typeof config?.[key] !== "number") continue;
      seen.add(label);
      out.push({ key, value: config[key] });
    }
    return out;
  }

  /** The folded module tree as lines: numbered copies already collapse into one ×N line. */
  static treeLines(wt, hits) {
    const out = [];
    const shapeOf = (m) => {
      const s = (m.shapes || []).find((x) => /(^|\.)weight /.test(x)) || (m.shapes || [])[0] || "";
      const dims = /\[([^\]]*)\]/.exec(s);
      return dims ? dims[1].split(",").join("×") : fmtParams(m.params);
    };
    const walk = (m, depth) => {
      if (out.length >= 400) return;
      if (m.name) {
        const meta = m.repeat ? `×${m.repeat} · ${fmtParams(m.params_each)} each` : !m.children ? shapeOf(m) : fmtParams(m.params);
        out.push({ depth, name: m.name, meta, hit: hits.has(m.path) });
      }
      for (const s of m.loose || []) {
        const [rel, dims = ""] = s.split(" ");
        out.push({ depth: depth + 1, name: rel, meta: dims.replace(/[[\]]/g, "").split(",").join("×"), hit: hits.has(m.path ? `${m.path}.${rel}` : rel) });
      }
      for (const kid of m.children || []) walk(kid, depth + 1);
    };
    walk(wt.tree, 0);
    return out;
  }

  static summary(w) {
    const c = w.comparison;
    const n = c ? c.matches.length : 0;
    return `Read ${w.repo}: ${fmtParams(w.weights.params)} parameters${c ? `; ${n} drawn node${n === 1 ? "" : "s"} match${n === 1 ? "es" : ""} a released module` : ""}.`;
  }

  static render() {
    const btn = $("#weights-btn");
    const w = Weights.current();
    const busy = Weights.running > 0;
    if (Weights.failure && Weights.failure.paperId !== page.paperId) Weights.failure = null;
    const canCheck = !!page.paper && page.paperLink?.kind === "arxiv" && !!page.graph;
    const stale = !!w && !!page.graph && (!w.comparison || w.graph !== page.graph);
    $("#weights").hidden = !(canCheck || w || busy || Weights.failure);
    const hadFocus = document.activeElement === btn;
    btn.hidden = !(canCheck || busy) || (!busy && ((!!w && !stale) || !!Weights.failure?.final));
    $("#weights-sub").hidden = btn.hidden;
    btn.classList.toggle("is-busy", busy);
    btn.setAttribute("aria-disabled", String(busy));
    $("#weights-label").textContent = busy ? "Reading the headers…" : (w || Weights.failure) ? "Check the released weights again" : "Check against released weights";

    const status = $("#weights-status");
    let text = "";
    let detail = "";
    if (busy) text = "Reading the checkpoint's headers from Hugging Face…";
    else if (Weights.failure) ({ text, detail = "" } = Weights.failure);
    else if (w) text = Weights.summary(w);
    // The panel shows a success; the status line only says it to screen readers.
    status.classList.toggle("visually-hidden", !busy && !Weights.failure && !!w);
    if (status.textContent !== `${text}${detail ? ` ${detail}` : ""}`) {
      const failed = !busy && !!Weights.failure;
      status.replaceChildren(failed ? h("span", { class: "err" }, text) : text, detail ? ` ${detail}` : "");
    }
    Weights.panel(w, stale);
    // The button hides once it has done its job: keep keyboard focus nearby.
    if (hadFocus && btn.hidden) (w ? $("#weights-panel a") : status).focus();
  }

  static panel(w, stale) {
    const box = $("#weights-panel");
    const key = [w, stale, page.graph, Weights.allLines, Weights.allMatches];
    if (Weights.key && key.every((x, i) => x === Weights.key[i])) return;
    Weights.key = key;
    const focusId = box.contains(document.activeElement) ? document.activeElement.id : "";
    box.replaceChildren();
    box.hidden = !w;
    if (!w) return;
    const c = stale ? null : w.comparison;
    const wt = w.weights;
    const label = (id) => w.graph?.nodes.find((n) => n.id === id)?.label || id;
    const code = (text) => h("code", { class: "wt-code" }, dotted(text));

    box.append(
      h("p", { class: "wt-repo" }, h("a", { href: `https://huggingface.co/${w.repo}`, target: "_blank", rel: "noopener noreferrer" },
        h("span", {}, dotted(w.repo, { keep: true })), icon("external", "icon icon-s"), h("span", { class: "visually-hidden" }, " (Hugging Face, opens in a new tab)"))),
      h("p", { class: "wt-note" }, "The checkpoint's own facts, read from its file headers and config. They are not from the paper."));

    const table = h("table", { class: "kv wt-kv" }, h("caption", { class: "visually-hidden" }, "Facts from the released checkpoint"));
    const tb = h("tbody");
    const row = (name, value, extra) => tb.append(h("tr", {}, h("th", { scope: "row" }, name), h("td", {}, value, extra || null)));
    row("Parameters", `${fmtParams(wt.params)}${wt.params_complete ? "" : " (some shards not read)"}`);
    row("Tensors", String(wt.tensors));
    const facts = w.comparison ? w.comparison.config_facts : Weights.configFacts(wt.config);
    for (const f of facts.slice(0, 6)) {
      let extra = null;
      if (c && f.graph) {
        extra = f.graph.agrees
          ? h("span", { class: "wt-agree" }, icon("check", "icon icon-s"), h("span", { class: "visually-hidden" }, " (the graph agrees)"))
          : h("span", { class: "wt-differ" }, ` graph: ${f.graph.text}`);
      }
      row(FACT_LABELS[f.key] || f.key, String(f.value), extra);
    }
    table.append(tb);
    box.append(table);

    if (stale) {
      box.append(h("p", { class: "wt-stale" }, w.comparison
        ? "Compared with an earlier drawing. Check again to compare the one on the board."
        : "Checked before this graph was drawn. Check again to compare it with the board."));
    }

    if (c) {
      const notes = [];
      for (const x of c.repeats_agree) notes.push([true, `${label(x.nodeId)}: the released weights stack ${x.repeat} copies of `, code(x.module), ", as the graph does."]);
      for (const x of c.repeats_differ) notes.push([false, `${label(x.nodeId)}: the released weights stack ${x.weightsRepeat} copies of `, code(x.module), `; the graph gives ×${x.graphRepeat}.`]);
      for (const x of c.repeats_missing) notes.push([false, `${label(x.nodeId)}: the released weights stack ${x.weightsRepeat} copies of `, code(x.module), "; the graph gives no count."]);
      if (notes.length) {
        box.append(h("ul", { class: "wt-notes" }, notes.map(([agrees, ...parts]) => h("li", {}, agrees ? icon("check", "icon icon-s") : null, h("span", {}, ...parts)))));
      }

      box.append(h("h3", { class: "wt-h" }, `Matched on the board${c.matches.length ? ` (${c.matches.length})` : ""}`));
      if (!c.matches.length) {
        box.append(h("p", { class: "wt-empty" }, "No drawn node could be paired with a released module with confidence."));
      } else {
        const shown = Weights.allMatches ? c.matches : c.matches.slice(0, MATCH_LINES);
        const list = h("ul", { class: "wt-matches", id: "wt-matches" });
        for (const m of shown) {
          const light = () => Board.view?.light([m.nodeId]);
          const dim = () => Board.view?.light([]);
          list.append(h("li", {}, h("button", {
            type: "button", onclick: () => page.focus(m.nodeId),
            onmouseenter: light, onfocus: light, onmouseleave: dim, onblur: dim,
          }, h("span", { class: "wt-node" }, label(m.nodeId)), h("span", { class: "visually-hidden" }, " matches "), h("span", { class: "wt-mod" }, dotted(m.module)))));
        }
        box.append(list);
        if (c.matches.length > MATCH_LINES) {
          box.append(h("button", {
            type: "button", class: "linkish wt-more", id: "wt-more-matches", "aria-expanded": String(Weights.allMatches), "aria-controls": "wt-matches",
            onclick: () => { Weights.allMatches = !Weights.allMatches; Weights.render(); },
          }, Weights.allMatches ? "Show fewer matches" : `Show all ${c.matches.length} matches`));
        }
      }
    }

    const hits = new Set(c ? c.matches.flatMap((m) => m.module.split(" + ")) : []);
    const lines = Weights.treeLines(wt, hits);
    const shown = Weights.allLines ? lines : lines.slice(0, TREE_LINES);
    box.append(h("h3", { class: "wt-h", id: "wt-tree-h" }, "Module tree"));
    box.append(h("ol", { class: "wt-tree", id: "wt-tree", "aria-labelledby": "wt-tree-h" }, shown.map((l) => h("li", { class: l.hit ? "hit" : "", style: `--d:${Math.max(0, l.depth - 1)}` },
      h("span", { class: "n" }, dotted(l.name)), h("span", { class: "m" }, l.meta),
      l.hit ? icon("check", "icon icon-s") : null, l.hit ? h("span", { class: "visually-hidden" }, " (matches a drawn node)") : null))));
    if (lines.length > TREE_LINES) {
      box.append(h("button", {
        type: "button", class: "linkish wt-more", id: "wt-more-lines", "aria-expanded": String(Weights.allLines), "aria-controls": "wt-tree",
        onclick: () => { Weights.allLines = !Weights.allLines; Weights.render(); },
      }, Weights.allLines ? `Show the first ${TREE_LINES} lines` : `Show all ${lines.length} lines`));
    }
    box.append(h("p", { class: "wt-foot" }, `Read ${(w.bytes / 1024).toFixed(1)} KB from huggingface.co: file headers and config only.`));
    if (focusId) document.getElementById(focusId)?.focus();
  }
}

// Connect the page object's hooks to the view.
page.ui = {
  paper: (summary) => {
    Side.paper(summary);
    Share.update();
    Weights.render();
  },
  graph: async (graph, opts = {}) => {
    $("#undo-btn").disabled = page.history.length === 0;
    $("#export-menu").classList.toggle("disabled", !graph);
    Share.update();
    Weights.render();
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
    if (id) Note.settle();
    Inspector.show(id);
    Side.crumbs();
    if (Board.textMode) Side.markOutline();
  },
  expand: ({ focus } = {}) => {
    Board.wipeTo(focus);
  },
  weights: (result) => Weights.update(result),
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
Sheet.start();
$("#skip-link").addEventListener("click", (e) => {
  e.preventDefault();
  const target = Board.textMode && !$("#outline").hidden ? $("#outline") : $("#board");
  target.focus();
});
ChatLinks.start();
Weights.start();
Side.levels();
Empty.update();
Share.start();
Examples.start();
document.addEventListener("dataflow:assistant-ready", (e) => Assistant.ready(e.detail));
if (window.__dataflowAssistant) Assistant.ready(window.__dataflowAssistant);
$("#draw-btn").addEventListener("click", () => Assistant.ask(DRAW_REQUEST));
