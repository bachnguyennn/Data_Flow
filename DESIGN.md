---
name: Data Flow
description: An ML paper drawn as a data-flow graph on a seminar chalkboard, every mark cited.
colors:
  board: "#26352F"
  rail: "#1F2D27"
  deep-slate: "#1B2722"
  raised-slate: "#2C3D35"
  line: "#34463E"
  line-strong: "#42564C"
  line-field: "#6B7F75"
  chalk: "#ECEEE6"
  chalk-soft: "#C9D1CB"
  muted: "#9EAAA3"
  chalk-yellow: "#F2D46B"
  chalk-pink: "#F49AB0"
  chalk-green: "#A9DA8E"
  chalk-blue: "#8CC6EA"
  chalk-lilac: "#C7B4F0"
  chalk-orange: "#F5A36C"
  brick: "#F0866A"
  ink: "#17221D"
  chat-primary: "#3B5A4C"
typography:
  display:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 750
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 700
    letterSpacing: "0.08em"
  data:
    fontFamily: "Atkinson Hyperlegible Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
  quote:
    fontFamily: "Source Serif 4, Georgia, serif"
    fontSize: "14.5px"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  sm: "6px"
  md: "8px"
  field: "14px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "28px"
components:
  button-chalk:
    backgroundColor: "{colors.chalk-yellow}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "12px 20px"
  button-light:
    backgroundColor: "{colors.chalk}"
    textColor: "{colors.deep-slate}"
    rounded: "{rounded.sm}"
    padding: "8px 14px"
  tool:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.chalk-soft}"
    rounded: "{rounded.sm}"
    height: "32px"
  inspector-tab:
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "3px"
    padding: "2px 7px"
---

## Overview

The seminar chalkboard after a good lecture: a flat slate-green board with the model drawn on it in coloured chalk. The graph is the board and owns the screen; the rails and chat serve it. The world lends only type, palette, density and one signature move. Layout, navigation and controls stay standard web controls. No chalk texture, no handwriting, no skeuomorphic frames.

## Colors

Slate neutrals carry the shell: `board` under the graph, `rail` for side panels, `deep-slate` for the header and inputs, `raised-slate` for hover and cards. Hairlines between regions use `line`/`line-strong`; borders that mark a control (inputs, the drop zone, the level radios) use `line-field`, which holds 3:1 on the rail. Coloured chalk does real jobs and nothing else. Each operation category gets one colour: lilac for data and input, yellow for embedding, pink for attention, green for layers, blue for normalisation and residual paths, orange for outputs and objectives. Yellow also marks focus and live agent state, green marks cited facts and finished agents, brick marks errors. Pipeline stages own flat chalk-dust fields tinted from the same hues (`#2F4A3A`, `#3D3F2F`, `#423641`, `#2D4150`, `#393850`, `#463A2F`), with a lighter tint for nested blocks.

## Typography

Atkinson Hyperlegible Next for all UI, chosen for legibility. Atkinson Hyperlegible Mono only for tensor shapes, parameters and counts (tabular numerals). Source Serif 4 only for passages quoted from the paper, so the paper's own voice reads differently from the app's. Labels are small uppercase, tracked 0.08em.

## Layout

Desktop: a 56px header, then three columns: 264px paper rail, the board, and a 388px right rail (inspector modules above the chat). While a node is selected the inspector takes up to 62% of the right rail so its passage shows without scrolling; AI model settings stay closed until the visitor presses Draw or Send without a key. Under 900px the page stacks: board (72vh), paper rail, then inspector and chat, and a selected node opens the inspector as a bottom sheet over the board. One 4/8/16/28 spacing rhythm.

## Elevation & Depth

Flat, with tonal layering of slate. Only floating menus and the busy pill cast a soft offset shadow.

## Shapes

Node shape encodes operation kind: barrel for data, rounded rectangle for embedding, hexagon for attention, rectangle for layers, ellipse for normalisation and residual, tag for outputs. A closed block has a double border; an open block is a rounded field. An inferred node is slate with category-coloured hatching and a dashed outline.

## Components

- **Board toolbar:** standard buttons (Undo drawing, Text view toggle, Fit, Zoom), translucent rail fill. Under 900px the labelled buttons go icon-only and keep their names for screen readers.
- **Board note:** a full-width strip under the toolbar (example drawing, shared link), never floating over the graph. The toolbar strip and the legend are passed to the graph view as insets, so fitting keeps the graph clear of both. The note hides itself after the first pan, zoom or selection.
- **Legend:** on the board while a graph shows, with the encoding spelled out ("double-click to open" with a mouse, "select it, then Open" on touch). Hidden in Text view.
- **Text view:** the hierarchy depth-first as nested numbered lists, each level in data-flow order; blocks are rows too, so a keyboard user can select a block and open it from the inspector. A node matched by a released-weights check carries a small green-outlined "weights" tag.
- **Inspector modules:** hairline-ruled stack: coloured category tab (chalk for blocks), title, cited or inferred badge, then the source passage in serif with the quote marked in pink, what it does, and the shapes table in mono. When the paper states no shape, the table folds shut. A node a released-weights check matched gets a "Released weights" module after what it does: the checkpoint module in mono, the repo, and whether the checkpoint's stacked copies agree with the graph's count.
- **Released weights (paper rail, last):** a ghost button "Check against released weights" with a muted subline saying what is read, shown only for an arXiv paper with a graph drawn. While it runs the icon becomes the yellow pulse; failures sit inline under it, the failure itself in brick. The result is plain chalk because it is a source outside the paper: the repo as a yellow mono link (new tab), a note that these are the checkpoint's facts, a facts table (green check where the graph agrees), stacked-count notes, matched nodes (hover or focus lights the node on the board, select to open it) and the folded module tree in 12px mono, 12 lines then "Show all". It sits after Level so agent-started checks never push the board controls down.
- **Bottom sheet (under 900px):** the inspector rises over the board when a node is selected, with a Close button; Escape closes it and returns focus; the board pans the node above it. The slide is off under reduced motion.
- **Level radios:** one segmented row of up to four.
- **Board start steps:** the first step not done is marked current in yellow; with a paper but no key the main button reads "Add your AI key to draw" as a yellow outline, and turns solid yellow "Draw the data flow" once a key is saved.
- **Agent chips:** header pills, one per agent; yellow while working, green when done.
- **Signature move:** edges draw on like chalk strokes in data-flow order as the graph lands; opening a block wipes the board and redraws the nested level. Both turn off under reduced motion.

## Do's and Don'ts

- Do keep every colour tied to a category, a state or selection.
- Do show the text view as an equal way to read the graph.
- Don't add chalk textures, handwriting fonts or board frames.
- Don't draw a node as cited unless its quote was found in the paper.
- Don't let the chat outgrow the board.
