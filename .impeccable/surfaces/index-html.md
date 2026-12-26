---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: []
---

# Surface: Data Flow app (index.html)

Mode: Operate. Audience: students and researchers reading an unfamiliar ML paper. Job: turn a paper into a grounded, interactive data-flow graph in under a minute, and verify each node against its source passage. Proof: every node cites a passage; inferred nodes are hatched. Constraints: static GitHub Pages, vanilla ES modules, vendored Cytoscape/ELK/pdf.js, agentic-web runtime chat (BYOK, Otari default), WCAG 2.2 AA with a text view of the graph.

## Direction contract

- **THESIS:** The paper's model drawn on a seminar chalkboard: the graph is the board and owns the screen, every mark is grounded in a cited passage. Refuses the white-SaaS canvas of grey rounded boxes with a chat sidebar that dominates.
- **OWN-WORLD:** Slate-green board ground (#26352F), deeper slate rails (#1B2722/#1F2D27), chalk white text and lines (#ECEEE6), coloured chalk as data kinds: yellow embedding/input, pink attention, green feed-forward/MLP, blue normalisation/positional, orange loss/output, lilac data/preprocessing. Flat fills, no chalk texture, no handwriting. Workhorse system sans for UI, tabular monospace for tensor shapes, a serif only for quoted paper passages. Node shape = operation kind; solid fill = cited, hatched blue outline = inferred. Pipeline stages and blocks are flat chalk-dust fields (compound parents). Hairline-ruled inspector modules with small coloured header tabs.
- **STORY:** The visitor drops a PDF or pastes text, sets their model key once, asks for the data flow, watches agent chips show who is working, sees the pipeline appear, opens the model node into its architecture, clicks a node to read the exact passage, asks follow-ups in the chat, exports.
- **FIRST VIEWPORT:** 56px slate header (wordmark, paper title, agent status chips, Export). Three columns: 248px left rail (paper input, sections cited, level switch), the board centre (breadcrumbs, zoom/fit/text-view tools, legend bottom-left), 372px right rail (inspector modules on top, chat below). Empty state: the board shows how to start, with a sample-paper button.
- **FORM:** Grounded list position 3 of 7 (seminar chalkboard), seed:994c1474f876b328. Signature move: edges draw on like chalk strokes as the graph lands, and opening a node wipes the board and redraws the nested level.
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"

Raises: labanotation (strict encoding legend), datamatics (tabular mono shapes), doujin (passage and node light each other), zoo (stage colour fields fully committed), jp-dense (hairline inspector modules with header tabs).
