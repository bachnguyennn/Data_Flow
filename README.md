# Data Flow

**Turn a machine-learning paper into an interactive data-flow graph, with every node cited.**

Live site: **https://bachnguyennn.github.io/Data_Flow/** · Agent network: `https://bachnguyennn.github.io/Data_Flow/data_flow`

Data Flow is an open agentic website built for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/). Load a paper (upload a PDF, paste an arXiv link, or paste text). Agents running in your browser read it and draw how data moves through the method on a chalkboard-style board. Click any node to see the sentence in the paper it came from.

<!-- Screenshots go here after the first live run with a real model. -->

## The problem

Students and researchers learn a new method by rebuilding its data flow in their heads: what goes in, which blocks it passes through, what shape comes out, and what the loss is computed on. Papers spread that across prose, equations, a hyperparameter table and a figure that is often missing, simplified or inconsistent with the text.

Asking a chatbot to "explain the architecture" gives a fluent answer you cannot check. A component it invents looks exactly like one the paper describes.

Data Flow draws the method as a graph you can explore, and **every node either cites a sentence that the site has found in the paper, or is visibly marked as inferred.**

## What it does

- **Nested data flow.** The pipeline (data → preprocessing → model → objective → inference) holds the model architecture, whose blocks open down to individual layers. Switch levels with **Pipeline / Model / Blocks**, or double-click a block.
- **Tensor shapes on edges**, where the paper states them. Residual, gradient and conditioning paths are drawn differently from the main data path.
- **Grounded nodes.** The agents cite a passage and the first words of a sentence for each node. The site, not the model, looks up those words in the paper. A node whose citation is found shows the full sentence in the inspector. A node whose citation is not found is drawn hatched, labelled "inferred", and listed back to the agent.
- **Ask about the paper.** A chat assistant answers questions about losses, datasets and settings with quotes and section numbers, and can select any node on the board to explain it.
- **Papers from anywhere the browser can reach:** PDF upload, arXiv links and ids (fetched directly from arxiv.org; the HTML version first for clean sections and LaTeX equations, then the PDF), PDF links from sites that allow browser access, or pasted text.
- **Accessible and exportable.** **Text view** lists the whole graph in data-flow order for keyboard and screen-reader users. Export as PNG, SVG, Mermaid or JSON. Motion turns off under reduced-motion settings.

## How it uses the open agentic web spec

Data Flow follows the [Worldwide Agentic Web MVP spec](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md) and passes the challenge's Stage 1 conformance check against the live site.

| Spec piece | In Data Flow |
| --- | --- |
| Agent network file | `data_flow.hocon` (Neuro SAN HOCON) built to `data_flow.network.json`, public with CORS |
| Manifest and discovery | `agent-manifest.json`, `links.json`, `agent-mcp.json`, `.well-known/nsdeploy*.json` |
| Runtime in the browser | `runtime/`, the agentic-web reference runtime, with two small additions described below |
| Interface for people and agents | The board and chat on the page; seven site actions exposed to the agents as `website_*` tools |
| LLM and key settings | Bring your own key, stored only in the visitor's browser. Hosted [Otari](https://otari.ai) with `alibaba/qwen3.8-flash` is the default; OpenAI, OpenRouter, Anthropic and other OpenAI-compatible routers also work |
| Interacting with the website | Agents read the paper and draw on the board through site actions |
| Being called by other sites | The network is published at `https://bachnguyennn.github.io/Data_Flow/data_flow`. A caller gets the paper agents but no site tools, since no paper is loaded on its side, so the assistant points its visitors to this page |

### Agents

```
Paper (PDF / arXiv link / text) ──► parsed in the browser ──► sections, passages, search index
                                                                   │
Visitor ──► dataflow_guide (front agent)                           │ website_* site actions
              ├─► paper_reader     search_paper, read_section ─────┤
              ├─► graph_architect  get_method_pack, render_dataflow├──► citation check ──► board (Cytoscape + ELK)
              │                    (search and read only if needed)┤
              └─► focus_node, load_paper_link ─────────────────────┘
```

| Agent | Job |
| --- | --- |
| `dataflow_guide` | Talks to the visitor. Sends drawing requests to the architect and questions about the paper to the reader, loads arXiv links given in the chat, and explains what is on the board. |
| `paper_reader` | Answers questions from the paper's text, with quotes and section numbers. |
| `graph_architect` | Reads the method pack and draws the whole graph in one call. A clean drawing ends its turn without another model call. |

