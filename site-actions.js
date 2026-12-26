// Registers Data Flow's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Every action wraps an operation of the page object in js/app.js, which the page's own
// buttons also use. Operations refuse with {ok: false, reason} and change nothing.
import { App, SEARCH_LIMITS } from "./js/app.js";
// Namespace import: dslInputSchema is read at call time, so this module loads even with
// an older graph-model.js.
import * as GraphModel from "./js/graph-model.js";
import { parseArxiv } from "./js/paper-link.js";

class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.overviewAction());
    actions.register(SiteActions.methodPackAction());
    actions.register(SiteActions.searchAction());
    actions.register(SiteActions.readSectionAction());
    actions.register(SiteActions.renderAction());
    actions.register(SiteActions.focusAction());
    actions.register(SiteActions.linkAction());
  }

  static overviewAction() {
    return {
      name: "get_paper_overview",
      description: "Read the paper the visitor loaded on this page: title, abstract and the list of sections with their section_id, plus what the board shows now (node ids, which are cited). Call it first in each turn that needs the paper or the board: the visitor can change both on the page. If paper_loaded is false, ask the visitor to add a paper in the Paper panel.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getOverview(),
    };
  }

  static methodPackAction() {
    return {
      name: "get_method_pack",
      description: "Read what drawing the loaded paper needs in one call: title, abstract, and the method, model, data and training sections with passage ids (pN) to cite. omitted_sections lists the sections left out. If paper_loaded is false, no paper is loaded.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.methodPack(),
    };
  }

  static searchAction() {
    return {
      name: "search_paper",
      description: "Search the loaded paper for passages with passage_id, section, page and text. Use the paper's own terms, one idea per query, such as \"multi-head attention heads\". Passages you already got are listed as \"already shown\" without text. Copy quotes only from text you got.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 2, maxLength: 200, description: "Words to look for." },
          max_results: { type: "integer", minimum: 1, maximum: SEARCH_LIMITS.max, description: `How many passages, default ${SEARCH_LIMITS.default}.` },
        },
      },
      execute: (args) => App.page.search(args.query, args.max_results || SEARCH_LIMITS.default),
    };
  }

  static readSectionAction() {
    return {
      name: "read_section",
      description: "Read one whole section of the loaded paper by its section_id (from the paper's section list or omitted_sections). Returns its passages with passage_id and page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["section_id"],
        properties: {
          section_id: { type: "string", minLength: 1, maxLength: 12, description: "A section_id, such as s4." },
        },
      },
      execute: (args) => App.page.readSection(args.section_id),
    };
  }

  static renderAction() {
    return {
      name: "render_dataflow",
      description: "Draw the data-flow graph on the board from graph text in the format your instructions give, replacing the current drawing (the visitor can undo). The site checks each @pN anchor against the paper and draws nodes without a found anchor as inferred. Returns counts and inferred nodes, or errors to fix.",
      effect: "write",
      inputSchema: SiteActions.renderSchema(),
      execute: (args) => App.page.render(args),
    };
  }

  /**
   * {graph: string}. The format is taught once, in the architect's instructions
   * (data_flow.hocon graph_rules, from graph-model.js DSL_GUIDE), so the schema does not
   * repeat it on every model call.
   */
  static renderSchema() {
    if (typeof GraphModel.dslInputSchema === "function") {
      const schema = GraphModel.dslInputSchema();
      schema.properties.graph.description = "The whole graph as text, in the format your instructions give.";
      return schema;
    }
    return {
      type: "object",
      additionalProperties: false,
      required: ["graph"],
      properties: { graph: { type: "string", minLength: 1, maxLength: 20000, description: "The whole graph as text." } },
    };
  }

  static focusAction() {
    return {
      name: "focus_node",
      description: "Select one node on the board for the visitor, opening the blocks around it, and return its details: shapes, parameters, the cited quote and the full source passage. Call it when the visitor asks about or wants to see a specific component, with an id from website_get_paper_overview's board.nodes.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["node_id"],
        properties: {
          node_id: { type: "string", minLength: 1, maxLength: 40, description: "Node id from board.nodes." },
        },
      },
      execute: (args) => App.page.focus(args.node_id),
    };
  }

  static linkAction() {
    return {
      name: "load_paper_link",
      description: "Load an arXiv paper onto the page from the arXiv link or id the visitor gave you (for example 1706.03762 or https://arxiv.org/abs/1706.03762). It replaces the current paper and clears the board. Only arXiv is accepted here; for other papers ask the visitor to upload the PDF or paste a link in the Paper panel. Returns the paper's title and size, or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["link"],
        properties: {
          link: { type: "string", minLength: 4, maxLength: 200, description: "An arXiv id or arXiv link, exactly as the visitor gave it." },
        },
      },
      execute: async (args) => {
        if (!parseArxiv(args.link)) return { ok: false, reason: "That is not an arXiv id or link. Ask the visitor to upload the PDF or paste its link in the Paper panel." };
        return App.page.loadLink(args.link);
      },
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
