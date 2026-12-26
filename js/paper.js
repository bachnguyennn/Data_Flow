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

const CHAR_MAP = {
  "\uFB00": "ff", "\uFB01": "fi", "\uFB02": "fl", "\uFB03": "ffi", "\uFB04": "ffl",
  "\u2018": "'", "\u2019": "'", "\u201B": "'", "\u2032": "'", "\u201C": '"', "\u201D": '"', "\u2033": '"',
};

/**
 * normalizeForMatch for one-line text (such as a passage), keeping for each character
 * of the result the index of the character it came from, so a match maps back to raw text.
 *
 * :return: {norm, map}
 */
export function normalizeWithMap(text) {
  const raw = String(text || "");
  let norm = "";
  const map = [];
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (/\s/.test(c)) {
      if (norm && !norm.endsWith(" ")) {
        norm += " ";
        map.push(i);
      }
      continue;
    }
    const out = (CHAR_MAP[c] ?? (/[\u2010-\u2015\u2212]/.test(c) ? "-" : c)).toLowerCase();
    norm += out;
    for (let k = 0; k < out.length; k += 1) map.push(i);
  }
  if (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    map.pop();
  }
  return { norm, map };
}

// ---------------------------------------------------------------------------------------
// Forgiving, still exact, quote matching. Text is "squeezed" to its letters and digits
// (plus the few marks that change meaning: = + < > / % and a decimal point or minus sign
// on a number), so case, punctuation, quote marks, spacing, hyphenation ("trans- former")
// and LaTeX markup ($d_{model}$) do not matter, but every letter and digit of the anchor
// must be in the passage, in order, starting and ending on word boundaries.
// ---------------------------------------------------------------------------------------

const GREEK = {
  α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "epsilon", ϵ: "epsilon", ζ: "zeta", η: "eta", θ: "theta", ϑ: "theta",
  ι: "iota", κ: "kappa", λ: "lambda", μ: "mu", ν: "nu", ξ: "xi", π: "pi", ρ: "rho", σ: "sigma", ς: "sigma", τ: "tau",
  υ: "upsilon", φ: "phi", ϕ: "phi", χ: "chi", ψ: "psi", ω: "omega",
};
const ALNUM = /[\p{L}\p{N}]/u;
const DIGIT = /[0-9]/;
const KEEP_MARK = /[=+<>≤≥≠%/]/;
const LATEX_SYMBOL = { times: "x", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠" };

/**
 * Squeeze text to its letters, digits and meaningful marks, lowercased, keeping for each
 * character of the result the index of the raw character it came from.
 *
 * :return: {s, map}
 */
export function squeezeWithMap(text) {
  const raw = String(text || "");
  let s = "";
  const map = [];
  let prev = "";
  let prev2 = "";
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (/\s/.test(c)) continue;
    let out = "";
    // LaTeX: \alpha -> alpha, \times -> x, \leq -> ≤; other commands (\mathrm, \text) vanish.
    const cmd = c === "\\" ? /^[a-zA-Z]+/.exec(raw.slice(i + 1)) : null;
    if (cmd) {
      const name = cmd[0];
      const lname = name.toLowerCase();
      out = Object.values(GREEK).includes(lname) ? lname : LATEX_SYMBOL[name] || "";
      for (const ch of out) {
        s += ch;
        map.push(i);
      }
      i += name.length;
      continue;
    }
    for (const d of c.normalize("NFKD")) {
      const lc = d.toLowerCase();
      if (GREEK[lc]) out += GREEK[lc];
      else if (d === "×") out += "x";
      else if (ALNUM.test(d)) out += lc;
      else if (d === "." && DIGIT.test(raw[i - 1] || "") && DIGIT.test(raw[i + 1] || "")) out += ".";
      else if (KEEP_MARK.test(d)) out += d;
      else if (/[-\u2010-\u2015\u2212]/.test(d) && DIGIT.test(raw[i + 1] || "") && (!ALNUM.test(prev) || (/[eE]/.test(prev) && DIGIT.test(prev2)))) out += "-";
    }
    for (const ch of out) {
      s += ch;
      map.push(i);
    }
    prev2 = prev;
    prev = c;
  }
  return { s, map };
}

