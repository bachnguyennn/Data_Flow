# Data Flow: Devpost description

Paste each section into the matching Devpost field. Resolve every `[CONFIRM: …]` before submitting, then delete the brackets.

**Tagline:** Turn a machine-learning paper into an interactive data-flow graph, with every node cited.

## Inspiration

To learn a new ML method, I rebuild its data flow in my head: what goes in, which blocks it passes through, what shape comes out, what the loss is computed on. Papers spread that across prose, equations, a hyperparameter table and a figure that is often missing or simplified. When I ask a chatbot to "explain the architecture", I get a fluent answer I can't check, and a component it made up looks exactly like one the paper describes. I wanted a diagram where every box can show me the sentence it came from.

## What it does

Data Flow is an open agentic website. You load a paper (upload a PDF, paste an arXiv link or id, or paste text). Agents running in your browser read it and draw how data moves through the method on a chalkboard-style board.

- **Nested graph.** Pipeline (data → preprocessing → model → objective → inference) → model blocks → individual layers. Switch with **Pipeline / Model / Blocks**, or double-click a block.
- **Tensor shapes on edges** where the paper states them. Residual, gradient and conditioning paths are drawn differently from the main data path.
- **Grounded nodes.** For each node the agent cites a passage and the first words of a sentence. The site, not the model, looks those words up in the paper. A node whose quote is found shows the full sentence in the inspector. A node whose quote isn't found is drawn hatched, labelled "inferred", and reported back to the agent.
- **Check against the released weights.** For arXiv papers with an official Hugging Face checkpoint, one button (or a request to the assistant) reads only the checkpoint's file headers and config, about 25 KB instead of hundreds of MB, and shows its parameter count, config values and stacked-layer counts next to the drawing, marking where they agree. For the Vision Transformer it matches 10 drawn nodes and finds the 12 stacked encoder layers the paper's text doesn't count. These facts are labelled as the checkpoint's, never cited as the paper's. Papers with no official release say so instead of matching a later model.
- **Ask about the paper.** A chat assistant answers questions about losses, datasets and settings with quotes and section numbers, and can select a node on the board to explain it.
- **Accessible and exportable.** A Text view lists the whole graph in data-flow order for keyboard and screen-reader users. Export as PNG, SVG, Mermaid or JSON. Motion turns off under reduced-motion settings.
- **Works with partners.** On request, and only after you allow it on a consent card, the assistant can send the drawing to Sketch Desk (an editable whiteboard) or send reported numbers to Replication Desk (a statistics check).
- **Callable by other sites.** Another agentic website can add Data Flow's network as a partner and get a cited answer about any arXiv paper, or a checked graph as Mermaid with a link that opens it on Data Flow.
- **No key?** Two example drawings (Transformer, Vision Transformer) open with no AI call. I prepared them in advance by hand from each paper's text, with an AI coding assistant. They're labelled as examples, and your browser checks every citation again when they load.

## How I built it

- **Static site, no server.** HTML, CSS and vanilla JavaScript ES modules on GitHub Pages, with no build step for the page. Libraries are vendored, not loaded from a CDN: Cytoscape.js and elkjs for the board and layout, pdf.js for PDF text.
- **Agent network** written in Neuro SAN HOCON (`data_flow.hocon`) and built to `data_flow.network.json` with the agentic-web build scripts. It has three agents: `dataflow_guide` (front agent), `paper_reader` (answers from the text with quotes) and `graph_architect` (draws the graph).
- **Runtime:** the agentic-web reference browser runtime, with two additions of mine:
  - A site action can end an agent's turn by returning `end_agent_with`, which saves the summary call an agent usually makes after a finished tool call.
  - A token usage meter: it asks the router for streamed usage, totals each visitor turn across all agents, and shows the total in the agent trace.
- **Seven site actions** exposed as `website_*` tools: `get_paper_overview`, `get_method_pack`, `search_paper`, `read_section`, `render_dataflow`, `focus_node`, `load_paper_link`. `load_paper_link` replaces the paper, so the page asks the visitor first.
- **Keeping it cheap.** Visitors pay for their own calls, so:
  1. Plain JavaScript picks the model, method, data and training sections and hands them over in one capped read (`get_method_pack`, with a BM25 fallback).
  2. The model writes the graph as a few lines of indented text, not JSON (`id: Label [kind] xN {params} @p7 anchor words`, with `->`, `~>`, `=>` and `?>` edges). The site parses it, checks every citation and lays it out. The model never produces a picture or coordinates.

  In simulated runs counted with the o200k tokenizer (not live measurements), a "Draw the data flow" request on a 10-page paper went from 12 model calls and about 54,000 input tokens in my first version to 4 calls and about 7,750 input tokens. For the same 15-node graph, the text format is 408 tokens against 788 for compact JSON. [CONFIRM: add the real per-turn usage from the agent trace after a live run, labelled with the model and paper, or leave the simulated figures labelled as such.]
