import { test } from "node:test";
import assert from "node:assert/strict";
import { shareUrl, readShareParams, SHARE_GRAPH_LIMIT } from "../js/share.js";

const BASE = "https://bachnguyennn.github.io/Data_Flow/";
const GRAPH = `title Attention Is All You Need
data: Token ids [data] @p3 "we use byte-pair encoding"
 emb: Embedding [embedding] {d_model=512}
data -> emb : (n, 512)
`;

test("shareUrl builds the documented format", () => {
  const url = shareUrl({ base: BASE, arxiv: "1706.03762v7", graphText: GRAPH });
  assert.match(url, /^https:\/\/bachnguyennn\.github\.io\/Data_Flow\/\?arxiv=1706\.03762v7#g=[A-Za-z0-9_-]+$/);
});

test("round trip keeps the graph text exactly, unicode included", () => {
  const text = `${GRAPH}attn: Self‑attention “softmax(QKᵀ/√d)” → 注意力 😀 [attention]\n`;
  const url = shareUrl({ base: BASE, arxiv: "arXiv:1706.03762", graphText: text });
  const back = readShareParams(url);
  assert.equal(back.arxiv, "1706.03762");
  assert.equal(back.graphText, text);
  assert.deepEqual(readShareParams(new URL(url)), back);
  assert.deepEqual(readShareParams({ href: url }), back);
});

test("arXiv links and old-style ids are accepted and normalized", () => {
  const url = shareUrl({ base: BASE, arxiv: "https://arxiv.org/abs/1706.03762v5", graphText: "" });
  assert.equal(url, `${BASE}?arxiv=1706.03762v5`);
  const old = shareUrl({ base: BASE, arxiv: "cs.LG/0601001", graphText: GRAPH });
  assert.equal(readShareParams(old).arxiv, "cs.LG/0601001");
  assert.equal(readShareParams(old).graphText, GRAPH);
});

test("the base URL loses its own query and hash", () => {
  const url = shareUrl({ base: `${BASE}?arxiv=1111.11111#g=abc`, arxiv: "1706.03762", graphText: "" });
  assert.equal(url, `${BASE}?arxiv=1706.03762`);
});

test("empty or oversized graph text is left out of the link", () => {
  assert.equal(shareUrl({ base: BASE, arxiv: "1706.03762", graphText: "   \n" }), `${BASE}?arxiv=1706.03762`);
  assert.equal(shareUrl({ base: BASE, arxiv: "1706.03762" }), `${BASE}?arxiv=1706.03762`);
  // Random-ish text so the encoded form is long: about 4/3 of the byte length.
  const big = Array.from({ length: 1200 }, (_, i) => `n${i}: Node ${i} [layer]`).join("\n");
  assert.equal(shareUrl({ base: BASE, arxiv: "1706.03762", graphText: big }), `${BASE}?arxiv=1706.03762`);
  // Just under the limit still fits.
  const fits = "a".repeat(Math.floor((SHARE_GRAPH_LIMIT * 3) / 4) - 3);
  const url = shareUrl({ base: BASE, arxiv: "1706.03762", graphText: fits });
  assert.ok(url.includes("#g="));
  assert.ok(url.split("#g=")[1].length <= SHARE_GRAPH_LIMIT);
  assert.equal(readShareParams(url).graphText, fits);
});

test("shareUrl returns null without a valid arXiv id or base", () => {
  assert.equal(shareUrl({ base: BASE, graphText: GRAPH }), null);
  assert.equal(shareUrl({ base: BASE, arxiv: "not an id", graphText: GRAPH }), null);
  assert.equal(shareUrl({ base: BASE, arxiv: "https://example.com/1706.03762", graphText: GRAPH }), null);
  assert.equal(shareUrl({ arxiv: "1706.03762" }), null);
  assert.equal(shareUrl({ base: "not a url", arxiv: "1706.03762" }), null);
  assert.equal(shareUrl({ base: "javascript:alert(1)", arxiv: "1706.03762" }), null);
  assert.equal(shareUrl(), null);
});

test("readShareParams never throws on bad input", () => {
  const none = { arxiv: null, graphText: null };
  assert.deepEqual(readShareParams(undefined), none);
  assert.deepEqual(readShareParams(null), none);
  assert.deepEqual(readShareParams("::::"), none);
  assert.deepEqual(readShareParams({}), none);
  assert.deepEqual(readShareParams(BASE), none);
  assert.deepEqual(readShareParams(`${BASE}?arxiv=<script>`), none);
  assert.deepEqual(readShareParams(`${BASE}?arxiv=${"1".repeat(200)}`), none);
  // Bad fragments: not base64url, impossible length, invalid UTF-8, too long.
  assert.deepEqual(readShareParams(`${BASE}?arxiv=1706.03762#g=@@@`), { arxiv: "1706.03762", graphText: null });
  assert.deepEqual(readShareParams(`${BASE}?arxiv=1706.03762#g=abcde`), { arxiv: "1706.03762", graphText: null });
  assert.deepEqual(readShareParams(`${BASE}?arxiv=1706.03762#g=_w`), { arxiv: "1706.03762", graphText: null });
  assert.deepEqual(readShareParams(`${BASE}?arxiv=1706.03762#g=${"A".repeat(SHARE_GRAPH_LIMIT + 4)}`), { arxiv: "1706.03762", graphText: null });
  assert.deepEqual(readShareParams(`${BASE}?arxiv=1706.03762#g=`), { arxiv: "1706.03762", graphText: null });
  // A graph without an arXiv id is still decoded; the page only acts on an id.
  const url = shareUrl({ base: BASE, arxiv: "1706.03762", graphText: GRAPH }).replace("?arxiv=1706.03762", "");
  assert.deepEqual(readShareParams(url), { arxiv: null, graphText: GRAPH });
});
