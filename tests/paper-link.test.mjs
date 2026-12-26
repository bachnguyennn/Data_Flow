import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArxiv, classifyLink, loadPaperFromLink } from "../js/paper-link.js";

test("parseArxiv accepts ids and arXiv-family links", () => {
  const cases = {
    "1706.03762": ["1706.03762", ""],
    "arXiv:2401.12345v2": ["2401.12345", "v2"],
    "https://arxiv.org/abs/1706.03762": ["1706.03762", ""],
    "https://arxiv.org/pdf/1706.03762v7.pdf": ["1706.03762", "v7"],
    "https://arxiv.org/pdf/1706.03762.pdf": ["1706.03762", ""],
    "https://arxiv.org/html/2401.12345v2#S3": ["2401.12345", "v2"],
    "https://www.arxiv.org/abs/1706.03762?context=cs": ["1706.03762", ""],
    "https://ar5iv.labs.arxiv.org/html/1706.03762": ["1706.03762", ""],
    "https://huggingface.co/papers/2401.12345": ["2401.12345", ""],
    "cs/0112017": ["cs/0112017", ""],
    "https://arxiv.org/abs/math.GT/0309136v1": ["math.GT/0309136", "v1"],
  };
  for (const [input, [id, version]] of Object.entries(cases)) {
    assert.deepEqual(parseArxiv(input), { id, version }, input);
  }
});

test("parseArxiv refuses other sites and prose", () => {
  for (const input of ["", "hello world", "https://example.com/1706.03762", "https://huggingface.co/models/1706.03762", "see 1706.03762 for details please", "12345"]) {
    assert.equal(parseArxiv(input), null, input);
  }
});

test("classifyLink tells arXiv, other URLs and junk apart", () => {
  assert.equal(classifyLink("1706.03762").kind, "arxiv");
  assert.equal(classifyLink("1706.03762").abs, "https://arxiv.org/abs/1706.03762");
  assert.equal(classifyLink("https://proceedings.mlr.press/v1/a.pdf").kind, "url");
  assert.equal(classifyLink("ftp://x/y.pdf").kind, "none");
  assert.equal(classifyLink("not a link").kind, "none");
});

test("loadPaperFromLink fetches the canonical arXiv PDF URL without .pdf and reports errors", async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seen.push(url);
    return new Response("missing", { status: 404 });
  };
  try {
    const r = await loadPaperFromLink("https://arxiv.org/pdf/1706.03762v7.pdf", async () => ({}));
    assert.equal(r.ok, false);
    assert.match(r.reason, /^arXiv has no paper with id 1706\.03762v7\. Check the id\.$/);
    assert.ok(seen.includes("https://arxiv.org/pdf/1706.03762v7"), seen.join(", "));
    assert.ok(seen.every((u) => !u.endsWith(".pdf")));

    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    const blocked = await loadPaperFromLink("https://aclanthology.org/2020.acl-main.1.pdf", async () => ({}));
    assert.equal(blocked.ok, false);
    assert.match(blocked.reason, /does not let other sites read its files/);

    const junk = await loadPaperFromLink("just words", async () => ({}));
    assert.equal(junk.ok, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("loadPaperFromLink reads a plain-text link", async () => {
  const realFetch = globalThis.fetch;
  const body = "A Tiny Paper\n\nAbstract\n\n" + "We propose a model that maps tokens to embeddings and applies attention. ".repeat(20);
  globalThis.fetch = async () => new Response(body, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  try {
    const r = await loadPaperFromLink("https://example.org/paper.txt", async () => ({}));
    assert.equal(r.ok, true);
    assert.ok(r.paper.words > 100);
  } finally {
    globalThis.fetch = realFetch;
  }
});