### Site actions

| Action | Effect | What it does |
| --- | --- | --- |
| `get_paper_overview` | read | Title, abstract, sections, and what the board shows now |
| `get_method_pack` | read | Everything drawing needs in one capped read: the model, method, data and training sections, picked by heading (with a BM25 fallback), with passage ids |
| `search_paper` | read | BM25 search over passages: 3 short results by default, skipping passages already shown |
| `read_section` | read | One whole section with passage ids |
| `render_dataflow` | write | Takes the graph as compact text, verifies every citation, and draws it. Unreadable lines are skipped and reported back. **Undo drawing** reverts it. |
| `focus_node` | write | Selects a node, opens the blocks around it, and returns its details and source sentence |
| `load_paper_link` | write | Loads an arXiv paper from a link or id given in the chat (arXiv only, so text inside a paper cannot send the agents to other sites) |

## Keeping it cheap: the graph as text

Visitors pay for their own model calls, so a drawing has to be cheap. Two things do most of the work.

**1. The site reads before the model does.** Instead of the agent searching the paper step by step, plain JavaScript picks the sections that describe the architecture, training and data and hands them over in one capped read (`get_method_pack`).

**2. The model writes the graph as a few lines of text, not JSON.** The site parses it into the graph and draws it. The model never produces a picture or layout. One line per node, one per edge:

```
title Transformer
model: Transformer [group]
 emb: Input embedding [embedding]
 pos: Positional encoding [positional]
 enc: Encoder layer [group] x6 @p4 The encoder is a stack of N = 6 identical layers.
  attn: Multi-head self-attention [attention] {h=8, d_k=64} @p7 We use h = 8 parallel attention heads
  ffn: Feed-forward [mlp] {d_ff=2048} @p8 the inner layer has dimension d_ff = 2048
  norm: Add & norm [norm]
emb -> pos : B x n x 512
pos -> attn -> norm -> ffn
pos ~> norm
```

- Indentation nests a node in the block above it.
- `[kind]` sets the colour and shape, `xN` repeats a block, and `{...}` holds parameters.
- `@p7 …` cites passage 7 with the first words of the sentence.
- `->` is data, `~>` residual, `=>` gradient, `?>` conditioning; `: shape` labels an edge.

For the same 15-node graph this is 408 tokens, against 788 for compact JSON.

Token counts for one "Draw the data flow" request on a 10-page paper. These are **simulated** runs counted with the o200k tokenizer; real counts appear in the agent trace after every turn.

| | Model calls | Input tokens | Output tokens |
| --- | --- | --- | --- |
| First version: overview, section reads and searches, JSON graph, then a summary | 12 | 54,183 | 3,014 |
| Now: method pack, graph text, done | 4 | about 7,750 | about 1,370 |

If the architect needs one more search or must fix a line, a run costs about 12,000–13,000 input tokens.

## Building blocks for the community

These parts are written so other agentic sites can reuse them:

- **Graph text format and parser** (`js/graph-model.js`: `parseDsl`, `toDsl`, `dslInputSchema`, `DSL_GUIDE`). A compact way for any agent to draw a nested, typed graph through one tool call. It reports errors line by line so a fix costs a short follow-up rather than a full redraw. No dependencies.
- **Citation checking** (`js/paper.js`: `verifyQuote`). Checks a short anchor against the passage the agent cited, expands it to the full sentence, and flags anchors found in a different passage than the one cited.
- **arXiv in the browser** (`js/paper-link.js`). Parses every common arXiv link and id form and loads the paper with no server. arxiv.org sends CORS headers on `/html/` and `/pdf/`, but not on the redirect from `….pdf` URLs, so the loader rebuilds the canonical URL first.
- **Two runtime additions** (`runtime/`, described in `runtime/README.md`):
  - A site action can end an agent's turn by returning `end_agent_with`. This saves the extra model call that agents usually spend summarizing a finished tool result.
  - A token usage meter. It asks the router for streamed usage, totals each visitor turn across all agents, and shows it in the agent trace.

## Using it

