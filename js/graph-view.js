// graph-view.js — draws the data-flow graph on the board with Cytoscape and ELK.
// The vendored libraries load on first use (loadGraphLibs), and ELK lays out in a Web
// Worker so a large graph does not freeze the page.

import { CATEGORIES, categoryOf, topoOrder } from "./graph-model.js";

const VENDOR = new URL("../vendor/", import.meta.url);
const vendorUrl = (file) => new URL(file, VENDOR).href;

// Zoom for a first view: labels stay at least 11px on screen (14px * 0.8), and the view
// never zooms past COMFORT_ZOOM just to fill the width.
const NODE_FONT = 14;
const READABLE_ZOOM = 0.8;
const COMFORT_ZOOM = 0.9;
const MAX_FIT_ZOOM = 1.25;

/**
 * Load one vendored classic script, or wait for a tag already on the page.
 *
 * :param file: The file name in vendor/.
 * :param ready: Returns true once the script's global exists.
 * :return: A promise that settles when ready() is true.
 */
function addScript(file, ready) {
  if (ready()) return Promise.resolve();
  const src = vendorUrl(file);
  let el = [...document.scripts].find((s) => s.src === src);
  const fresh = !el;
  if (fresh) {
    el = document.createElement("script");
    el.src = src;
    el.async = false;
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error(`${file} took too long to load`)), 60000);
    const done = () => {
      clearTimeout(timer);
      if (ready()) resolve();
      else fail(new Error(`${file} loaded but did not start`));
    };
    function fail(error) {
      clearTimeout(timer);
      if (fresh) el.remove();
      reject(error);
    }
    el.addEventListener("load", done, { once: true });
    el.addEventListener("error", () => fail(new Error(`Could not load ${file}`)), { once: true });
    if (fresh) document.head.append(el);
  });
}

/**
 * Runs ELK layouts in a Web Worker (vendor/elk-worker.min.js), or on the page when the
 * worker cannot start: the browser has no Worker, the policy blocks it, or the file fails.
 */
class LayoutEngine {
  constructor() {
    this.mode = null;
    this.elk = null;
    this.broken = null;
    this.ApiELK = window.ELK;
    try {
      this._startWorker();
    } catch (error) {
      console.warn("Layout worker unavailable; laying out on the page.", error);
      this.mode = null;
    }
  }

  _startWorker() {
    if (typeof Worker !== "function") throw new Error("No Worker in this browser");
    let fail;
    this.broken = new Promise((_, reject) => { fail = reject; });
    this.broken.catch(() => {});
    const workerUrl = vendorUrl("elk-worker.min.js");
    this.elk = new this.ApiELK({
      workerFactory: () => {
        const worker = new Worker(workerUrl);
        const onError = (event) => {
          event.preventDefault?.();
          fail(Object.assign(new Error(event.message || "The layout worker failed"), { workerFailed: true }));
        };
        worker.addEventListener("error", onError);
        worker.addEventListener("messageerror", onError);
        return worker;
      },
    });
    this.mode = "worker";
  }

  async _toPage() {
    try {
      this.elk?.terminateWorker?.();
    } catch {
      // Already gone.
    }
    this.elk = null;
    this.broken = null;
    // elk.bundled.js carries its own in-page worker; elk-api.js alone needs a real one.
    let ELK = window.ELK;
    try {
      this.elk = new ELK();
    } catch {
      const api = window.ELK;
      await addScript("elk.bundled.js", () => window.ELK && window.ELK !== api);
      ELK = window.ELK;
      this.elk = new ELK();
    }
    this.mode = "main";
  }

  /**
   * Lay out one ELK graph.
   *
   * :param graph: The ELK JSON graph.
   * :return: The laid-out graph.
   */
  async layout(graph) {
    if (this.mode === "worker") {
      try {
        return await Promise.race([this.elk.layout(graph), this.broken]);
      } catch (error) {
        if (!error || !error.workerFailed) throw error;
        console.warn("Layout worker failed; laying out on the page.", error);
        await this._toPage();
      }
    }
    if (this.mode !== "main") await this._toPage();
    return this.elk.layout(graph);
  }
}

