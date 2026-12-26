// examples.js — example drawings of real arXiv papers, for visitors with no AI key.
//
// Each example is graph text (see graph-model.js parseDsl) written by hand in advance from
// the paper's text, not drawn by the agents. It opens through the share-link path: the
// page fetches the paper from arXiv and checks every citation again in the visitor's
// browser. The repo keeps only the graph text and short anchors, never the paper's text.

import { shareUrl } from "./share.js";
import { parseArxiv } from "./paper-link.js";

/** Query parameter that marks a share link as one of the shipped examples. */
export const EXAMPLE_PARAM = "example";

const INDEX_URL = new URL("../samples/examples/index.json", import.meta.url);

/** Same text, ignoring line-ending style and outer blank space. */
export function sameGraphText(a, b) {
  const norm = (s) => String(s || "").replace(/\r\n?/g, "\n").trim();
  return norm(a) !== "" && norm(a) === norm(b);
}

/**
 * The link that opens an example: a share link plus the example marker.
 *
 * :param base: The site root URL.
 * :param entry: An index.json entry ({arxiv}).
 * :param graphText: The example's graph text.
 * :return: The link, or null when shareUrl cannot make one.
 */
export function exampleUrl(base, entry, graphText) {
  const link = shareUrl({ base, arxiv: entry.arxiv, graphText });
  if (!link) return null;
  const at = link.indexOf("#");
  const head = at < 0 ? link : link.slice(0, at);
  const hash = at < 0 ? "" : link.slice(at);
  return `${head}&${EXAMPLE_PARAM}=1${hash}`;
}

/** True when the address carries the example marker. */
export function hasExampleMarker(loc = globalThis.location) {
  try {
    return new URL(typeof loc === "string" ? loc : loc.href).searchParams.get(EXAMPLE_PARAM) === "1";
  } catch {
    return false;
  }
}

let loaded = null;

/**
 * Load index.json and every example's graph text. Never throws; an example whose file
 * does not load is left out.
 *
 * :return: [{arxiv, title, file, note, graphText}]
 */
export function loadExamples() {
  loaded ||= (async () => {
    try {
      const res = await fetch(INDEX_URL);
      if (!res.ok) return [];
      const index = await res.json();
      if (!Array.isArray(index)) return [];
      const out = await Promise.all(index.map(async (entry) => {
        try {
          const r = await fetch(new URL(entry.file, INDEX_URL));
          if (!r.ok) return null;
          return { ...entry, graphText: await r.text() };
        } catch {
          return null;
        }
      }));
      return out.filter((e) => e && parseArxiv(e.arxiv) && e.graphText.trim());
    } catch {
      return [];
    }
  })();
  return loaded;
}

/** The shipped example for an arXiv id (version ignored), or null. */
export async function exampleFor(arxiv) {
  const want = parseArxiv(arxiv);
  if (!want) return null;
  const list = await loadExamples();
  return list.find((e) => parseArxiv(e.arxiv)?.id === want.id) || null;
}