1. **Add a paper:** upload a PDF, paste an arXiv link or id (for example `1706.03762`), paste the text, or try the sample. The sample is a short Transformer summary written for this demo, not the original paper.
2. **Add a key:** open **AI model settings** on the right. Your key stays in this browser and goes only to the provider you choose.
3. **Draw:** press **Draw the data flow**, or ask in the chat. Click nodes to inspect them, change **Level**, toggle **Text view**, and **Export** when you are done.

**Privacy:** papers are parsed in your browser and never uploaded to this site. The passages the agents read, and your messages, go to the AI provider you pick. On a shared computer, use **Delete setup** in the settings and close the tab.

## Run locally

Needs Node.js 22+.

```shell
node tools/agentify-website/scripts/serve_site.mjs . --port 8080
# open http://127.0.0.1:8080/
```

On `localhost` the runtime also keeps your key in a cookie that any local site can read, so use a key with a low spending limit.

## Tests and checks

```shell
node --test "tests/*.test.mjs"   # parsing, search, citations, graph text, method pack, page operations
node tools/agentify-website/scripts/build_network.mjs data_flow.hocon --manifest agent-manifest.json --check
```

The conformance check from the agentic-web repo (`conformance/check_site.mjs`) passes Stage 1 against the live site. Every published file passes, and the page runs the network, calls a grounded site action, and sends the key only to the router.

To change the agents, edit `data_flow.hocon` and rebuild without `--check`. Never edit `data_flow.network.json`, `agent-mcp.json`, `.well-known/` or `bridge/` by hand. Every push to `main` runs the checks and tests, then publishes only the site files to GitHub Pages (`.github/workflows/pages.yml`).

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `styles.css`, `favicon.svg` | The page |
| `js/paper.js` | PDF and text parsing, sections, passages, search, citation checking |
| `js/paper-link.js`, `js/pdf.js` | Loading papers from arXiv and other links; loading pdf.js |
| `js/graph-model.js` | Graph format and parser, grounding, nesting levels, Mermaid and outline export |
| `js/graph-view.js` | The board: Cytoscape rendering, ELK layout, draw-on animation, SVG export |
| `js/app.js` | The page object shared by the page's buttons and the site actions, including the method pack |
| `js/main.js` | Wires the page object to the board, rails and assistant |
| `site.js`, `site-actions.js` | Boots the agent runtime and registers the site actions |
| `data_flow.hocon` → `data_flow.network.json` | The agent network (source → built) |
| `agent-manifest.json`, `links.json`, `agent-mcp.json`, `.well-known/`, `bridge/` | Public agentic-web files |
| `runtime/` | The agentic-web reference runtime, with the two additions above |
| `vendor/`, `fonts/` | Third-party libraries and fonts, with their licenses |
| `tools/agentify-website/` | Build and serve scripts from agentic-web |
| `tests/` | Node tests |
| `PRODUCT.md`, `DESIGN.md` | Product and design records |

## Limits

- **Static hosting.** There is no server, so visitors bring their own key, and PDF links only work from sites that allow browser access (arXiv does; ACL Anthology and NeurIPS do not).
- **Text only.** Only the text of a PDF is read. Figures, images and scanned pages are not; for a scan, paste the text.
- **Coverage.** The architect works from the method pack plus any searches it makes, so a component described somewhere unusual can be missed. Ask for it by name.
- **Write actions.** Drawing and selecting run without a confirmation dialog. Both only change the board and can be undone.
- **Public instructions.** The agents' instructions are public in the network file, as the spec requires.

## License

Copyright 2026 Bach Nguyen. Data Flow is open source under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Third-party parts keep their own licenses, listed below.

## Credits and licenses

- Agent runtime, build scripts and spec: [cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web) (Apache-2.0)
- [Cytoscape.js](https://js.cytoscape.org/) (MIT), [elkjs](https://github.com/kieler/elkjs) (EPL-2.0), [pdf.js](https://mozilla.github.io/pdf.js/) (Apache-2.0)
- Fonts: Atkinson Hyperlegible Next and Mono (Braille Institute), Source Serif 4 (Adobe), SIL Open Font License 1.1 (`fonts/OFL.txt`)
- Papers loaded from arXiv stay on arXiv; Data Flow links back to each paper's arXiv page. Thank you to arXiv for use of its open access interoperability.