/** Split an anchor at ellipses ("a … b", "a ... b", "a [...] b") into parts, squeezed. */
function anchorParts(quote) {
  const text = normalizeForMatch(quote).replace(/\[\s*(?:\.{2,}|…)\s*\]/g, " … ").replace(/\.\s\.\s\./g, " … ");
  return text.split(/\s*(?:\.{3,}|…)\s*/).map((t) => ({ text: t, sq: squeezeWithMap(t).s })).filter((p) => p.sq.length > 0);
}

/** Find parts in order in a squeezed text, each on word boundaries; [start, end) in squeezed text, or null. */
function findParts(sq, raw, parts, from = 0, maxSpan = Infinity) {
  const { s, map } = sq;
  const bounded = (start, end) => {
    if (start > 0 && map[start - 1] === map[start]) return false;
    if (end < s.length && map[end] === map[end - 1]) return false;
    const before = raw[map[start] - 1] || "";
    const after = raw[map[end - 1] + 1] || "";
    const first = s[start];
    const last = s[end - 1];
    if ((ALNUM.test(first) && ALNUM.test(before)) || (ALNUM.test(last) && ALNUM.test(after))) return false;
    // The second half of a word broken at a line end: "trans- former" does not hold "former ...".
    const head = raw.slice(Math.max(0, map[start] - 4), map[start]);
    if (/[a-z]$/.test(first) && /\p{L}[-\u2010\u2011]\s+$/u.test(head)) return false;
    const tail = raw.slice(map[end - 1] + 1, map[end - 1] + 4);
    return !(/[a-z]$/.test(last) && /^[-\u2010\u2011]\s+\p{Ll}/u.test(tail));
  };
  for (let begin = s.indexOf(parts[0], from); begin >= 0; begin = s.indexOf(parts[0], begin + 1)) {
    if (!bounded(begin, begin + parts[0].length)) continue;
    let end = begin + parts[0].length;
    let ok = true;
    for (const part of parts.slice(1)) {
      let at = s.indexOf(part, end);
      while (at >= 0 && !bounded(at, at + part.length)) at = s.indexOf(part, at + 1);
      if (at < 0) {
        ok = false;
        break;
      }
      end = at + part.length;
    }
    if (!ok) return null;
    if (end - begin <= maxSpan) return { start: begin, end };
  }
  return null;
}

/** "P9", "9", "@p9", " p9 " -> "p9". */
function passageKey(id) {
  const m = /^\s*@?\s*p?\s*(\d{1,5})\s*$/i.exec(String(id ?? ""));
  return m ? `p${Number(m[1])}` : String(id ?? "").trim();
}

