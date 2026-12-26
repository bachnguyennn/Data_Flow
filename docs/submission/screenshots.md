# Screenshots

Capture at 1920×1080 in a clean browser window (bookmarks bar hidden, no extensions, no personal info, key never visible). Save as PNG. Shots 1–5 should come from a **real agent run** on arXiv 1706.03762. If one comes from the example link instead, its caption must say "example prepared in advance".

| # | State to capture | Why it matters to judges | Caption |
| --- | --- | --- | --- |
| 1 | Full page after a drawing: Transformer graph at **Model** level, legend visible, agent chips green. | Design: a complete product, not a proof of concept. This is the hero image. | Data Flow draws how data moves through a paper's model, with tensor shapes on the edges. |
| 2 | A cited node selected (e.g. *Multi-head self-attention*): the inspector shows the cited badge, the parameters in mono, and the source sentence in serif with the quote marked. | Quality of the idea: grounding you can check. | Click any node to see the sentence in the paper it came from. The site, not the model, finds it. |
| 3 | An **inferred** node selected: hatched, dashed outline, "inferred" badge. | Honesty about uncertainty is the core differentiator. | No supporting sentence found? The node is drawn hatched and labelled inferred, never passed off as cited. |
| 4 | Chat after "Draw the data flow" with the **agent trace** open: the guide → graph_architect steps and the **token usage line**. | Technological implementation: agents running in the browser, with a visible cost. | Three agents run in your browser on your own key. The trace shows each step and the turn's token usage. |
| 5 | The Sketch Desk **consent card** showing the partner label, host and request text, before Allow. | Spec use: peer composition with visitor consent (P5). | Before Data Flow asks another agentic site anything, you see exactly what will be sent. |
| 6 | **Text view** on, with the **Export** menu open (PNG, SVG, Mermaid, JSON). | Design and accessibility. | A full text equivalent for screen readers, and export to PNG, SVG, Mermaid or JSON. |

Optional 7th: a terminal showing `conformance/check_site.mjs` passing Stage 1 against the live URL. Caption: "Passes the challenge's Stage 1 conformance check against the live site."

When finished, consider adding shot 1 to the README, where `<!-- Screenshots go here after the first live run with a real model. -->` marks the spot.
