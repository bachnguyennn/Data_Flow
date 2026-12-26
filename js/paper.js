// paper.js — turns a paper (PDF or text) into searchable, citable passages.
//
// Everything runs in the visitor's browser. The agents never see the whole paper at
// once: they search it and read sections through site actions, and every quote they
// cite is checked against this text before a node counts as grounded.

const PASSAGE_TARGET = 700;
const PASSAGE_MAX = 1100;
const SECTION_WORDS = /^(abstract|introduction|related work|background|preliminaries|method|methods|methodology|approach|model|model architecture|architecture|experiments?|experimental setup|evaluation|results|analysis|discussion|limitations|conclusions?|references|bibliography|acknowledg(e)?ments?|appendix.*)$/i;
const NUMBERED = /^((?:\d{1,2}|[A-H])(?:\.\d{1,2}){0,3})\.?\s+([A-Z][^\n]{1,90})$/;
const STOP = new Set("a an and are as at be by for from has have in is it its of on or that the their this to was were which with we our these those using use used into than then also can may such each per".split(" "));

/** Normalise text for quote matching: case, ligatures, quotes, dashes, hyphenation, spaces. */
export function normalizeForMatch(text) {
  return String(text || "")
    .replace(/\uFB00/g, "ff").replace(/\uFB01/g, "fi").replace(/\uFB02/g, "fl").replace(/\uFB03/g, "ffi").replace(/\uFB04/g, "ffl")
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'").replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/(\w)-\s*\n\s*(\w)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Split text into lowercase search tokens without stop words. */
export function tokenize(text) {
  return normalizeForMatch(text).split(/[^a-z0-9_]+/).filter((t) => t.length > 1 && !STOP.has(t));
}

/** Clean raw extracted text: join hyphenated line breaks and drop repeated blank lines. */
export function cleanText(raw) {
  return String(raw || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\uFB01/g, "fi").replace(/\uFB02/g, "fl").replace(/\uFB00/g, "ff")
    .replace(/([a-z])-\n([a-z])/g, "$1$2")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isHeading(line) {
  const t = line.trim();
  if (t.length < 3 || t.length > 90 || /[.,;:]$/.test(t)) return null;
  if (SECTION_WORDS.test(t)) return { number: "", title: t };
  const m = NUMBERED.exec(t);
  if (m && !/\d{3,}/.test(m[2]) && m[2].split(/\s+/).length <= 10) return { number: m[1], title: m[2].trim() };
  return null;
}

/**
 * A parsed paper: title, sections and passages, with search and quote checks.
 */
export class Paper {
  /**
   * :param text: The paper's full text. Page breaks may be marked with "\f".
   * :param meta: {title, source, pages}
   */
  constructor(text, meta = {}) {
    this.text = cleanText(text);
    this.source = meta.source || "pasted text";
    this.pages = meta.pages || Math.max(1, this.text.split("\f").length);
    this.title = (meta.title || Paper.guessTitle(this.text)).slice(0, 200);
    this.sections = [];
    this.passages = [];
    this._build();
    this._normFull = normalizeForMatch(this.text.replace(/\f/g, " "));
    this._index();
  }

  static guessTitle(text) {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    for (const line of lines.slice(0, 8)) {
      if (line.length >= 8 && line.length <= 160 && !/^(arxiv|preprint|published|proceedings|\d)/i.test(line)) return line;
    }
    return "Untitled paper";
  }

  _build() {
    const pages = this.text.split("\f");
    let section = { id: "s0", number: "", title: "Front matter", page: 1, passageIds: [] };
    this.sections.push(section);
    let buffer = "";
    let bufferPage = 1;
    const flush = () => {
      const body = buffer.replace(/\s+/g, " ").trim();
      buffer = "";
      if (body.length < 40) return;
      const id = `p${this.passages.length + 1}`;
      this.passages.push({ id, sectionId: section.id, page: bufferPage, text: body });
      section.passageIds.push(id);
    };
    pages.forEach((pageText, pageIndex) => {
      const page = pageIndex + 1;
      for (const para of pageText.split(/\n\s*\n/)) {
        const lines = para.split("\n");
        for (const line of lines) {
          const heading = isHeading(line);
          if (heading && (lines.length <= 2 || line === lines[0])) {
            flush();
            section = { id: `s${this.sections.length}`, number: heading.number, title: heading.title, page, passageIds: [] };
            this.sections.push(section);
            continue;
          }
          if (!buffer) bufferPage = page;
          buffer += (buffer ? " " : "") + line.trim();
          if (buffer.length >= PASSAGE_MAX) {
            // Split at the last sentence end before the cap.
            const cut = buffer.slice(0, PASSAGE_MAX).search(/[.!?]\s[^.!?]*$/);
            const at = cut > PASSAGE_TARGET / 2 ? cut + 1 : PASSAGE_MAX;
            const rest = buffer.slice(at);
            buffer = buffer.slice(0, at);
            flush();
            buffer = rest.trim();
            bufferPage = page;
          }
        }
        if (buffer.length >= PASSAGE_TARGET) flush();
        else if (buffer) buffer += " ";
      }
    });
    flush();
    this.sections = this.sections.filter((s) => s.passageIds.length > 0);
  }

  _index() {
    this._tf = [];
    this._df = new Map();
    let total = 0;
    for (const p of this.passages) {
      const sec = this.section(p.sectionId);
      const tokens = tokenize(`${sec ? sec.title : ""} ${p.text}`);
      const tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
      this._tf.push({ tf, len: tokens.length });
      total += tokens.length;
      for (const t of tf.keys()) this._df.set(t, (this._df.get(t) || 0) + 1);
    }
    this._avgLen = this.passages.length ? total / this.passages.length : 1;
  }

  get words() {
    return this.text.split(/\s+/).filter(Boolean).length;
  }

  section(id) {
    return this.sections.find((s) => s.id === id) || null;
  }

  passage(id) {
    return this.passages.find((p) => p.id === id) || null;
  }

  sectionLabel(id) {
    const s = this.section(id);
    if (!s) return "";
    return s.number ? `§${s.number} ${s.title}` : s.title;
  }

  isReferences(sectionId) {
    const s = this.section(sectionId);
    return !!s && /^(references|bibliography)$/i.test(s.title);
  }

  /** The abstract, or the first passages when the paper has none marked. */
  abstract(limit = 1200) {
    const abs = this.sections.find((s) => /^abstract$/i.test(s.title));
    const ids = abs ? abs.passageIds : this.passages.slice(0, 2).map((p) => p.id);
    return ids.map((id) => this.passage(id).text).join(" ").slice(0, limit);
  }

  /**
   * BM25 search over passages, with a bonus for an exact phrase match.
   *
   * :return: Passages, best first, as {passage, score}.
   */
  search(query, max = 5) {
    const q = tokenize(query);
    if (!q.length) return [];
    const N = this.passages.length;
    const phrase = normalizeForMatch(query);
    const k1 = 1.4;
    const b = 0.75;
    const scored = this.passages.map((p, i) => {
      const { tf, len } = this._tf[i];
      let score = 0;
      for (const term of q) {
        const f = tf.get(term) || 0;
        if (!f) continue;
        const df = this._df.get(term) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * len) / this._avgLen)));
      }
      if (phrase.length > 4 && normalizeForMatch(p.text).includes(phrase)) score *= 1.6;
      if (this.isReferences(p.sectionId)) score *= 0.25;
      return { passage: p, score };
    });
    return scored.filter((s) => s.score > 0).sort((a, b2) => b2.score - a.score).slice(0, max);
  }

  /**
   * Check that a quote really occurs in the paper. Exact match after normalisation, or,
   * for longer quotes, at least 85% of their word 4-grams found in one passage.
   *
   * :return: {found, passageId, page, sectionId}
   */
  verifyQuote(quote) {
    const q = normalizeForMatch(quote).replace(/^["'\s.…]+|["'\s.…]+$/g, "");
    if (q.length < 12) return { found: false };
    // Quotes may use an ellipsis between two exact parts.
    const parts = q.split(/\s*(?:\.\.\.|…)\s*/).filter((s) => s.length >= 8);
    const exact = parts.length > 0 && parts.every((part) => this._normFull.includes(part));
    if (exact) return { found: true, ...this._locate(parts[0]) };
    const words = q.split(" ");
    if (words.length < 8) return { found: false };
    const grams = [];
    for (let i = 0; i + 4 <= words.length; i += 1) grams.push(words.slice(i, i + 4).join(" "));
    for (const p of this.passages) {
      const norm = normalizeForMatch(p.text);
      const hits = grams.filter((g) => norm.includes(g)).length;
      if (hits / grams.length >= 0.85) return { found: true, passageId: p.id, page: p.page, sectionId: p.sectionId };
    }
    return { found: false };
  }

  _locate(part) {
    const probe = part.slice(0, 60);
    for (const p of this.passages) {
      if (normalizeForMatch(p.text).includes(probe)) return { passageId: p.id, page: p.page, sectionId: p.sectionId };
    }
    // The quote spans two passages: find the one holding its start.
    const head = part.slice(0, 24);
    const hit = this.passages.find((p) => normalizeForMatch(p.text).includes(head));
    return hit ? { passageId: hit.id, page: hit.page, sectionId: hit.sectionId } : {};
  }

  /** Read a pdf.js document into a Paper, keeping page breaks. */
  static async fromPdf(data, pdfjs, name = "paper.pdf") {
    const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let out = "";
      let lastY = null;
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const y = item.transform ? item.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 14) out += "\n";
        out += item.str;
        if (item.hasEOL) out += "\n";
        else if (item.str && !item.str.endsWith(" ")) out += " ";
        lastY = y;
      }
      pages.push(out.replace(/ +\n/g, "\n"));
    }
    let title = "";
    try {
      const meta = await doc.getMetadata();
      title = meta && meta.info && typeof meta.info.Title === "string" ? meta.info.Title.trim() : "";
    } catch {
      title = "";
    }
    if (title.length < 6 || /^(untitled|microsoft word|paper|main)/i.test(title)) title = "";
    return new Paper(pages.join("\f"), { title: title || undefined, source: name, pages: doc.numPages });
  }
}
