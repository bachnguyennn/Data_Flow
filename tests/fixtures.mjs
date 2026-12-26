// Shared test data: the sample paper and a graph an agent could draw from it.
import { readFile } from "node:fs/promises";

export const SAMPLE = await readFile(new URL("../samples/transformer-summary.txt", import.meta.url), "utf8");

export function sampleGraph() {
  return {
    title: "Transformer",
    nodes: [
      { id: "data", label: "Parallel corpus", kind: "data", quote: "a parallel corpus of about 4.5 million English-German sentence pairs", passage_id: "p4" },
      { id: "bpe", label: "Byte-pair encoding", kind: "tokenizer", quote: "encoded with byte-pair encoding into a shared source-target vocabulary of about 37000 tokens", passage_id: "p4" },
      { id: "model", label: "Transformer", kind: "group" },
      { id: "enc", label: "Encoder layer", kind: "group", parent: "model", repeat: 6, quote: "The encoder is a stack of N = 6 identical layers.", passage_id: "p7" },
      { id: "emb", label: "Input embedding", kind: "embedding", parent: "model", quote: "converted to vectors of dimension d_model with learned embeddings", passage_id: "p6" },
      { id: "pos", label: "Positional encoding", kind: "positional", parent: "model", quote: "positional encodings are added to the input embeddings at the bottoms of the encoder and decoder stacks", passage_id: "p6" },
      { id: "enc_attn", label: "Multi-head self-attention", kind: "attention", parent: "enc", params: "h=8, d_k=64, d_v=64", quote: "We use h = 8 parallel attention heads", passage_id: "p9" },
      { id: "enc_ffn", label: "Feed-forward", kind: "mlp", parent: "enc", params: "d_ff=2048", quote: "the inner layer has dimension d_ff = 2048", passage_id: "p10" },
      { id: "enc_norm", label: "Add & norm", kind: "norm", parent: "enc" },
      { id: "dec", label: "Decoder layer", kind: "group", parent: "model", repeat: 6, quote: "The decoder is also a stack of N = 6 identical layers.", passage_id: "p8" },
      { id: "dec_attn", label: "Masked self-attention", kind: "attention", parent: "dec", quote: "The self-attention sub-layer in the decoder is masked", passage_id: "p8" },
      { id: "cross", label: "Encoder-decoder attention", kind: "attention", parent: "dec", quote: "performs multi-head attention over the output of the encoder stack", passage_id: "p8" },
      { id: "out", label: "Linear + softmax", kind: "output", parent: "model", quote: "a learned linear transformation followed by a softmax over the vocabulary", passage_id: "p11" },
      { id: "loss", label: "Cross-entropy, label smoothing 0.1", kind: "loss", quote: "This quote is invented and does not appear anywhere in the paper text at all.", passage_id: "p12" },
      { id: "adam", label: "Adam", kind: "optimizer", params: "beta1=0.9, beta2=0.98", quote: "We use the Adam optimizer with beta1 = 0.9, beta2 = 0.98", passage_id: "p12" },
    ],
    edges: [
      { from: "data", to: "bpe" },
      { from: "bpe", to: "emb", shape: "B x n" },
      { from: "emb", to: "pos", shape: "B x n x 512" },
      { from: "pos", to: "enc_attn", shape: "B x n x 512" },
      { from: "enc_attn", to: "enc_norm" },
      { from: "enc_norm", to: "enc_ffn" },
      { from: "enc_ffn", to: "cross", shape: "memory B x n x 512" },
      { from: "dec_attn", to: "cross" },
      { from: "cross", to: "out" },
      { from: "out", to: "loss" },
      { from: "loss", to: "adam", kind: "gradient" },
      { from: "pos", to: "enc_norm", kind: "residual" },
    ],
  };
}
