// paper-link.js — load a paper from a pasted link: arXiv (HTML first, then PDF) or any
// PDF URL whose host allows browser access (CORS). Runs in the visitor's browser only.

import { Paper } from "./paper.js";

const NEW_ID = /(?:^|[\/:\s])(\d{4}\.\d{4,5})(v\d+)?(?=$|[\/?#\s]|\.pdf)/i;
const OLD_ID = /(?:^|[\/:\s])([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?(?=$|[\/?#\s]|\.pdf)/i;
const ARXIV_HOST = /^(?:www\.|export\.)?(?:arxiv\.org|ar5iv\.labs\.arxiv\.org|ar5iv\.org|alphaxiv\.org)$|^huggingface\.co$/i;
const MAX_BYTES = 40 * 1024 * 1024;

/**
 * Find an arXiv id in a bare id, an "arXiv:" id or an arXiv-family link.
 *
 * :return: {id, version} or null.
 */
export function parseArxiv(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  let text = raw.replace(/^arxiv:\s*/i, "");
  if (/^https?:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (!ARXIV_HOST.test(url.hostname)) return null;
    if (/^huggingface\.co$/i.test(url.hostname) && !url.pathname.startsWith("/papers/")) return null;
    text = url.pathname;
  } else if (/\s/.test(text) || text.length > 40) {
    return null;
  }
  const s = ` ${text}`;
  const m = s.match(NEW_ID) || s.match(OLD_ID);
  return m ? { id: m[1], version: (m[2] || "").toLowerCase() } : null;
}

/** Describe what a pasted string is: an arXiv paper, another URL, or nothing usable. */
export function classifyLink(input) {
  const arxiv = parseArxiv(input);
  if (arxiv) return { kind: "arxiv", ...arxiv, label: `arXiv:${arxiv.id}${arxiv.version}`, abs: `https://arxiv.org/abs/${arxiv.id}${arxiv.version}` };
  const raw = String(input || "").trim();
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" || url.protocol === "http:") return { kind: "url", url: url.href, label: url.hostname };
  } catch {
    // not a URL
  }
  return { kind: "none" };
}

/**
 * Turn arXiv's LaTeXML HTML into plain text with one heading line per section, which
 * Paper splits into sections and passages. Equations keep their LaTeX source.
 */
export function arxivHtmlToText(doc) {
  for (const el of doc.querySelectorAll(".ltx_bibliography, .ltx_note, .ltx_authors, .ltx_dates, nav, header, footer, script, style, .ltx_page_footer, .ltx_role_footnote")) el.remove();
  for (const math of doc.querySelectorAll("math")) {
    const tex = math.getAttribute("alttext");
    math.replaceWith(doc.createTextNode(tex ? ` $${tex}$ ` : math.textContent));
  }
  const title = (doc.querySelector("h1.ltx_title_document")?.textContent || doc.title || "").replace(/\s+/g, " ").trim();
  const out = [];
  if (title) out.push(title, "");
  const abstract = doc.querySelector(".ltx_abstract");
  if (abstract) {
    out.push("Abstract", "");
    for (const p of abstract.querySelectorAll("p")) out.push(clean(p.textContent), "");
    abstract.remove();
  }
  const blocks = doc.querySelectorAll("h2.ltx_title, h3.ltx_title, h4.ltx_title, h5.ltx_title, .ltx_para > p.ltx_p, figcaption, table.ltx_equation");
  for (const el of blocks) {
    if (el.matches(".ltx_title")) {
      const heading = clean(el.textContent).replace(/[.:]$/, "");
      if (heading) out.push("", heading.slice(0, 88), "");
    } else if (el.matches("figcaption")) {
      out.push(clean(el.textContent), "");
    } else {
      const text = clean(el.textContent);
      if (text) out.push(text, "");
    }
  }
  return { title, text: out.join("\n") };
}

function clean(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

async function fetchChecked(url, accept) {
  let res;
  try {
    res = await fetch(url, { headers: accept ? { Accept: accept } : undefined, credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    return { ok: false, blocked: true };
  }
  if (!res.ok) return { ok: false, status: res.status };
  const size = Number(res.headers.get("content-length") || 0);
  if (size > MAX_BYTES) return { ok: false, tooBig: true };
  return { ok: true, res };
}

/**
 * Load a paper from a pasted link.
 *
 * :param input: An arXiv id or link, or a PDF URL.
 * :param loadPdfjs: Returns the pdf.js module when called.
 * :param onStep: Called with a short progress message.
 * :return: {ok: true, paper, link} or {ok: false, reason}
 */
export async function loadPaperFromLink(input, loadPdfjs, onStep = () => {}) {
  const link = classifyLink(input);
  if (link.kind === "none") {
    return { ok: false, reason: "That is not a link or an arXiv id. Paste an arXiv link such as https://arxiv.org/abs/1706.03762, an id such as 1706.03762, or a PDF link." };
  }
  if (link.kind === "arxiv") {
    const ref = `${link.id}${link.version}`;
    onStep(`Fetching ${link.label} from arXiv…`);
    let htmlStatus = 0;
    if (typeof DOMParser === "function") {
      const html = await fetchChecked(`https://arxiv.org/html/${ref}`, "text/html");
      htmlStatus = html.status || 0;
      if (html.ok) {
        const doc = new DOMParser().parseFromString(await html.res.text(), "text/html");
        const { title, text } = arxivHtmlToText(doc);
        if (text.length > 1500) {
          const paper = new Paper(text, { title: title || undefined, source: `${link.label} (HTML)` });
          return { ok: true, paper, link };
        }
      }
    }
    onStep(`Fetching the PDF of ${link.label}…`);
    const pdf = await fetchChecked(`https://arxiv.org/pdf/${ref}`, "application/pdf");
    if (!pdf.ok) {
      // A missing id: the PDF answers 404, or arXiv answered 404 for the HTML and the
      // PDF's 404 came without CORS headers, so the browser reports a blocked fetch.
      if (pdf.status === 404 || (htmlStatus === 404 && pdf.blocked)) return { ok: false, reason: `arXiv has no paper with id ${ref}. Check the id.` };
      if (pdf.tooBig) return { ok: false, reason: "That PDF is over 40 MB. Download it and drop it in instead." };
      return { ok: false, reason: `arXiv did not answer for ${link.label}. Try again, or download the PDF and drop it in.` };
    }
    const pdfjs = await loadPdfjs();
    onStep(`Reading ${link.label}…`);
    const paper = await Paper.fromPdf(new Uint8Array(await pdf.res.arrayBuffer()), pdfjs, `${link.label} (PDF)`);
    return { ok: true, paper, link };
  }
  onStep(`Fetching ${link.label}…`);
  const got = await fetchChecked(link.url, "application/pdf,text/plain;q=0.8");
  if (!got.ok) {
    if (got.tooBig) return { ok: false, reason: "That file is over 40 MB. Download it and drop it in instead." };
    return { ok: false, reason: `${link.label} does not let other sites read its files, so the browser cannot fetch it. Download the PDF and drop it in.` };
  }
  const type = (got.res.headers.get("content-type") || "").toLowerCase();
  const bytes = new Uint8Array(await got.res.arrayBuffer());
  const isPdf = type.includes("pdf") || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
  if (isPdf) {
    const pdfjs = await loadPdfjs();
    onStep(`Reading ${link.label}…`);
    const name = decodeURIComponent(new URL(link.url).pathname.split("/").pop() || link.label);
    return { ok: true, paper: await Paper.fromPdf(bytes, pdfjs, name), link };
  }
  if (type.startsWith("text/plain")) {
    return { ok: true, paper: new Paper(new TextDecoder().decode(bytes), { source: link.label }), link };
  }
  return { ok: false, reason: "That link is a web page, not a PDF. Use the paper's PDF link, or an arXiv link." };
}