let libsPromise = null;
let engine = null;

/**
 * Load Cytoscape and ELK once. Safe to call many times, and works when the page already
 * has the script tags. Scripts load from vendor/, so script-src 'self' is enough.
 *
 * :return: A promise for {layout: "worker" | "main"} once window.cytoscape and window.ELK exist.
 */
export function loadGraphLibs() {
  if (!libsPromise) {
    libsPromise = (async () => {
      await Promise.all([
        addScript("cytoscape.min.js", () => typeof window.cytoscape === "function"),
        addScript("elk-api.js", () => typeof window.ELK === "function"),
      ]);
      if (!engine) engine = new LayoutEngine();
      return graphLibsStatus();
    })().catch((error) => {
      libsPromise = null;
      throw error;
    });
  }
  return libsPromise;
}

/** Which libraries are ready and where ELK runs: {loaded, layout: "worker" | "main" | null}. */
export function graphLibsStatus() {
  return { loaded: Boolean(engine && window.cytoscape), layout: engine ? engine.mode || "main" : null };
}

const SLATE = "#26352F";
const CHALK = "#ECEEE6";
const MUTED = "#B9C2BB";
const FONT = '"Atkinson Hyperlegible Next", system-ui, sans-serif';
const MONO = '"Atkinson Hyperlegible Mono", ui-monospace, monospace';
// Flat chalk-dust fields for top-level stages, then deeper blocks.
const FIELDS = [
  { fill: "#2F4A3A", nest: "#375744", ink: "#A9DA8E" },
  { fill: "#3D3F2F", nest: "#494B36", ink: "#F2D46B" },
  { fill: "#423641", nest: "#4F404D", ink: "#F49AB0" },
  { fill: "#2D4150", nest: "#344C5E", ink: "#8CC6EA" },
  { fill: "#393850", nest: "#44435F", ink: "#C7B4F0" },
  { fill: "#463A2F", nest: "#544537", ink: "#F5A36C" },
];

function hatch(color) {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'><path d='M-2 2 L2 -2 M0 9 L9 0 M7 11 L11 7' stroke='${color}' stroke-width='1.4' stroke-linecap='square'/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function measure(label) {
  return Math.max(118, Math.min(272, Math.round(label.length * 8 + 40)));
}

