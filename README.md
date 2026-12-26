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
- **Check against the released weights.** Ask "check this against the released weights" and the architect finds the paper's official checkpoint on Hugging Face, reads only the safetensors file headers (about 25 KB, never the weights) and compares the module tree with the drawing: parameter count, how many times each block is stacked, and which drawn nodes match a released module. Those facts are labelled as the checkpoint's and never become paper citations. Visitors can run the same check without the assistant: with an arXiv paper loaded and a graph drawn, **Check against released weights** under *Released weights* in the paper rail shows the repo, parameter count, folded module tree and matched nodes, and the inspector adds a "Released weights" row to each matched node.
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
| Interface for people and agents | The board and chat on the page; seven site actions exposed to the agents as `website_*` tools, plus three arXiv reads the bridge shares with other sites |
| LLM and key settings | Bring your own key, stored only in the visitor's browser. Hosted [Otari](https://otari.ai) with `alibaba/qwen3.8-flash` is the default; OpenAI, OpenRouter, Anthropic and other OpenAI-compatible routers also work |
| Interacting with the website | Agents read the paper and draw on the board through site actions |
| Being called by other sites | The network is published at `https://bachnguyennn.github.io/Data_Flow/data_flow`. A caller sends a request with an arXiv id and gets back a cited answer, or a checked graph as Mermaid with a link that opens it on Data Flow (see below) |
| Calling other sites | The guide can ask two partner sites, [Sketch Desk](https://sketch-desk.vercel.app/) (open the drawing as an editable whiteboard) and [Replication Desk](https://replication-desk.pages.dev/) (recheck a reported result's statistics), each only after the visitor allows it on a consent card. Both origins are in `allowed_peers`, with `peer_policy` closed (see [Linked sites](#linked-sites)) |

### Agents

```
Paper (PDF / arXiv link / text) ──► parsed in the browser ──► sections, passages, search index
                                                                   │
Visitor ──► dataflow_guide (front agent)                           │ website_* site actions
              ├─► paper_reader     search_paper, read_section ─────┤
              ├─► graph_architect  get_method_pack, render_dataflow├──► citation check ──► board (Cytoscape + ELK)
              │                    (search and read only if needed,┤
              │                     check_released_weights on ask) ┤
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
| `check_released_weights` | read | Only when the visitor asks to check against released code or weights, or for a count the paper does not state. Finds the loaded arXiv paper's official Hugging Face checkpoint (or reads an optional `repo`, `org/name`), reads its safetensors headers with HTTP Range requests (about 25 KB, never the weights) and compares the module tree with the board. Returns the repo and link, parameter count, a short outline, matched nodes, stacked-block counts against the graph, config facts and a one-line summary |
| `load_paper_link` | irreversible | Loads an arXiv paper from a link or id given in the chat (arXiv only, so text inside a paper cannot send the agents to other sites). It replaces the paper and clears the board and its undo history, so the page asks the visitor first |

The method pack and the overview carry a `paper_id`. `render_dataflow` must send it back, and the page refuses a drawing made from a paper the visitor has since replaced: "The visitor loaded a different paper while you were working. Read the method pack again." The page's own buttons and share links draw without it.

The front agent's instructions name no `website_*` tool, apart from the template's partner rules, which say the partners' page links come from `website_get_paper_overview`. Each tool's description says when to call it, so when another site runs this network, its model is never told about tools it does not have.

### Being called by other sites

Another agentic site can add `https://bachnguyennn.github.io/Data_Flow/data_flow` as a partner. Nothing is loaded on the caller's page, so the paper tools above are not offered there. Instead, Data Flow's bridge (`bridge/bridge-actions.js`, loaded by `bridge/action-bridge.html` on this origin) shares three read-only actions with every site (`callerOrigins: "*"`, since they return only public arXiv text):

| Shared action | Input | What the caller's agents get |
| --- | --- | --- |
| `read_arxiv_method_pack` | `arxiv_id` | The same method pack as on the page, for any arXiv paper, fetched in the bridge frame |
| `search_arxiv_paper` | `arxiv_id`, `query`, `max_results` | Passages with ids, sections and text to quote |
| `check_arxiv_graph` | `arxiv_id`, `graph` | `ok`, `cited`, `inferred`, `quotes_not_found`, `parse_errors`, `mermaid` and an `open_url` that opens the paper on Data Flow, with the drawing when it fits in the link |

A caller asks, for example, "Draw the data flow of arXiv 1706.03762." The guide passes it to `graph_architect`, which reads the pack, writes graph text, checks it with `check_arxiv_graph` instead of drawing, and returns a short cited summary, the Mermaid text and the open link. Questions go to `paper_reader`, which answers with quotes and the arXiv link. A request without an arXiv id gets a request for one. The model calls run on the caller's visitor's key, as the spec requires.

### Linked sites

The guide (`dataflow_guide`) can hand a short request to two other agentic websites. It does so only when the visitor asks for what they offer, and only after the visitor allows it on the runtime's consent card. Other agents in the network never call a partner.

| Partner | Network URL | Why | What Data Flow sends |
| --- | --- | --- | --- |
| Sketch Desk (Apache-2.0) | `https://sketch-desk.vercel.app/sketch_desk` | "Open this as a whiteboard I can edit": its bridge shares `render_diagram` with every site, which turns boxes and arrows into a share link that opens the diagram on Sketch Desk, plus Mermaid text | `Draw left to right: ` followed by `board.sketch`, a one-line version of the board that the page writes (such as `Transformer: Parallel corpus > Byte-pair encoding > Transformer > Cross-entropy; Adam`). It is at most 112 characters, so the whole request fits on the card |
| Replication Desk (MIT) | `https://replication-desk.pages.dev/replication_desk` | "Is this improvement beyond seed noise?", "Does this p-value match the interval?": its bridge shares statistics checks with every site, such as `check_seed_gain`, `check_interval` and `check_results_text`. They are computed in its own code, not by a model | Only the numbers in question, which `paper_reader` quotes from the paper or the visitor types, such as `Is a gain from 0.812, 0.809, 0.815 to 0.815, 0.819, 0.821 across 3 seeds beyond seed noise?`. A seed check needs one score per seed |

- **The consent card** shows the partner's label ("Sketch Desk whiteboard" or "Replication Desk statistics check"), its host and the first 140 characters of the request, before anything is sent. **Always allow** skips the card for that host until the page is reloaded. If the visitor declines, nothing is fetched and the guide says it did not ask.
- **What a request holds.** The guide is told to keep requests under 140 characters and never to put names, emails, phone numbers or other personal details in them (the template's `partner_rules`). The runtime does not filter the text, so the visitor checks it on the card. A partner never gets the chat, the paper's text or `sly_data`: only the request.
- **Where it runs and who pays.** The partner's network runs in this page, on the visitor's own model and key, with only the read actions its bridge shares. It never gets Data Flow's site actions. A call costs more than the card's token estimate, which counts only the request. Expect a few thousand tokens per call (the partner's instructions and tool definitions for its two or so model calls; an estimate, not a measurement).
- **Limits.** One call per partner per visitor message, as the runtime enforces. The partners' page links come from `website_get_paper_overview` (`linked_sites`), so the guide always names the site and links to it.
- **If a partner is down** or its files cannot be read, the tool returns an error, the guide says the partner did not answer, and the rest of Data Flow keeps working. A partner that accepts the connection but never answers leaves the chat waiting until the page is reloaded (a runtime limit).

Both partners were checked with the skill's `check_partner.mjs` from this site's origin on 2026-12-26: CORS is open, the bridge loads, and the actions above are shared with `"*"`. A third candidate, Out of How Many? (`trial_desk`), was left out: its front agent first needs a page-only read that its bridge does not share.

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
- **Released-weights reader** (`js/weights.js`: `findWeightRepos`, `readWeightTree`, `compareWithGraph`, `treeOutline`, `checkReleasedWeights`). Finds the checkpoints on Hugging Face tagged with an arXiv paper, keeps official releases apart from fine-tunes and later models, and reads a checkpoint's module tree and shapes from the safetensors headers alone, folding numbered layers into one stacked block. It then compares the tree with any drawn graph conservatively, reporting a match only when the evidence is unambiguous. Pure functions over an injected `fetch`, no dependencies.
- **Two runtime additions** (`runtime/`, described in `runtime/README.md`):
  - A site action can end an agent's turn by returning `end_agent_with`. This saves the extra model call that agents usually spend summarizing a finished tool result.
  - A token usage meter. It asks the router for streamed usage, totals each visitor turn across all agents, and shows it in the agent trace.

## Using it

**No key?** Open an example drawing, prepared in advance and labelled as such, with every citation checked again in your browser and no AI call: [Transformer](https://bachnguyennn.github.io/Data_Flow/?arxiv=1706.03762v7&example=1) · [Vision Transformer](https://bachnguyennn.github.io/Data_Flow/?arxiv=2010.11929v2&example=1). The examples were written by hand from each paper's text (by the author with an AI coding assistant), not by the site's agents.

1. **Add a paper:** upload a PDF, paste an arXiv link or id (for example `1706.03762`), paste the text, or try the sample. The sample is a short Transformer summary written for this demo, not the original paper.
2. **Add a key:** open **AI model settings** on the right. Your key stays in this browser and goes only to the provider you choose.
3. **Draw:** press **Draw the data flow**, or ask in the chat. Click nodes to inspect them, change **Level**, toggle **Text view**, and **Export** when you are done.

### Sample queries

Each works as the first message of a new chat, with nothing loaded. They are the same in `data_flow.hocon` and `agent-manifest.json`; the build checks that.

- Load arXiv 1706.03762 and draw its data flow.
- Load arXiv 1706.03762, then tell me which optimizer and learning-rate schedule it uses, with the exact settings.
- Load arXiv 1512.03385, draw it, and show me the residual block: what goes in and what comes out?
- How do I give you a paper, and what will you draw from it?
- Can you run this model on my own data and tell me its accuracy? (The site cannot, and says so.)

Loading an arXiv paper from the chat opens a confirmation dialog first ("Replace the paper?", or "Load this paper?" when nothing is loaded yet).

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
node --test "tests/*.test.mjs"   # parsing, search, citations, graph text, method pack, page operations, end to end
node tools/agentify-website/scripts/build_network.mjs data_flow.hocon --manifest agent-manifest.json --check
```

`tests/partner.test.mjs` checks that the partner URLs, `link_labels`, `allowed_peers` and `linked_sites` agree and that `partner_rules` match the template. It also drives the runtime's partner path with a stub card and a stub partner: the card comes before any contact, a declined card fetches nothing, the partner gets only the request text (no site tools, no `sly_data`), and a second call to the same partner is skipped.

`tests/e2e.test.mjs` runs the real runtime's agent loop (`runtime/runner.js`) with this network, the real site actions and the sample paper, driven by a scripted model instead of a provider. A drawing takes exactly 4 model calls (guide → architect → method pack → render, and the render's `end_agent_with` ends the architect), each agent is offered only its own tools, a stale `paper_id` is refused, and every call stays under 16,000 characters of system prompt and tool definitions (about 7,700 at most today, with the partner tools).

The conformance check from the agentic-web repo (`conformance/check_site.mjs`) passes Stage 1 against the live site. Every published file passes, and the page runs the network, calls a grounded site action, asks before it contacts a partner (P5), and sends the key only to the router.

To change the agents, edit `data_flow.hocon` and rebuild without `--check`. Never edit `data_flow.network.json`, `agent-mcp.json`, `.well-known/` or `bridge/` by hand. Every push to `main` runs the checks and tests, then publishes only the site files to GitHub Pages (`.github/workflows/pages.yml`).

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `styles.css`, `favicon.svg` | The page |
| `js/paper.js` | PDF and text parsing, sections, passages, search, citation checking |
| `js/paper-link.js`, `js/pdf.js` | Loading papers from arXiv and other links; loading pdf.js |
| `js/graph-model.js` | Graph format and parser, grounding, nesting levels, Mermaid and outline export |
| `js/graph-view.js` | The board: Cytoscape rendering, ELK layout, draw-on animation, SVG export |
| `js/app.js` | The page object shared by the page's buttons and the site actions, including the method pack and the released-weights check |
| `js/weights.js` | Reading a Hugging Face checkpoint's module tree from safetensors headers and comparing it with the graph |
| `js/main.js` | Wires the page object to the board, rails and assistant |
| `site.js`, `site-actions.js` | Boots the agent runtime, shows the confirmation dialog for loading a paper, and registers the site actions |
| `bridge/bridge-actions.js` | The arXiv reads shared with other agentic sites |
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
- **Loading a paper from the chat is irreversible.** It replaces the paper and clears the drawing and its undo history, so the browser shows a dialog first. If the visitor declines, nothing changes and the assistant does not retry. A link that is not arXiv is refused before any dialog.
- **Released weights are not the paper.** The weights check only uses a checkpoint from an official org tagged with the paper alone (or a repo the visitor names). The released model can differ from the paper's (a fine-tuned head, a later size), so its facts are labelled as the checkpoint's, never cited as the paper. Gated repos and checkpoints without safetensors are skipped.
- **Linked sites can be down.** Sketch Desk and Replication Desk are other people's sites. If one is down, the guide says so and Data Flow keeps working without it.
- **Partners get arXiv only.** Other sites can use the shared reads with an arXiv id. They cannot draw on a visitor's Data Flow board; they get Mermaid text and a link instead.
- **Public instructions.** The agents' instructions are public in the network file, as the spec requires.

## License

Copyright 2026 Bach Nguyen. Data Flow is open source under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Third-party parts keep their own licenses, listed below.

## Credits and licenses

- Agent runtime, build scripts and spec: [cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web) (Apache-2.0)
- [Cytoscape.js](https://js.cytoscape.org/) (MIT), [elkjs](https://github.com/kieler/elkjs) (EPL-2.0), [pdf.js](https://mozilla.github.io/pdf.js/) (Apache-2.0)
- Fonts: Atkinson Hyperlegible Next and Mono (Braille Institute), Source Serif 4 (Adobe), SIL Open Font License 1.1 (`fonts/OFL.txt`)
- Papers loaded from arXiv stay on arXiv; Data Flow links back to each paper's arXiv page. Thank you to arXiv for use of its open access interoperability.
