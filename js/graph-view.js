// graph-view.js — draws the data-flow graph on the board with Cytoscape and ELK.
// Uses the vendored globals window.cytoscape and window.ELK.

import { CATEGORIES, categoryOf, topoOrder } from "./graph-model.js";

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
  return Math.max(118, Math.min(260, Math.round(label.length * 7.4 + 40)));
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
    this.elk = new window.ELK();
    this.fieldOf = new Map();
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
      "font-size": 13,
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
          "font-size": 11.5,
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
          "font-size": 10.5,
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
      if (n.collapsed) display += `\n${n.childCount} parts · open`;
      const w = n.compound ? 10 : measure(n.collapsed ? `${display.split("\n")[0]}  ` : display);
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
        node.layoutOptions = { "elk.padding": "[top=34,left=30,bottom=30,right=30]" };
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
        "elk.layered.spacing.nodeNodeBetweenLayers": "54",
        "elk.spacing.nodeNode": "40",
        "elk.layered.spacing.edgeNodeBetweenLayers": "24",
        "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
        "elk.layered.crossingMinimization.semiInteractive": "true",
        "elk.edgeRouting": "SPLINES",
      },
      children: (kids.get("__root") || []).map(build),
      edges: view.edges.map((e) => ({ id: e.id, sources: [e.from], targets: [e.to] })),
    };
    const out = await this.elk.layout(root);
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
    const els = this._elements(view);
    const pos = await this._layout(view, els);
    if (token !== this.token) return;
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
      const textW = Math.min(text.length * 8.2, n.width() - 28);
      n.style("text-margin-x", -(n.width() / 2) + textW / 2 + 16);
    });
    if (keepViewport) cy.viewport({ zoom, pan });
    else this.fit();
    if (animate && !reducedMotion()) await this._drawOn(view, token);
  }

  async _drawOn(view, token) {
    const cy = this.cy;
    const leaves = view.nodes.filter((n) => !n.compound);
    const order = topoOrder(leaves, view.edges);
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

  /** Fit the graph into the board, clear of the toolbar above and the legend below. */
  fit() {
    const cy = this.cy;
    if (!cy.elements().length) return;
    const W = cy.width();
    const H = cy.height();
    const top = 64;
    const bottom = W < 700 ? 120 : 92;
    const side = 32;
    const bb = cy.elements().boundingBox({ includeLabels: true });
    const zoom = Math.max(cy.minZoom(), Math.min(1.25, (W - side * 2) / bb.w, (H - top - bottom) / bb.h));
    cy.viewport({
      zoom,
      pan: { x: (W - bb.w * zoom) / 2 - bb.x1 * zoom, y: top + (H - top - bottom - bb.h * zoom) / 2 - bb.y1 * zoom },
    });
  }

  zoomBy(factor) {
    const cy = this.cy;
    const box = this.container.getBoundingClientRect();
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: box.width / 2, y: box.height / 2 } });
  }

  clear() {
    this.cy.elements().remove();
  }

  resize() {
    this.cy.resize();
  }

  select(id, { center = false } = {}) {
    const cy = this.cy;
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
      parts.push(`<text x="${tx(b.x1 + 16)}" y="${ty(b.y1 + 22)}" text-anchor="start" font-size="11.5" font-weight="700" fill="${n.data("fieldInk")}">${esc(n.data("display").toUpperCase())}</text>`);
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
        parts.push(`<text x="${tx(m.x)}" y="${ty(m.y)}" text-anchor="middle" dominant-baseline="middle" font-family="Atkinson Hyperlegible Mono, monospace" font-size="10.5" fill="${MUTED}" stroke="${SLATE}" stroke-width="4" paint-order="stroke">${esc(e.data("shape"))}</text>`);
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
        const y = c.y + (i - (lines.length - 1) / 2) * 16;
        parts.push(`<text x="${tx(c.x)}" y="${ty(y)}" text-anchor="middle" dominant-baseline="middle" font-size="13" font-weight="600" fill="${inferred || collapsed ? (collapsed ? n.data("fieldInk") : CHALK) : "#17221D"}">${esc(line)}</text>`);
      });
    });
    parts.push("</svg>");
    return parts.join("\n");
  }
}
