// share.js — share links for a drawn arXiv paper, so a drawing opens again with no model call.
//
// Format: <site root>?arxiv=<id with optional version>#g=<base64url of the UTF-8 graph text>
// The paper is fetched from arXiv again and the graph text is drawn by the page, which
// checks every citation against the paper in the visitor's browser. Only arXiv papers can
// be shared: an uploaded or pasted paper cannot be loaded again from a URL.

import { parseArxiv } from "./paper-link.js";

/** Longest graph fragment (base64url characters) a share link carries. */
export const SHARE_GRAPH_LIMIT = 12000;

function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  let b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** "1706.03762v7" from a bare id, an "arXiv:" id or an arXiv link; null when it is none. */
function arxivId(value) {
  const found = parseArxiv(value);
  return found ? `${found.id}${found.version}` : null;
}

/**
 * Build a share link.
 *
 * :param base: The site root URL, such as "https://bachnguyennn.github.io/Data_Flow/".
 *   Any query or hash on it is dropped.
 * :param arxiv: The arXiv id, with an optional version, such as "1706.03762v7".
 * :param graphText: The graph text (DSL). Left out of the link when empty, or when its
 *   encoded form is longer than SHARE_GRAPH_LIMIT; the link then opens the paper only.
 * :return: The link, or null when the arXiv id or the base URL is missing or not valid.
 */
export function shareUrl({ base, arxiv, graphText } = {}) {
  const id = arxivId(arxiv);
  if (!id || !base) return null;
  let root;
  try {
    root = new URL(String(base));
  } catch {
    return null;
  }
  if (root.protocol !== "https:" && root.protocol !== "http:") return null;
  root.search = "";
  root.hash = "";
  const link = `${root.href}?arxiv=${encodeURIComponent(id)}`;
  const text = typeof graphText === "string" ? graphText : "";
  if (!text.trim()) return link;
  const encoded = toBase64Url(text);
  return encoded.length > SHARE_GRAPH_LIMIT ? link : `${link}#g=${encoded}`;
}

/**
 * Read a share link's parameters. Never throws.
 *
 * :param loc: A Location, URL or URL string. Defaults to the page's location.
 * :return: {arxiv, graphText}: the checked arXiv id with its version, or null, and the
 *   decoded graph text, or null when it is missing, too long or not valid.
 */
export function readShareParams(loc = globalThis.location) {
  const none = { arxiv: null, graphText: null };
  try {
    if (!loc) return none;
    const url = new URL(typeof loc === "string" ? loc : loc.href);
    const raw = url.searchParams.get("arxiv");
    const arxiv = raw && raw.length <= 64 ? arxivId(raw) : null;
    let graphText = null;
    const hash = url.hash.replace(/^#/, "");
    if (hash && hash.length <= SHARE_GRAPH_LIMIT + 64) {
      const g = new URLSearchParams(hash).get("g");
      if (g && g.length <= SHARE_GRAPH_LIMIT) {
        try {
          const text = fromBase64Url(g);
          graphText = text && text.trim() ? text : null;
        } catch {
          graphText = null;
        }
      }
    }
    return { arxiv, graphText };
  } catch {
    return none;
  }
}
