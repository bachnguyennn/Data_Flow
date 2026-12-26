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

Slate neutrals carry the shell: `board` under the graph, `rail` for side panels, `deep-slate` for the header and inputs, `raised-slate` for hover and cards. Coloured chalk does real jobs and nothing else. Each operation category gets one colour: lilac for data and input, yellow for embedding, pink for attention, green for layers, blue for normalisation and residual paths, orange for outputs and objectives. Yellow also marks focus and live agent state, green marks cited facts and finished agents, brick marks errors. Pipeline stages own flat chalk-dust fields tinted from the same hues (`#2F4A3A`, `#3D3F2F`, `#423641`, `#2D4150`, `#393850`, `#463A2F`), with a lighter tint for nested blocks.

## Typography

Atkinson Hyperlegible Next for all UI, chosen for legibility. Atkinson Hyperlegible Mono only for tensor shapes, parameters and counts (tabular numerals). Source Serif 4 only for passages quoted from the paper, so the paper's own voice reads differently from the app's. Labels are small uppercase, tracked 0.08em.

## Layout

Desktop: a 56px header, then three columns: 264px paper rail, the board, and a 388px right rail (inspector modules above the chat). Under 900px the page stacks: board (72vh), paper rail, then inspector and chat. One 4/8/16/28 spacing rhythm.

## Elevation & Depth

Flat, with tonal layering of slate. Only floating menus and the busy pill cast a soft offset shadow.

## Shapes

Node shape encodes operation kind: barrel for data, rounded rectangle for embedding, hexagon for attention, rectangle for layers, ellipse for normalisation and residual, tag for outputs. A closed block has a double border; an open block is a rounded field. An inferred node is slate with category-coloured hatching and a dashed outline.

## Components

- **Board toolbar:** standard buttons (Undo drawing, Text view toggle, Fit, Zoom), translucent rail fill.
- **Legend:** always on the board while a graph shows, with the encoding spelled out.
- **Inspector modules:** hairline-ruled stack: coloured category tab, title, cited or inferred badge, shapes table in mono, the source passage in serif with the quote marked in pink.
- **Agent chips:** header pills, one per agent; yellow while working, green when done.
- **Signature move:** edges draw on like chalk strokes in data-flow order as the graph lands; opening a block wipes the board and redraws the nested level. Both turn off under reduced motion.

## Do's and Don'ts

- Do keep every colour tied to a category, a state or selection.
- Do show the text view as an equal way to read the graph.
- Don't add chalk textures, handwriting fonts or board frames.
- Don't draw a node as cited unless its quote was found in the paper.
- Don't let the chat outgrow the board.