- **arXiv in the browser.** arxiv.org sends CORS headers on `/html/` and `/pdf/`, so the site loads the HTML version first (clean sections and LaTeX), then falls back to the PDF, with no proxy.
- **Tests.** Node tests cover parsing, search, citations, the graph format, the method pack, page operations and partners, plus an end-to-end test of the real runtime loop with a scripted model. That test asserts a drawing takes exactly 4 model calls and that a stale `paper_id` is refused. GitHub Actions runs the checks and tests on every push before publishing to Pages.

## How it uses the open agentic web spec

| Spec piece | In Data Flow |
| --- | --- |
| Agent network `.json` | `data_flow.network.json`, built from `data_flow.hocon`, public with CORS |
| Discovery | `agent-manifest.json`, `links.json`, `agent-mcp.json`, `.well-known/nsdeploy*.json` |
| Runtime in the browser | `runtime/` (the agentic-web reference runtime, plus the two additions above) |
| Interface for people and agents | The board and chat, and seven `website_*` site actions |
| LLM and key settings | Bring your own key, stored only in the visitor's browser. Hosted Otari with `alibaba/qwen3.8-flash` is the default. OpenAI, OpenRouter, Anthropic and other OpenAI-compatible routers also work |
| Interacts with the website | Agents read the paper and draw on the board through site actions |
| Called by other sites | `https://bachnguyennn.github.io/Data_Flow/data_flow`. The bridge shares three read-only arXiv actions with every origin: `read_arxiv_method_pack`, `search_arxiv_paper`, `check_arxiv_graph` |
| Calls other sites | Sketch Desk and Replication Desk, listed in `allowed_peers` with `peer_policy` closed. Each call waits for the visitor on a consent card |

The site passes Stage 1 of the challenge's conformance check (`conformance/check_site.mjs`) against the live URL: the published files are valid, the page runs the network, calls a grounded site action, asks before it contacts a partner, and sends the key only to the router. [CONFIRM: rerun the conformance check on the final deploy right before submitting.]

## Challenges I ran into

- **Grounding without trusting the model.** Letting the model mark its own nodes as "cited" proved nothing. I moved the check into the page: the model only gives a passage id and a few anchor words, and the site finds the sentence, catches anchors found in a different passage than the one cited, and draws anything unfound as inferred.
- **Token cost.** My first version spent 12 model calls on searching, reading sections, writing JSON and then summarizing. Getting to 4 calls took the method pack, the text format and the `end_agent_with` addition to the runtime.
- **arXiv from a static site.** arxiv.org's redirect from `….pdf` URLs has no CORS headers, so the loader rebuilds the canonical `/pdf/` or `/html/` URL before fetching.
- **Stale drawings.** A visitor can load a new paper while an agent is still working. Every method pack carries a `paper_id`, and the page refuses a drawing made from a paper that has been replaced.
- **Being called from elsewhere.** When another site runs this network, none of the page tools exist there. The instructions never name a `website_*` tool (each tool's own description says when to use it), and the bridge supplies arXiv-only reads instead.

## Accomplishments I'm proud of

- Every node on the board either shows a sentence the site itself found in the paper, or is visibly marked as inferred.
- A full drawing takes 4 model calls, and the end-to-end test enforces that.
- It runs fully in the browser on the visitor's own key, with no server, and passes the Stage 1 conformance check.
- It composes in both directions: it calls two partner sites behind a consent card, and other sites can call it.
- It's accessible: a Text view, a WCAG 2.2 AA target, reduced motion, and a typeface chosen for legibility.

## What I learned

- Asking a model for less (anchor words instead of whole quotes, compact text instead of JSON, one read instead of a search loop) made it cheaper and more reliable at the same time.
- Checks belong in deterministic code, with the model's output treated as a claim to verify.
- Composing sites works best with small, precise requests that the visitor can read on a consent card before anything is sent.

## What's next

- Read figures and tables, not just text. Table 1 of the Vision Transformer paper, for example, isn't in the text the site reads.
- Load PDFs from more venues, which needs either their CORS support or a small optional proxy.
- Compare two papers' graphs side by side.

## Built with

JavaScript (ES modules) · HTML · CSS · Neuro SAN HOCON · agentic-web reference runtime (Cognizant AI Lab) · Cytoscape.js · elkjs · pdf.js · arXiv · Otari · GitHub Pages · GitHub Actions · Node.js (test runner)

## Try it

- Live site: https://bachnguyennn.github.io/Data_Flow/
- Agent network (for other agentic sites): https://bachnguyennn.github.io/Data_Flow/data_flow
- Source (Apache-2.0): https://github.com/bachnguyennn/Data_Flow
- No key needed (example drawings prepared in advance by hand, not agent output; citations rechecked in your browser):
  - Transformer: https://bachnguyennn.github.io/Data_Flow/?arxiv=1706.03762v7&example=1
  - Vision Transformer: https://bachnguyennn.github.io/Data_Flow/?arxiv=2010.11929v2&example=1
- With a key: open **AI model settings**, add an Otari (or other) key, then type "Load arXiv 1706.03762 and draw its data flow."