const ABBREV = /(?:^|[\s(])(?:e\.g|i\.e|al|fig|figs|eq|eqs|sec|no|vs|cf|approx|resp|ref|refs)$/i;

/** If a sentence ends at text[k] (. ! ?), the index just past it and any closing marks; else -1. */
function sentenceEnd(text, k) {
  if (!/[.!?]/.test(text[k])) return -1;
  let j = k + 1;
  while (j < text.length && /["'”’)\]]/.test(text[j])) j += 1;
  if (j < text.length && !/\s/.test(text[j])) return -1;
  let next = j;
  while (next < text.length && /\s/.test(text[next])) next += 1;
  if (next < text.length && /[a-z]/.test(text[next])) return -1;
  if (text[k] === "." && ABBREV.test(text.slice(Math.max(0, k - 8), k))) return -1;
  return j;
}

/**
 * The whole sentence (or sentences) around text[start, end), as an exact substring of text,
 * trimmed to a window around the match when longer than max characters.
 */
export function sentenceAround(text, start, end, max = 400) {
  let s = 0;
  for (let k = start - 1; k >= 0; k -= 1) {
    const j = sentenceEnd(text, k);
    if (j >= 0 && j <= start) {
      s = j;
      break;
    }
  }
  while (s < start && /\s/.test(text[s])) s += 1;
  let e = text.length;
  for (let k = Math.max(start, end - 1); k < text.length; k += 1) {
    const j = sentenceEnd(text, k);
    if (j >= 0) {
      e = j;
      break;
    }
  }
  if (e - s > max) {
    const room = max - (end - start);
    if (room <= 0) return text.slice(start, end);
    s = Math.max(s, start - Math.floor(room / 2));
    e = Math.min(e, s + max);
    while (s < start && s > 0 && !/\s/.test(text[s - 1])) s += 1;
    while (e > end && e < text.length && !/\s/.test(text[e])) e -= 1;
  }
  return text.slice(s, e).trim();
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
   * Check that a quote really occurs in the paper. Every letter and digit of the anchor
   * must be in one passage, in order, starting and ending on word boundaries; case,
   * punctuation, quote marks, spacing, hyphenation ("trans- former") and LaTeX markup
   * ($d_{model}$, \beta_1) are ignored, numbers and = + < > / % are not. "a … b" needs both
   * parts, in that order, in one passage. An anchor counts when it has at least 5 words or
   * 20 letters and digits. A long quote (8+ words) may instead match 85% of its word
   * 4-grams in order in one passage, with every number in it present.
   *
   * :param quote: The quote or anchor words the agent cited.
   * :param passageId: Optional passage the agent cited ("p9"; "P9", "9" and "@p9" also
   *   read). When it holds the quote, that passage is returned; when the quote is found
   *   elsewhere, mismatch is true.
   * :return: {found, passageId, page, sectionId, sentence, mismatch}. sentence is the
   *   whole sentence holding the quote, an exact substring of the passage's text.
   */
  verifyQuote(quote, passageId) {
    const parts = anchorParts(quote).map((p) => p.sq);
    const words = normalizeForMatch(quote).split(/\s+/).filter((w) => ALNUM.test(w));
    const letters = parts.reduce((n, p) => n + p.length, 0);
    if (letters < 10 || (words.length < 5 && letters < 20)) return { found: false };
    const citedKey = passageId ? passageKey(passageId) : "";
    const cited = citedKey ? this.passage(citedKey) : null;
    if (cited) {
      const at = this._findIn(cited, parts);
      if (at) return this._hit(cited, at, citedKey);
    }
    if (parts.length > 1) {
      for (const p of this.passages) {
        const at = p !== cited && this._findIn(p, parts);
        if (at) return this._hit(p, at, citedKey);
      }
    } else {
      // All passages in order, joined, so an anchor may run on into the next passage.
      const J = this._joined();
      const at = findParts(J.sq, J.raw, parts);
      if (at) {
        const rawStart = J.sq.map[at.start];
        const k = J.starts.findLastIndex((s) => s <= rawStart);
        const p = this.passages[k];
        const rawEnd = Math.min(J.sq.map[at.end - 1] + 1, J.starts[k] + p.text.length);
        return this._hit(p, { start: rawStart - J.starts[k], end: rawEnd - J.starts[k] }, citedKey);
      }
    }
    // Elsewhere in the text: a heading or a line too short to be a passage.
    if (!this._sqText) this._sqText = squeezeWithMap(this.text);
    if (parts.length === 1 && findParts(this._sqText, this.text, parts)) {
      const J = this._joined();
      const longest = [...parts].sort((a, b) => b.length - a.length)[0];
      const probe = J.sq.s.indexOf(longest.slice(0, 24));
      const k = probe >= 0 ? J.starts.findLastIndex((s) => s <= J.sq.map[probe]) : -1;
      const p = k >= 0 ? this.passages[k] : null;
      const loc = p ? { passageId: p.id, page: p.page, sectionId: p.sectionId } : {};
      return { found: true, ...loc, sentence: "", mismatch: !!citedKey && loc.passageId !== citedKey };
    }
    if (words.length < 8) return { found: false };
    return this._fuzzy(quote, cited, citedKey);
  }

  /** Word 4-gram match for long, lightly wrong quotes: in order, compact, numbers intact. */
  _fuzzy(quote, cited, citedKey) {
    const qt = normalizeForMatch(quote).replace(/…|\.{3,}/g, " ").split(/\s+/).map((w) => squeezeWithMap(w).s).filter(Boolean);
    if (qt.length < 8) return { found: false };
    const grams = [];
    for (let i = 0; i + 4 <= qt.length; i += 1) grams.push(qt.slice(i, i + 4).join(" "));
    const numbers = qt.filter((t) => /\d/.test(t));
    const order = cited ? [cited, ...this.passages.filter((p) => p !== cited)] : this.passages;
    for (const p of order) {
      const T = this._tokensOf(p);
      // Try aligning from each place one of the first grams occurs.
      const starts = [];
      for (let k = 0; k < grams.length && starts.length < 8; k += 1) for (const j of T.index.get(grams[k]) || []) starts.push(Math.max(0, j - k));
      for (const s0 of [...new Set(starts)]) {
        let last = s0;
        let found = 0;
        let first = -1;
        let end = -1;
        for (const g of grams) {
          const j = (T.index.get(g) || []).find((x) => x >= last && x <= last + 6);
          if (j === undefined) continue;
          found += 1;
          if (first < 0) first = j;
          end = j + 4;
          last = j + 1;
        }
        if (found / grams.length < 0.85 || end - first > qt.length * 1.5 + 4) continue;
        const span = new Set(T.keys.slice(first, end));
        if (!numbers.every((n) => span.has(n))) continue;
        return this._hit(p, { start: T.starts[first], end: T.ends[end - 1] }, citedKey);
      }
    }
    return { found: false };
  }

  /** The passage squeezed (see squeezeWithMap), cached. */
  _sqOf(p) {
    if (!this._sqCache) this._sqCache = new Map();
    let sq = this._sqCache.get(p.id);
    if (!sq) {
      sq = squeezeWithMap(p.text);
      this._sqCache.set(p.id, sq);
    }
    return sq;
  }

  /** All passages joined by newlines and squeezed, with each passage's raw offset. */
  _joined() {
    if (!this._joinedCache) {
      const starts = [];
      let raw = "";
      for (const p of this.passages) {
        if (raw) raw += "\n";
        starts.push(raw.length);
        raw += p.text;
      }
      this._joinedCache = { raw, starts, sq: squeezeWithMap(raw) };
    }
    return this._joinedCache;
  }

  /** The passage's words, squeezed, with raw offsets and a 4-gram index. */
  _tokensOf(p) {
    if (!this._tokCache) this._tokCache = new Map();
    let T = this._tokCache.get(p.id);
    if (!T) {
      T = { keys: [], starts: [], ends: [], index: new Map() };
      for (const m of p.text.matchAll(/\S+/g)) {
        const key = squeezeWithMap(m[0]).s;
        if (!key) continue;
        T.keys.push(key);
        T.starts.push(m.index);
        T.ends.push(m.index + m[0].length);
      }
      for (let i = 0; i + 4 <= T.keys.length; i += 1) {
        const g = T.keys.slice(i, i + 4).join(" ");
        if (!T.index.has(g)) T.index.set(g, []);
        T.index.get(g).push(i);
      }
      this._tokCache.set(p.id, T);
    }
    return T;
  }

  /** Where the squeezed parts occur in order in p, as raw [start, end) offsets, or null. */
  _findIn(p, parts) {
    const sq = this._sqOf(p);
    const at = findParts(sq, p.text, parts);
    return at ? { start: sq.map[at.start], end: sq.map[at.end - 1] + 1 } : null;
  }

  _hit(p, span, citedKey) {
    return {
      found: true,
      passageId: p.id,
      page: p.page,
      sectionId: p.sectionId,
      sentence: sentenceAround(p.text, span.start, span.end),
      mismatch: !!citedKey && citedKey !== p.id,
    };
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
