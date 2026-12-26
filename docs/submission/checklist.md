# Final submission checklist

Deadline: **2027-01-11 16:00 UTC** on Devpost. Aim to submit by 2027-01-10.

## Devpost requirements → evidence

| Requirement | Evidence | Status |
| --- | --- | --- |
| Public URL of the open agentic website | https://bachnguyennn.github.io/Data_Flow/ | Live |
| Public conforming `.json` describing the agent network | `data_flow.network.json` (from `data_flow.hocon`), `agent-manifest.json`, `links.json`, `.well-known/nsdeploy*.json` | Built and checked by `build_network.mjs --check` in CI |
| `runtime` that runs the network in the browser | `runtime/` (agentic-web reference runtime plus 2 documented additions, `runtime/README.md`) | Done |
| Interface for users or agents | Board and chat on the page; 7 `website_*` site actions | Done |
| Optional LLM and key settings | **AI model settings** (BYOK, stored in the browser; Otari default; OpenAI, OpenRouter, Anthropic and compatible routers) | Done |
| Interacts with the website | `render_dataflow`, `focus_node`, `load_paper_link` change the page | Done |
| Interacts with other agentic sites | Calls Sketch Desk and Replication Desk behind a consent card; called via `/data_flow` with 3 bridge actions shared with `"*"` | Done. Recheck that the partners are up before recording |
| Text description | `docs/submission/devpost-description.md` | Resolve the `[CONFIRM]` items |
| Video under 2 min, own voice, in a browser, public on YouTube | `docs/submission/video-script.md` | **TODO** |
| Screenshots | `docs/submission/screenshots.md` | **TODO** |
| Otari email and feedback | `docs/submission/otari-feedback.md` | **TODO** (fill from real experience) |
| Optional community tools | Graph text format and parser (`js/graph-model.js`), citation checker (`js/paper.js` `verifyQuote`), arXiv-in-browser loader (`js/paper-link.js`), runtime `end_agent_with` and usage meter | Describe in the Devpost "Built with" and description |

## Judging criteria → evidence

| Criterion | What to point judges at |
| --- | --- |
| Technological implementation | Stage 1 conformance pass; 3-agent network in HOCON; 7 site actions; bridge actions for callers; peers with `peer_policy` closed and consent cards; `paper_id` stale-drawing guard; `end_agent_with` runtime addition; end-to-end test that enforces 4 model calls per drawing; CI on every push |
| Design | Chalkboard board with a legend, Pipeline/Model/Blocks levels, inspector with the source sentence, hatched inferred nodes, Text view, export, reduced motion, WCAG 2.2 AA target (`DESIGN.md`); no-key example links so judges can see it without a key |
| Potential impact | A real audience (students and researchers reading ML papers); checkable grounding instead of an unverifiable explanation; low cost per drawing (simulated ~7,750 input tokens, real count shown live); reusable community parts (graph text format, citation checker, arXiv loader, runtime additions); Apache-2.0 |
| Quality of the idea | Citations verified by the site rather than the model; the graph as compact text instead of pictures or JSON; composes both ways (calls whiteboard and statistics partners, and other sites can call it for any arXiv paper) |

## Remaining TODOs for the entrant

- [ ] **Otari voucher or credits:** redeem it, and check that the default model `alibaba/qwen3.8-flash` answers on the live site.
- [ ] **Real run:** on the live site, run "Load arXiv 1706.03762 and draw its data flow." Note the model, the node count, how many nodes are inferred, and the usage line (calls, input and output tokens). Put the real numbers in the description, labelled. Repeat for 2010.11929 and 1512.03385 if time allows.
- [ ] Rerun the conformance check (`conformance/check_site.mjs`) against the final deploy.
- [ ] Recheck both partners (`check_partner.mjs`) on the recording day.
- [ ] Record the video (`video-script.md`), upload it to YouTube as **Public**, and paste the link.
- [ ] Capture the screenshots (`screenshots.md`) and upload them to Devpost; optionally add shot 1 to the README.
- [ ] Fill in `otari-feedback.md` (account email and one real problem).
- [ ] Resolve every `[CONFIRM: …]` in `devpost-description.md`.
- [ ] **Listing PR** to `cognizant-ai-labs/agentic-web`: add a row to `docs/agentic_websites.md` (check the table's current columns first):

```
| https://bachnguyennn.github.io/Data_Flow/ | Data Flow | Turns an ML paper (PDF, arXiv link or text) into an interactive data-flow graph in the browser; every node cites a sentence the site found in the paper or is marked inferred. Other sites can call it for cited answers and checked graphs of any arXiv paper. | [CONFIRM: Devpost team name, e.g. Bach Nguyen] | https://bachnguyennn.github.io/Data_Flow/data_flow |
```

- [ ] Submit on Devpost before 2027-01-11 16:00 UTC, then open the public project page once to check the links and video.
