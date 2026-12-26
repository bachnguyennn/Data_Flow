# Video script (target 1:50, hard limit under 2:00)

Read this in your own voice. Don't use an AI voice: the rules require the entrant explaining the project. About 260 words at a relaxed pace. Rephrase freely, since sounding natural matters more than reading word for word.

## Before recording

- Chrome, a clean profile or guest window, 1920×1080, browser zoom 110–125% so the board text is readable. Bookmarks bar hidden, no extensions visible, no other tabs.
- Key added in **AI model settings** ahead of time. Never show the key field with a key in it.
- Do one warm-up run of the exact paper first, so arXiv and the model are warm.
- Have the fallback tab open: https://bachnguyennn.github.io/Data_Flow/?arxiv=1706.03762v7&example=1

## Shot list

| Time | On screen (what to click) | Say |
| --- | --- | --- |
| 0:00–0:12 | Data Flow home page, empty board. | "When I read a new machine-learning paper, I have to rebuild in my head how data moves through the model. A chatbot can explain it, but I can't check which parts it made up." |
| 0:12–0:25 | Type in chat: `Load arXiv 1706.03762 and draw its data flow.` → the **Load this paper?** dialog → **Load**. | "Data Flow is an open agentic website. I give it a paper, here an arXiv id, and agents running in my browser, on my own key, read it. Loading a paper replaces what's on the board, so it asks me first." |
| 0:25–0:50 | Agent chips turn yellow then green, the agent trace fills, the edges draw on. | "The guide hands the drawing to a graph architect. The site picks the method sections in plain code, and the model writes the graph as a few lines of text, not a picture. The page parses it and lays it out." |
| 0:50–1:12 | Click a cited node, e.g. *Multi-head self-attention*: the inspector shows the source sentence. Then click a hatched node with the **inferred** badge. | "Every node cites the paper. The site, not the model, finds that sentence, so I can check it. If the quote isn't found, the node is hatched and marked inferred." |
| 1:12–1:22 | Switch **Level**: Pipeline → Model → Blocks. Toggle **Text view** for a second. | "It nests from pipeline to blocks to layers, and there's a text view for screen readers." |
| 1:22–1:32 | Point the cursor at the usage line in the agent trace. | "Because visitors pay for their own calls, a drawing takes four model calls. This line shows the real token count for this turn." |
| 1:32–1:44 | Type `Open this as a whiteboard I can edit.` → the Sketch Desk **consent card** → **Allow** → the reply with its link. | "It works with other agentic sites. It asks before sending anything, and the partner gets only this one line. Other sites can call Data Flow too, for any arXiv paper." |
| 1:44–1:50 | Back to the full board, with the URL bar visible. | "It's open source under Apache 2.0. Try it at bachnguyennn.github.io/Data_Flow." |

## Fallback if arXiv or the model is slow

- **Slow load or a slow drawing (over ~10 s):** cut the wait in editing. Keep the moment the first edges appear, and say "sped up" on screen if you trim.
- **arXiv down or the model fails:** switch to the fallback tab (the example link) and say aloud: *"This drawing was prepared in advance as an example. The site still checks every citation in my browser."* Never present the example as agent output. Then skip the 1:22 usage line, or show the usage line from a recorded real run instead.
- **Partner down:** skip the 1:32 shot and say "it can also hand the drawing to a whiteboard site, after asking me." Don't fake a reply.
- Better still, record two complete takes on different runs and use the cleanest.

## Checklist

- [ ] Under 2:00 total. Judges don't have to watch past 2:00.
- [ ] My own voice, not AI-generated.
- [ ] No music, or only royalty-free music I'm permitted to use. Simplest: none.
- [ ] No third-party logos or trademarks in frame: no OS taskbar, no browser extension icons, no provider dashboards. Keep the arXiv site itself off screen and show only the paper title inside Data Flow.
- [ ] Browser zoom set, bookmarks bar hidden, no personal info (email, other tabs, notifications off, key never visible).
- [ ] The agent trace with agent chips and the **usage line** shown at least once.
- [ ] The consent card shown if I demonstrate a partner (Sketch Desk or Replication Desk).
- [ ] If any example drawing appears, I say it was prepared in advance.
- [ ] Uploaded to YouTube as **Public** (not Unlisted or Private), with the link pasted into Devpost.
