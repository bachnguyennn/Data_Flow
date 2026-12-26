# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Static HTML/CSS/vanilla JS ES modules, no build step. Hosted on GitHub Pages. Embeds the agentic-web reference browser runtime (patched nsdeploy) from the `agentify-website` skill. Graph rendering with Cytoscape.js + ELK layout and PDF text extraction with pdf.js, all vendored locally (no CDN). Agent network written in Neuro SAN HOCON and built to `<network>.network.json`.

## Users

Students and researchers reading an unfamiliar machine-learning paper who want to understand its model or technique quickly: before a reading group, while studying, or when deciding whether a paper is worth a deep read.

## Product Purpose

Data Flow turns an ML paper into an interactive data-flow graph. The visitor uploads a PDF or pastes the text, and an agent network running in their browser reads the paper and draws how data moves through the method. The top level is the pipeline (data → preprocessing → model → training/inference → evaluation). The model node expands into its architecture, with tensor shapes on the edges where the paper states them.

Success: the visitor grasps the model's flow in under a minute and trusts it, because clicking any node shows the exact paper passage it came from.

## Positioning

Every node and edge is grounded in a cited passage of the paper the visitor supplied, and the graph is built by an open, inspectable agent network that runs in the visitor's own browser on their own model key. It conforms to the Worldwide Agentic Web MVP spec, so other agent sites can call the network.

## Operating Context

The visitor has the paper open (PDF) in another tab or on paper, and uses Data Flow alongside it. Sessions are short and focused. Follow-up questions ("expand the encoder", "why the skip connection?") happen in the same chat. Built for the Cognizant Agentic Web hackathon (Devpost, deadline 2027-01-11). Stage 1 judging is an automated conformance check against the public HTTPS URL.

## Capabilities and Constraints

- Input: PDF upload (parsed in the browser), arXiv links or ids (arxiv.org sends CORS headers on /html and /pdf, so the browser fetches them directly), PDF links from hosts that allow it, or pasted text.
- Inference: bring-your-own-key, with hosted Otari as the default router. No publisher-funded proxy yet.
- Agents: front agent `dataflow_guide`, plus `paper_reader` (grounded paper search) and `graph_architect` (reads a method pack and writes the graph as compact line text, rendered through a site action). Other sites can call the network and use arXiv-based bridge actions; the guide can call partner sites after a consent card.
- Output: interactive graph (pan, zoom, expand/collapse, click to inspect with source quote), export to PNG / SVG / Mermaid / JSON, and share links that reopen a drawing with no model call.
- No server, no accounts, no storage of papers beyond the browser tab.
- Peer composition: publish the network to other agent sites first; calling a peer network is a later milestone.

## Brand Commitments

Name: Data Flow.

## Evidence on Hand

No user testimonials, benchmarks or usage numbers exist. Do not invent any. A sample paper excerpt may be shown only if labelled as a sample.

## Product Principles

1. Grounded or absent: a component without a supporting passage is not drawn, or is marked as inferred.
2. The graph leads; the chat serves it.
3. Main path first: show the primary data path clearly and keep detail one click away, never as a hairball.
4. Show the work: the visitor can see which agent is doing what while the graph is built.

## Accessibility & Inclusion

WCAG 2.2 AA. The graph has a text equivalent (an ordered node and edge list) for screen readers and keyboard users.
