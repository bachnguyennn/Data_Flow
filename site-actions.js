// Registers Data Flow's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Every action wraps an operation of the page object in js/app.js, which the page's own
// buttons also use. Operations refuse with {ok: false, reason} and change nothing.
import { App } from "./js/app.js";
import { graphInputSchema } from "./js/graph-model.js";
import { parseArxiv } from "./js/paper-link.js";

class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.overviewAction());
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

  static searchAction() {
    return {
      name: "search_paper",
      description: "Search the loaded paper and return the best matching passages with passage_id, section, page and text. Use the paper's own terms, one idea per query, such as \"multi-head attention heads\" or \"input resolution\". Copy quotes only from the text it returns.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 2, maxLength: 200, description: "Words to look for." },
          max_results: { type: "integer", minimum: 1, maximum: 8, description: "How many passages, default 5." },
        },
      },
      execute: (args) => App.page.search(args.query, args.max_results || 5),
    };
  }

  static readSectionAction() {
    return {
      name: "read_section",
      description: "Read one whole section of the loaded paper, such as the model or method section, by its section_id from website_get_paper_overview. Returns its passages with passage_id and page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["section_id"],
        properties: {
          section_id: { type: "string", minLength: 1, maxLength: 12, description: "section_id from website_get_paper_overview." },
        },
      },
      execute: (args) => App.page.readSection(args.section_id),
    };
  }

  static renderAction() {
    return {
      name: "render_dataflow",
      description: "Draw the data-flow graph on the board, replacing the current one (the visitor can undo). Nest with parent: top-level nodes are pipeline stages; the model is a group holding its blocks; a block holds its layers. For each node give quote, exact words copied from a passage you read, with its passage_id; the site checks every quote and draws nodes without a found quote as inferred. Give edge shapes only when the paper states them. Returns counts, inferred node ids and quotes not found, or ok false with a reason.",
      effect: "write",
      inputSchema: graphInputSchema(),
      execute: (args) => App.page.render(args),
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
