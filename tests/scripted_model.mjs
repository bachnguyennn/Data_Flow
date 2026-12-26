// A fake LLM client that replays a fixed script of tool calls and answers, after the
// agentic-web repository's examples/harbor_tours_agentified/tests/scripted_model.mjs.
// Pass it as ctx.llm to the runtime's runAgent. It never calls a provider.

/**
 * Replays a script and records what the runtime sent on every model call.
 *
 * A step is {tool, arguments} for a tool call or {text} for an answer. arguments may be a
 * function of the request: it gets the messages so far, so a step can use a value from an
 * earlier tool result, such as the method pack's paper_id.
 */
export class ScriptedModel {
  constructor(steps) {
    this.steps = steps;
    this.calls = [];
  }

  async chat(request) {
    // Copy the lists: the runner keeps appending to the same messages array.
    const call = { tools: Array.from(request.tools || []), messages: Array.from(request.messages || []) };
    this.calls.push(call);
    const step = this.steps[this.calls.length - 1];
    if (step === undefined) throw new Error(`ScriptedModel ran out of steps after ${this.steps.length} replies.`);
    if (step.tool) {
      const args = typeof step.arguments === "function" ? step.arguments(call) : step.arguments || {};
      return {
        content: "",
        toolCalls: [{ id: `call-${this.calls.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(args) } }],
      };
    }
    return { content: step.text, toolCalls: [] };
  }

  /** The names of the tools offered on call `index` (zero-based). */
  toolNames(index) {
    return this.calls[index].tools.map((t) => t.function.name);
  }

  /** The raw tool messages the runtime sent back, up to call `index`. */
  toolMessages(index) {
    return this.calls[index].messages.filter((m) => m.role === "tool");
  }

  /** The last tool result sent back on call `index`, parsed when it is JSON. */
  lastToolResult(index) {
    const content = this.toolMessages(index).at(-1)?.content;
    try {
      return JSON.parse(content);
    } catch {
      return content;
    }
  }

  /** Characters one call sends that the visitor pays for every time: system prompt and tool definitions. */
  callSize(index) {
    const call = this.calls[index];
    return { prompt: call.messages[0].content.length, tools: JSON.stringify(call.tools).length };
  }
}
