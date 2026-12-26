// Registers Data Flow's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Every action wraps an operation of the page object in js/app.js, which the page's own
// buttons also use. Operations refuse with {ok: false, reason} and change nothing.
// Each description says when to call its tool: the agents' instructions name tools only
// where they must, because another site that runs this network gets other tools.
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
    actions.register(SiteActions.weightsAction());
  }

  static overviewAction() {
    return {
      name: "get_paper_overview",
      description: "Read the paper the visitor loaded on this page: title, abstract and the list of sections with their section_id, plus what the board shows now (node ids, which are cited, and sketch: the board as one short line of boxes and arrows), and linked_sites: the partner sites' pages. Call it first in each turn that needs the paper or the board, such as a question about a node: the visitor can change both on the page. If paper_loaded is false, ask the visitor to add a paper in the Paper panel or give an arXiv link.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getOverview(),
    };
  }

  static methodPackAction() {
    return {
      name: "get_method_pack",
      description: "Read what drawing the loaded paper needs in one call: paper_id, title, abstract, and the method, model, data and training sections with passage ids (pN) to cite. omitted_sections lists the sections left out. Pass paper_id to website_render_dataflow. If paper_loaded is false, no paper is loaded.",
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
      description: "Draw the data-flow graph on the board, replacing the current drawing (the visitor can undo). Run it only when the visitor asks for a drawing or a change to it. Pass the method pack's paper_id. The site checks each @pN anchor and draws nodes without a found anchor as inferred. Returns counts and inferred nodes, or errors to fix.",
      effect: "write",
      inputSchema: SiteActions.renderSchema(),
      // requirePaperId: refuse a drawing of a paper the visitor has since replaced.
      execute: (args) => App.page.render(args, { requirePaperId: true }),
    };
  }

  /**
   * {graph: string, paper_id: string}. The format is taught once, in the architect's
   * instructions (data_flow.hocon graph_rules, from graph-model.js DSL_GUIDE), so the
   * schema does not repeat it on every model call. paper_id is the method pack's, so the
   * page can refuse a drawing of a paper the visitor has since replaced.
   */
  static renderSchema() {
    const base = typeof GraphModel.dslInputSchema === "function"
      ? GraphModel.dslInputSchema()
      : { type: "object", additionalProperties: false, required: ["graph"], properties: { graph: { type: "string", minLength: 1, maxLength: 20000 } } };
    return {
      ...base,
      required: [...(base.required || []), "paper_id"],
      properties: {
        ...base.properties,
        graph: { ...base.properties.graph, description: "The whole graph as text, in the format your instructions give." },
        paper_id: { type: "string", minLength: 1, maxLength: 24, description: "The paper_id from the method pack." },
      },
    };
  }

  static focusAction() {
    return {
      name: "focus_node",
      description: "Select one node on the board for the visitor, opening the blocks around it, and return its details: shapes, parameters, the cited quote and the full source passage. Run it only when the visitor asks about or wants to see a specific component, with an id from website_get_paper_overview's board.nodes.",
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
      description: "Load an arXiv paper onto the page. Run it only when the visitor gives an arXiv link or id (such as 1706.03762 or https://arxiv.org/abs/1706.03762) in this turn, then continue with their request. It replaces the current paper and clears the board and its undo history, so the browser asks the visitor first; do not ask in chat. Only arXiv: for other papers, ask the visitor to upload the PDF or paste its link in the Paper panel. Returns the title and size, or ok false with a reason.",
      // Irreversible: the board and its undo history are lost, so the page's dialog
      // (site.js DIALOGS) asks the visitor before it runs.
      effect: "irreversible",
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

  static weightsAction() {
    return {
      name: "check_released_weights",
      description: "Check the board against the loaded arXiv paper's released checkpoint on Hugging Face: parameter count, the stacked blocks and module tree, and which drawn nodes match. Reads about 25 KB of file headers, never the weights. Call it only when the visitor asks to check against the released code or weights, or to fill in a count the paper's text does not state. Facts from it are the checkpoint's, not the paper's. Returns summary, or ok false with a reason.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          repo: { type: "string", minLength: 3, maxLength: 120, description: "Optional Hugging Face repo, org/name, when the visitor names one or the paper is not on arXiv." },
        },
      },
      execute: (args) => App.page.checkWeights(args || {}),
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
