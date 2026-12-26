# Data Flow

**Turn a machine-learning paper into an interactive data-flow graph, with every node cited.**

Data Flow is an open agentic website built for the [Cognizant Agentic Web challenge](https://cognizant-agenticweb.devpost.com/). You upload a paper (PDF), paste an arXiv link, or paste its text. An agent network running in your browser then reads it and draws how data moves through the method on a chalkboard-style board:

- the **pipeline** (data → preprocessing → model → objective → inference),
- with the **model architecture nested inside**, and blocks you can open down to individual layers,
- and **tensor shapes on the edges** where the paper states them.

Click any node to see its parameters and the **exact passage it came from**. The site checks every quote the agents cite against the paper's text. A node whose quote cannot be found is drawn **hatched, as inferred**, so a guess never passes as a fact.

Live site: https://bachnguyennn.github.io/Data_Flow/

## How it works

```
Paper (PDF / arXiv link / text) ──► parsed in the browser ──► sections + passages + search index
                                                                   │
Visitor ──► dataflow_guide (front agent)                           │ website_* site actions
              ├─► paper_reader     search_paper, read_section ─────┤
              ├─► graph_architect  get_method_pack, render_dataflow│──► quote check ──► board (Cytoscape + ELK)
              │                    (search/read only if missing) ──┤
              └─► focus_node, get_paper_overview ──────────────────┘
```

| Agent | Job |
| --- | --- |
| `dataflow_guide` | Talks to the visitor. Sends drawing requests to the architect and questions about the paper to the reader. Explains what is on the board. |
| `paper_reader` | Answers questions from the paper's text, with quotes, sections and pages. |
| `graph_architect` | Reads the method pack and draws the whole graph in one `render_dataflow` call. A clean drawing ends its turn without another model call. |

| Site action | Effect | What it does |
| --- | --- | --- |
| `get_paper_overview` | read | Title, abstract, sections, and what the board shows now |
| `get_method_pack` | read | One call with what drawing needs: title, short abstract, and the method, model, data and training sections (picked by heading, then by a fixed BM25 query) with passage ids, about 11,000 characters at most; lists the sections left out |
| `search_paper` | read | BM25 search over the paper's passages: 3 results by default (at most 6), 600 characters each; passages the agent already got come back as "already shown" |
| `read_section` | read | One whole section with passage ids |
| `render_dataflow` | write | Takes the graph as compact text (one line per node or edge, `@pN anchor` citations), checks it, verifies every anchor, and draws it. Unreadable lines are skipped and reported. Can be undone with **Undo drawing**. |
| `focus_node` | write | Selects a node, opens the blocks around it, and returns its details and source passage |
| `load_paper_link` | write | Loads an arXiv paper from a link or id the visitor gives in the chat (arXiv only) |

The network is written in Neuro SAN HOCON (`data_flow.hocon`) and built to `data_flow.network.json`. It runs in the browser on the reference runtime from [cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web) (`runtime/`, copied unchanged). The site follows the [Worldwide Agentic Web MVP spec](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md). It publishes `agent-manifest.json`, the network file, `links.json` and the discovery files with CORS, so other agent sites can call the network at:

```
https://bachnguyennn.github.io/Data_Flow/data_flow
```

Another site that calls it gets no site tools, because there is no paper loaded there, so the assistant points its visitors to this page.

### Token budget

One "Draw the data flow" request on a 10-page paper, counted with the o200k tokenizer on a simulated run:

| | Model calls | Input tokens | Output tokens |
| --- | --- | --- | --- |
| Before: guide reads the overview, architect reads the overview, 2 sections and 4 searches, renders JSON, then writes a summary | 12 | 54,183 | 3,014 |
| Now: guide → architect: `get_method_pack` → `render_dataflow` (graph text) → done | 4 | about 7,750 | about 1,370 |

What changed: the method pack replaces the overview, section reads and searches with one capped read; the graph is drawn from line text instead of a JSON schema (the format is taught once, in the architect's instructions); a clean drawing returns `end_agent_with`, so the architect's turn ends without a summary call; shared rules are shorter and visitor-facing rules go only to the guide. If the architect still needs a search, or must fix a drawing, a run costs about 12,000–13,000 input tokens.

## Using it

1. Add a paper: **Upload a PDF**, paste an **arXiv link or id** (for example `1706.03762`), paste a PDF link from a site that allows it, **Paste the text instead**, or **try the sample**. The sample is a short Transformer summary written for this demo; it is not the original paper.
2. Open **AI model settings** on the right and add your own key. Hosted [Otari](https://otari.ai) with `alibaba/qwen3.8-flash` is the default. OpenAI, OpenRouter, Anthropic and any OpenAI-compatible router with browser CORS also work. Your key stays in this browser and goes only to the provider you choose.
3. Press **Draw the data flow**, or ask in the chat. Use **Level** (Pipeline / Model / Blocks) or double-click a block to open it, click nodes to inspect them, toggle **Text view** for an ordered list, and **Export** to PNG, SVG, Mermaid or JSON.

**arXiv links:** your browser fetches the paper straight from arxiv.org, trying its HTML version first (clean sections, equations kept as LaTeX) and then the PDF. Nothing passes through another server, and the paper card links back to the arXiv page. Other sites' PDF links work only when that site allows browser access (CORS); otherwise download the PDF and drop it in.

**Privacy:** the PDF is parsed in your browser and never uploaded. The passages the agents read and your messages go to the AI provider you pick. When you are done on a shared computer, use **Delete setup** in the settings and close the tab.

## Run locally

Needs Node.js 22+.

```shell
node tools/agentify-website/scripts/serve_site.mjs . --port 8080
# open http://127.0.0.1:8080/
```

On `localhost`/`127.0.0.1` the runtime also keeps your key in a cookie that any local site can read, so use a key with a low spending limit.

## Tests and checks

```shell
node --test "tests/*.test.mjs"                       # parser, search, quote check, graph logic, page operations
node tools/agentify-website/scripts/build_network.mjs data_flow.hocon --manifest agent-manifest.json --check
```

The challenge's conformance check (`conformance/check_site.mjs` in the agentic-web repo) passes Stage 1 against a local copy: `--local-site --scripted-only`. Every published file passes, and the page runs the network, calls a grounded site action, and sends the key only to the router.

To change the agents, edit `data_flow.hocon` and rebuild (without `--check`). Never edit `data_flow.network.json`, `agent-mcp.json`, `.well-known/` or `bridge/` by hand.

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `styles.css`, `favicon.svg` | The page |
| `js/paper.js` | PDF and text parsing, sections, passages, search, quote verification |
| `js/paper-link.js`, `js/pdf.js` | arXiv id parsing, loading papers from links (arXiv HTML, then PDF), loading pdf.js |
| `js/graph-model.js` | Graph schema, grounding, nesting levels, Mermaid and outline export |
| `js/graph-view.js` | The board: Cytoscape rendering, ELK layout, draw-on animation, SVG export |
| `js/app.js` | The page object shared by the page's buttons and the site actions |
| `js/main.js` | Wires the page object to the board, rails and assistant |
| `site.js`, `site-actions.js` | Boots the agent runtime and registers the site actions |
| `data_flow.hocon` → `data_flow.network.json` | The agent network (source → built) |
| `agent-manifest.json`, `links.json`, `agent-mcp.json`, `.well-known/`, `bridge/` | Public agentic-web files |
| `runtime/` | Reference browser runtime (Apache-2.0, unchanged) |
| `vendor/` | Cytoscape.js (MIT), elkjs (EPL-2.0), pdf.js (Apache-2.0), with licenses |
| `fonts/` | Atkinson Hyperlegible Next/Mono and Source Serif 4 (SIL OFL 1.1) |
| `tools/agentify-website/` | Build and serve scripts from agentic-web (Apache-2.0) |
| `tests/` | Node tests |
| `PRODUCT.md`, `DESIGN.md` | Product and design records |

Deployment: `.github/workflows/pages.yml` runs the checks and tests, then publishes only the site files to GitHub Pages.

## Limits

- Static hosting only: there is no server, so visitors bring their own key, and PDF links work only from sites that allow browser access (arXiv does; ACL Anthology and NeurIPS do not).
- Text is extracted from the PDF only. Figures, images and scanned pages are not read; for a scan, paste the text.
- Long papers are read through search and sections, not all at once, so a component the agents never searched for can be missed. Ask for it by name.
- `write` actions (drawing and selecting) run without a confirmation dialog. Both only change the board and can be undone.
- The network file, including the agents' instructions, is public, as the spec requires.