function reducedMotion() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export class GraphView {
  /**
   * :param container: The board element.
   * :param handlers: {onSelect(id|null), onOpen(id)}
   */
  constructor(container, handlers = {}) {
    this.container = container;
    this.handlers = handlers;
    this.fieldOf = new Map();
    this.cy = null;
    this.order = [];
    this.insets = {};
    // Before the libraries load, the view waits for them; render awaits this.ready.
    if (engine && typeof window.cytoscape === "function") {
      this._init();
      this.ready = Promise.resolve(this);
    } else {
      this.ready = loadGraphLibs().then(() => this._init() || this);
    }
  }

  _init() {
    if (this.cy) return;
    const container = this.container;
    this.cy = window.cytoscape({
      container,
      minZoom: 0.15,
      maxZoom: 2.5,
      wheelSensitivity: 0.25,
      boxSelectionEnabled: false,
      autoungrabify: false,
      style: this._style(),
    });
    this.cy.on("tap", "node", (ev) => this.handlers.onSelect?.(ev.target.id()));
    this.cy.on("dbltap", "node", (ev) => this.handlers.onOpen?.(ev.target.id()));
    this.cy.on("tap", (ev) => {
      if (ev.target === this.cy) this.handlers.onSelect?.(null);
    });
  }

  _style() {
    const nodeBase = {
      label: "data(display)",
      "font-family": FONT,
      "font-size": NODE_FONT,
      "font-weight": 600,
      color: "#17221D",
      "text-valign": "center",
      "text-halign": "center",
      "text-wrap": "wrap",
      "text-max-width": "data(textWidth)",
      width: "data(w)",
      height: "data(h)",
      shape: "data(shape)",
      "background-color": "data(color)",
      "border-width": 0,
      "overlay-opacity": 0,
      "transition-property": "opacity, border-width",
      "transition-duration": 160,
    };
    return [
      { selector: "node", style: nodeBase },
      {
        selector: "node.inferred",
        style: {
          "background-color": SLATE,
          "background-image": "data(hatch)",
          "background-repeat": "repeat",
          "background-fit": "none",
          "background-width": 9,
          "background-height": 9,
          "background-clip": "node",
          "background-image-containment": "inside",
          "border-width": 2,
          "border-style": "dashed",
          "border-color": "data(color)",
          color: CHALK,
          "text-background-color": SLATE,
          "text-background-opacity": 0.92,
          "text-background-padding": 3,
          "text-background-shape": "round-rectangle",
        },
      },
      {
        selector: "node.collapsed",
        style: {
          "background-color": "data(fieldFill)",
          color: "data(fieldInk)",
          "border-width": 3,
          "border-style": "double",
          "border-color": "data(fieldInk)",
          shape: "round-rectangle",
        },
      },
      {
        selector: "node.compound",
        style: {
          shape: "round-rectangle",
          "background-color": "data(fieldFill)",
          "background-opacity": 0.86,
          "border-width": 0,
          padding: 30,
          color: "data(fieldInk)",
          "font-size": 12.5,
          "font-weight": 700,
          "text-transform": "uppercase",
          "text-valign": "top",
          "text-halign": "center",
          "text-margin-y": 24,
          "text-max-width": 600,
        },
      },
      {
        selector: "node.compound.nested",
        style: { "background-opacity": 1, "background-color": "data(nestFill)", "border-width": 1.5, "border-style": "dashed", "border-color": "data(fieldInk)" },
      },
      { selector: "node:selected", style: { "border-width": 3, "border-style": "solid", "border-color": CHALK } },
      { selector: "node.inferred:selected", style: { "border-style": "solid", "border-color": CHALK } },
      { selector: ".faded", style: { opacity: 0.28 } },
      { selector: "node.lit", style: { "border-width": 3, "border-style": "solid", "border-color": "#F2D46B" } },
      {
        selector: "edge",
        style: {
          width: 2.2,
          "line-color": CHALK,
          "target-arrow-color": CHALK,
          "target-arrow-shape": "triangle",
          "arrow-scale": 0.9,
          "curve-style": "bezier",
          label: "data(shape)",
          "font-family": MONO,
          "font-size": 11.5,
          color: MUTED,
          "text-background-color": SLATE,
          "text-background-opacity": 1,
          "text-background-padding": 2,
          "text-rotation": "none",
          "overlay-opacity": 0,
        },
      },
      { selector: "edge.residual", style: { "line-style": "dashed", "line-dash-pattern": [5, 5], "line-color": "#8E9C94", "target-arrow-color": "#8E9C94", width: 1.6, "curve-style": "unbundled-bezier", "control-point-distances": [-60], "control-point-weights": [0.5] } },
      { selector: "edge.gradient", style: { "line-style": "dotted", "line-color": "#F5A36C", "target-arrow-color": "#F5A36C", width: 2 } },
      { selector: "edge.condition", style: { "line-style": "dotted", "line-color": "#8CC6EA", "target-arrow-color": "#8CC6EA", width: 1.8 } },
      { selector: "edge.drawing", style: { "line-style": "dashed", "line-dash-pattern": [1400, 1400], "target-arrow-shape": "none" } },
    ];
  }

  _fieldFor(node, graphNodes) {
    // A top-level group keeps the same field colour across redraws.
    const byId = new Map(graphNodes.map((n) => [n.id, n]));
    let top = node;
    while (top.parent && byId.get(top.parent)) top = byId.get(top.parent);
    if (!this.fieldOf.has(top.id)) this.fieldOf.set(top.id, FIELDS[this.fieldOf.size % FIELDS.length]);
    return this.fieldOf.get(top.id);
  }

  _elements(view) {
    const els = [];
    for (const n of view.nodes) {
      const cat = CATEGORIES[categoryOf(n.kind)] || CATEGORIES.other;
      const field = this._fieldFor(n, view.nodes);
      let display = n.repeat ? `${n.label} ×${n.repeat}` : n.label;
      if (n.collapsed) display += `\n${n.childCount} parts · select to open`;
      const w = n.compound ? 10 : measure(n.collapsed ? display.split("\n").reduce((x, y) => (y.length > x.length ? y : x), "") + "  " : display);
      const nested = n.compound && n.parent && view.nodes.some((x) => x.id === n.parent && x.compound);
      const classes = [n.compound ? "compound" : "", nested ? "nested" : "", n.collapsed ? "collapsed" : "", !n.compound && !n.collapsed && !n.grounded ? "inferred" : ""].filter(Boolean).join(" ");
      els.push({
        group: "nodes",
        data: {
          id: n.id,
          parent: n.parent && view.nodes.some((x) => x.id === n.parent && x.compound) ? n.parent : undefined,
          display,
          w,
          h: n.collapsed ? 56 : 44,
          textWidth: w - 20,
          shape: cat.shape,
          color: cat.color,
          hatch: hatch(cat.color),
          fieldFill: field.fill,
          fieldInk: field.ink,
          nestFill: field.nest,
        },
        classes,
      });
    }
    for (const e of view.edges) {
      els.push({ group: "edges", data: { id: e.id, source: e.from, target: e.to, shape: e.shape || "" }, classes: e.kind });
    }
    return els;
  }

  async _layout(view, els) {
    const nodeEls = els.filter((e) => e.group === "nodes");
    const kids = new Map();
    for (const el of nodeEls) {
      const p = el.data.parent || "__root";
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(el);
    }
    const build = (el) => {
      const children = kids.get(el.data.id) || [];
      const node = { id: el.data.id };
      if (children.length) {
        node.children = children.map(build);
        node.layoutOptions = { "elk.padding": "[top=36,left=24,bottom=24,right=24]" };
      } else {
        node.width = el.data.w;
        node.height = el.data.h;
      }
      return node;
    };
    const root = {
      id: "__root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "DOWN",
        "elk.hierarchyHandling": "INCLUDE_CHILDREN",
        // Top-down stays: nodes are wide and short, so a left-to-right flow of the same
        // graph is 4 to 8 times wider than tall. Spacing is a little tighter than ELK's
        // look-alike defaults but keeps room for the tensor-shape labels between layers.
        "elk.layered.spacing.nodeNodeBetweenLayers": "46",
        "elk.spacing.nodeNode": "32",
        "elk.layered.spacing.edgeNodeBetweenLayers": "16",
        "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
        "elk.layered.crossingMinimization.semiInteractive": "true",
        "elk.edgeRouting": "SPLINES",
      },
      children: (kids.get("__root") || []).map(build),
      edges: view.edges.map((e) => ({ id: e.id, sources: [e.from], targets: [e.to] })),
    };
    await loadGraphLibs();
    const out = await engine.layout(root);
    const pos = new Map();
    const walk = (node, ox, oy) => {
      for (const c of node.children || []) {
        const x = ox + c.x;
        const y = oy + c.y;
        if (!c.children || !c.children.length) pos.set(c.id, { x: x + c.width / 2, y: y + c.height / 2 });
        walk(c, x, y);
      }
    };
    walk(out, 0, 0);
    return pos;
  }

  /**
   * Draw a visible graph. With animate, nodes and edges are drawn on like chalk strokes
   * in data-flow order.
   */
  async render(view, { animate = true, keepViewport = false } = {}) {
    // A newer render cancels an older one that is still laying out or drawing on.
    this.token = (this.token || 0) + 1;
    const token = this.token;
    await this.ready;
    const els = this._elements(view);
    const pos = await this._layout(view, els);
    if (token !== this.token) return;
    this.order = topoOrder(view.nodes.filter((n) => !n.compound), view.edges);
    const cy = this.cy;
    cy.elements().stop(true, false);
    const pan = cy.pan();
    const zoom = cy.zoom();
    cy.batch(() => {
      cy.elements().remove();
      for (const el of els) {
        if (el.group === "nodes" && pos.has(el.data.id)) el.position = pos.get(el.data.id);
      }
      cy.add(els);
    });
    // Compound labels sit top-left inside their field, clear of edges entering at the top centre.
    cy.nodes(".compound").forEach((n) => {
      const text = String(n.data("display")).toUpperCase();
      const textW = Math.min(text.length * 8.9, n.width() - 28);
      n.style("text-margin-x", -(n.width() / 2) + textW / 2 + 16);
    });
    if (keepViewport) cy.viewport({ zoom, pan });
    else this.fit();
    if (animate && !reducedMotion()) await this._drawOn(view, token);
  }

  async _drawOn(view, token) {
    const cy = this.cy;
    const order = this.order;
    cy.elements().style("opacity", 0);
    cy.nodes(".compound").animate({ style: { opacity: 1 } }, { duration: 260, easing: "ease-out-cubic" });
    const step = Math.max(18, Math.min(70, 1400 / Math.max(1, order.length)));
    const waits = [];
    order.forEach((id, i) => {
      const node = cy.getElementById(id);
      waits.push(new Promise((resolve) => {
        setTimeout(() => {
          if (token !== this.token) {
            resolve();
            return;
          }
          node.animate({ style: { opacity: 1 } }, { duration: 180, easing: "ease-out-cubic", complete: resolve });
          node.connectedEdges().forEach((edge) => {
            if (edge.target().id() !== id || edge.data("drawn")) return;
            edge.data("drawn", true);
            edge.addClass("drawing");
            edge.style({ opacity: 1, "line-dash-offset": 1400 });
            edge.animate({ style: { "line-dash-offset": 0 } }, {
              duration: 420,
              easing: "ease-out-cubic",
              complete: () => {
                edge.removeClass("drawing");
                edge.removeStyle("line-dash-offset");
              },
            });
          });
        }, i * step);
      }));
    });
    await Promise.all(waits);
    await new Promise((r) => setTimeout(r, 460));
    if (token !== this.token) return;
    cy.elements().removeStyle("opacity");
    cy.edges().removeClass("drawing");
  }

  /**
   * Set what covers the board's edges (toolbar and note above, legend below), in px from
   * each edge, margin included. fit and fitAll keep the graph inside the rest. Missing keys
   * keep their current value; pass null to go back to the defaults.
   *
   * :param insets: {top, bottom, left, right}, or null.
   */
  setInsets(insets) {
    if (!insets) {
      this.insets = {};
      return;
    }
    for (const key of ["top", "bottom", "left", "right"]) {
      const v = Number(insets[key]);
      if (insets[key] !== undefined && Number.isFinite(v) && v >= 0) this.insets[key] = v;
    }
  }

  /** The free part of the board in rendered px: {x, y, w, h}. */
  _area() {
    const cy = this.cy;
    const W = cy.width();
    const H = cy.height();
    const i = { top: 64, bottom: W < 700 ? 120 : 92, left: 32, right: 32, ...this.insets };
    const area = { x: i.left, y: i.top, w: W - i.left - i.right, h: H - i.top - i.bottom };
    // A board too small for its overlays still shows the graph, under them.
    if (area.w < 120) Object.assign(area, { x: 8, w: Math.max(1, W - 16) });
    if (area.h < 120) Object.assign(area, { y: 8, h: Math.max(1, H - 16) });
    return area;
  }

  _box() {
    const cy = this.cy;
    if (!cy || !cy.elements().length) return null;
    const bb = cy.elements().boundingBox({ includeLabels: true });
    return bb.w > 0 && bb.h > 0 ? bb : null;
  }

  _go(viewport, animate) {
    const cy = this.cy;
    cy.stop(true, false);
    if (animate && !reducedMotion()) cy.animate({ ...viewport, duration: 320, easing: "ease-out-cubic" });
    else cy.viewport(viewport);
  }

  /**
   * The first view of a drawing, readable by default. When the whole graph fits with labels
   * at least 11px on screen, it shows the whole graph. Otherwise it fits the width (between
   * READABLE_ZOOM and COMFORT_ZOOM) and pins the top, where the data flow starts, so the
   * visitor pans down the flow. A graph wider than the board at that zoom is centred on the
   * flow's first node.
   *
   * :param options: {animate} to glide there.
   * :return: The zoom chosen, or null with nothing drawn.
   */
  fit({ animate = false } = {}) {
    const bb = this._box();
    if (!bb) return null;
    const a = this._area();
    const all = Math.min(MAX_FIT_ZOOM, a.w / bb.w, a.h / bb.h);
    if (all >= READABLE_ZOOM) return this.fitAll({ animate });
    const zoom = Math.max(READABLE_ZOOM, Math.min(COMFORT_ZOOM, a.w / bb.w));
    let x;
    if (bb.w * zoom <= a.w) x = a.x + (a.w - bb.w * zoom) / 2 - bb.x1 * zoom;
    else {
      // Centre what shows first: the nodes in the top screenful, or else the flow's first node.
      const bottom = bb.y1 + a.h / zoom;
      const seen = this.cy.nodes().filter((n) => !n.isParent() && n.boundingBox().y1 < bottom);
      const sb = seen.length ? seen.boundingBox({ includeLabels: true }) : null;
      const start = this.order.length ? this.cy.getElementById(this.order[0]) : null;
      let cx = (bb.x1 + bb.x2) / 2;
      if (sb && sb.w * zoom <= a.w) cx = (sb.x1 + sb.x2) / 2;
      else if (start && start.length) cx = start.position().x;
      x = a.x + a.w / 2 - cx * zoom;
      x = Math.min(a.x - bb.x1 * zoom, Math.max(a.x + a.w - bb.x2 * zoom, x));
    }
    this._go({ zoom, pan: { x, y: a.y - bb.y1 * zoom } }, animate);
    return zoom;
  }

  /**
   * Show the whole graph, however small (the toolbar's Fit button).
   *
   * :param options: {animate} to glide there.
   * :return: The zoom chosen, or null with nothing drawn.
   */
  fitAll({ animate = false } = {}) {
    const bb = this._box();
    if (!bb) return null;
    const cy = this.cy;
    const a = this._area();
    const zoom = Math.max(cy.minZoom(), Math.min(MAX_FIT_ZOOM, a.w / bb.w, a.h / bb.h));
    this._go({
      zoom,
      pan: { x: a.x + (a.w - bb.w * zoom) / 2 - bb.x1 * zoom, y: a.y + (a.h - bb.h * zoom) / 2 - bb.y1 * zoom },
    }, animate);
    return zoom;
  }

  zoomBy(factor) {
    const cy = this.cy;
    if (!cy) return;
    const box = this.container.getBoundingClientRect();
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: box.width / 2, y: box.height / 2 } });
  }

  clear() {
    this.token = (this.token || 0) + 1;
    this.cy?.elements().remove();
  }

  resize() {
    this.cy?.resize();
  }

  select(id, { center = false } = {}) {
    const cy = this.cy;
    if (!cy) return;
    cy.elements().unselect();
    cy.elements().removeClass("faded");
    if (!id) return;
    const node = cy.getElementById(id);
    if (!node.length) return;
    node.select();
    const keep = node.closedNeighborhood().union(node.ancestors()).union(node.descendants());
    cy.elements().not(keep).not(".compound").addClass("faded");
    if (center) cy.animate({ center: { eles: node }, duration: reducedMotion() ? 0 : 320, easing: "ease-out-cubic" });
  }

  /** Light the nodes citing a passage or section; pass an empty list to clear. */
  light(ids) {
    if (!this.cy) return;
    this.cy.nodes().removeClass("lit");
    for (const id of ids) this.cy.getElementById(id).addClass("lit");
  }

  png() {
    return this.cy.png({ full: true, scale: 2, bg: SLATE, output: "blob" });
  }

  /** A standalone SVG of the board as drawn, without Cytoscape's GPL svg plugin. */
  svg(title) {
    const cy = this.cy;
    const bb = cy.elements().boundingBox({ includeLabels: true });
    const pad = 32;
    const w = Math.ceil(bb.w + pad * 2);
    const h = Math.ceil(bb.h + pad * 2);
    const tx = (x) => (x - bb.x1 + pad).toFixed(1);
    const ty = (y) => (y - bb.y1 + pad).toFixed(1);
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Atkinson Hyperlegible Next, system-ui, sans-serif">`,
      `<title>${esc(title)}</title>`,
      `<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10z" fill="${CHALK}"/></marker></defs>`,
      `<rect width="100%" height="100%" fill="${SLATE}"/>`];
    const sorted = cy.nodes().sort((a, b) => a.ancestors().length - b.ancestors().length);
    sorted.filter(".compound").forEach((n) => {
      const b = n.boundingBox({ includeLabels: false });
      parts.push(`<rect x="${tx(b.x1)}" y="${ty(b.y1)}" width="${b.w.toFixed(1)}" height="${b.h.toFixed(1)}" rx="14" fill="${n.hasClass("nested") ? n.data("nestFill") : n.data("fieldFill")}"/>`);
      parts.push(`<text x="${tx(b.x1 + 16)}" y="${ty(b.y1 + 22)}" text-anchor="start" font-size="12.5" font-weight="700" fill="${n.data("fieldInk")}">${esc(n.data("display").toUpperCase())}</text>`);
    });
    cy.edges().forEach((e) => {
      const s = e.sourceEndpoint();
      const t = e.targetEndpoint();
      const cps = e.controlPoints();
      const d = cps && cps.length ? `M${tx(s.x)} ${ty(s.y)} Q${tx(cps[0].x)} ${ty(cps[0].y)} ${tx(t.x)} ${ty(t.y)}` : `M${tx(s.x)} ${ty(s.y)} L${tx(t.x)} ${ty(t.y)}`;
      const dash = e.hasClass("residual") ? ' stroke-dasharray="5 5"' : e.hasClass("gradient") || e.hasClass("condition") ? ' stroke-dasharray="2 4"' : "";
      parts.push(`<path d="${d}" fill="none" stroke="${CHALK}" stroke-width="2"${dash} marker-end="url(#a)"/>`);
      if (e.data("shape")) {
        const m = e.midpoint();
        parts.push(`<text x="${tx(m.x)}" y="${ty(m.y)}" text-anchor="middle" dominant-baseline="middle" font-family="Atkinson Hyperlegible Mono, monospace" font-size="11.5" fill="${MUTED}" stroke="${SLATE}" stroke-width="4" paint-order="stroke">${esc(e.data("shape"))}</text>`);
      }
    });
    sorted.not(".compound").forEach((n) => {
      const b = n.boundingBox({ includeLabels: false });
      const inferred = n.hasClass("inferred");
      const collapsed = n.hasClass("collapsed");
      const fill = collapsed ? n.data("fieldFill") : inferred ? SLATE : n.data("color");
      const stroke = collapsed ? ` stroke="${n.data("fieldInk")}" stroke-width="3"` : inferred ? ` stroke="${n.data("color")}" stroke-width="2" stroke-dasharray="6 4"` : "";
      const rx = n.data("shape") === "ellipse" || n.data("shape") === "barrel" ? b.h / 2 : 6;
      parts.push(`<rect x="${tx(b.x1)}" y="${ty(b.y1)}" width="${b.w.toFixed(1)}" height="${b.h.toFixed(1)}" rx="${rx.toFixed(1)}" fill="${fill}"${stroke}/>`);
      const lines = String(n.data("display")).split("\n");
      const c = n.position();
      lines.forEach((line, i) => {
        const y = c.y + (i - (lines.length - 1) / 2) * 17;
        parts.push(`<text x="${tx(c.x)}" y="${ty(y)}" text-anchor="middle" dominant-baseline="middle" font-size="${NODE_FONT}" font-weight="600" fill="${inferred || collapsed ? (collapsed ? n.data("fieldInk") : CHALK) : "#17221D"}">${esc(line)}</text>`);
      });
    });
    parts.push("</svg>");
    return parts.join("\n");
  }
}
