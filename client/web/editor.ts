import type { PluginTheme } from "@getpaseo/plugin";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import {
  closeLintPanel,
  forEachDiagnostic,
  lintGutter,
  lintKeymap,
  openLintPanel,
} from "@codemirror/lint";
import {
  formatDocument,
  formatKeymap,
  hoverTooltips,
  jumpToDefinitionKeymap,
  LSPClient,
  LSPPlugin,
  renameKeymap,
  serverCompletion,
  serverDiagnostics,
  signatureHelp,
  type Transport,
  Workspace,
  type WorkspaceFile,
} from "@codemirror/lsp-client";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import {
  type ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  type Text,
} from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  tooltips,
  ViewPlugin,
} from "@codemirror/view";
import { charToUtf16Column, utf16ToCharColumn } from "../columns";
import { normalizeLocations, previewLine } from "../navigation";
import type {
  CharPosition,
  CodeEditor,
  CodeEditorOptions,
  ExcerptProblem,
  LanguageClient,
  LanguageClientFile,
  LanguageClientOptions,
  NavigationKind,
  NavigationLocation,
} from "../web-contract";
import { editorLanguage } from "./languages";
import { spellchecker } from "./spellchecker";
import {
  refreshSemanticTokens,
  SEMANTIC_TOKENS_CAPABILITY,
  semanticTokens,
} from "./semantic-tokens";
import { editorTheme } from "./theme";

/** How long after typing the text goes to the server; a preview recompiles from it. */
const SYNC_DELAY_MS = 120;

/** One file per client; definitions elsewhere are reported instead of opened. */
class SingleFileWorkspace extends Workspace {
  files: (WorkspaceFile & { view: EditorView })[] = [];
  private versions = 0;

  constructor(
    client: LSPClient,
    private readonly otherFile: (uri: string) => void,
  ) {
    super(client);
  }

  syncFiles(): ReturnType<Workspace["syncFiles"]> {
    const updates: { changes: ChangeSet; file: WorkspaceFile; prevDoc: Text }[] = [];
    for (const file of this.files) {
      const plugin = LSPPlugin.get(file.view);
      if (!plugin || plugin.unsyncedChanges.empty) continue;
      updates.push({ changes: plugin.unsyncedChanges, file, prevDoc: file.doc });
      file.doc = file.view.state.doc;
      file.version = ++this.versions;
      plugin.clear();
    }
    return updates;
  }

  openFile(uri: string, languageId: string, view: EditorView): void {
    if (this.getFile(uri)) return;
    const file = {
      uri,
      languageId,
      version: ++this.versions,
      doc: view.state.doc as Text,
      view,
      getView: () => view,
    };
    this.files.push(file);
    this.client.didOpen(file);
  }

  closeFile(uri: string): void {
    if (!this.getFile(uri)) return;
    this.files = this.files.filter((file) => file.uri !== uri);
    this.client.didClose(uri);
  }

  displayFile(uri: string): Promise<EditorView | null> {
    const file = this.getFile(uri);
    if (file) return Promise.resolve(file.getView());
    this.otherFile(uri);
    return Promise.resolve(null);
  }
}

/**
 * Hover and completion documentation is Markdown from the server, which can quote package docs.
 * Keep the formatting and drop anything that could run.
 */
function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  doc
    .querySelectorAll("script, style, iframe, object, embed, link, meta, form")
    .forEach((node) => node.remove());
  for (const element of Array.from(doc.body.querySelectorAll("*"))) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (name.startsWith("on") || value.startsWith("javascript:") || value.startsWith("data:")) {
        element.removeAttribute(attribute.name);
      }
    }
  }
  return doc.body.innerHTML;
}

export function createLanguageClient(options: LanguageClientOptions): LanguageClient {
  const client = new LSPClient({
    rootUri: options.rootUri,
    // Requests cross the network when the daemon is remote, and servers may compile first.
    timeout: 20_000,
    initializationOptions: options.initializationOptions,
    sanitizeHTML: sanitizeHtml,
    workspace: (lspClient) => new SingleFileWorkspace(lspClient, options.otherFile),
    extensions: [
      // With a server, its completions replace the language's own, which would repeat them.
      serverCompletion({ override: true }),
      hoverTooltips(),
      signatureHelp(),
      serverDiagnostics(),
      { clientCapabilities: SEMANTIC_TOKENS_CAPABILITY },
      // Servers such as texlab read their settings only by asking (workspace/configuration) or
      // when told (workspace/didChangeConfiguration), not from initializationOptions.
      {
        clientCapabilities: {
          workspace: {
            configuration: true,
            didChangeConfiguration: { dynamicRegistration: false },
          },
        },
      },
      {
        editorExtension: keymap.of([...formatKeymap, ...renameKeymap, ...jumpToDefinitionKeymap]),
      },
    ],
  });
  client.connect(options.transport as Transport);
  return {
    get initializing() {
      return client.initializing;
    },
    request: (method, params) => client.request(method, params),
    notify: (method, params) => client.notification(method, params),
    disconnect: () => client.disconnect(),
    lsp: client,
  } as LanguageClient & { lsp: LSPClient };
}

/** Sends edits to the server soon after typing, so a preview keeps up. */
const quickSync = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | null = null;
    constructor(private readonly view: EditorView) {}
    update(update: { docChanged: boolean }) {
      if (!update.docChanged) return;
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        LSPPlugin.get(this.view)?.client.sync();
      }, SYNC_DELAY_MS);
    }
    destroy() {
      if (this.timer !== null) clearTimeout(this.timer);
    }
  },
);

export function createEditor(options: CodeEditorOptions): CodeEditor {
  const language = editorLanguage(options.language);
  const lspSlot = new Compartment();
  const themeSlot = new Compartment();
  const spellSlot = new Compartment();
  const spelling = (enabled: boolean) =>
    enabled ? spellchecker(language.spelling, options.spelling) : [];
  let applyingHostText = false;
  let navigationSeq = 0;

  const charPosition = (state: EditorState, pos: number): CharPosition => {
    const line = state.doc.lineAt(pos);
    return { line: line.number - 1, character: utf16ToCharColumn(line.text, pos - line.from) };
  };
  const offset = (state: EditorState, position: CharPosition): number => {
    const lineNumber = Math.min(Math.max(1, position.line + 1), state.doc.lines);
    const line = state.doc.line(lineNumber);
    return line.from + charToUtf16Column(line.text, Math.max(0, position.character));
  };

  // The panel shows counts of the language server's problems; report them when they change.
  let reported = "";
  const reportProblems = (state: EditorState) => {
    const counts = { errors: 0, warnings: 0, infos: 0 };
    forEachDiagnostic(state, (diagnostic) => {
      if (diagnostic.severity === "error") counts.errors += 1;
      else if (diagnostic.severity === "warning") counts.warnings += 1;
      else counts.infos += 1;
    });
    const key = `${counts.errors}/${counts.warnings}/${counts.infos}`;
    if (key === reported) return;
    reported = key;
    options.onProblems(counts);
  };

  const view = new EditorView({
    parent: options.parent as HTMLElement,
    state: EditorState.create({
      doc: options.text,
      extensions: [
        // A marker beside lines with problems, as in VS Code; the message shows on hover.
        lintGutter(),
        lineNumbers(),
        foldGutter(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        // In the page's body, so no pane (the preview beside the editor) or divider covers them.
        tooltips({ parent: document.body }),
        language.support(options.extension),
        EditorView.lineWrapping,
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              options.onSave();
              return true;
            },
          },
          {
            key: "Shift-F12",
            preventDefault: true,
            run: () => {
              void navigate("references");
              return true;
            },
          },
          {
            key: "Mod-F12",
            preventDefault: true,
            run: () => {
              void navigate("implementations");
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...completionKeymap,
          ...lintKeymap,
          indentWithTab,
        ]),
        EditorView.contentAttributes.of({ "aria-label": "Code editor" }),
        themeSlot.of(editorTheme(options.theme, language)),
        spellSlot.of(spelling(options.spellcheck)),
        lspSlot.of([]),
        quickSync,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingHostText) {
            options.onChange(update.state.doc.toString());
          }
          if (update.selectionSet) {
            const pointer = update.transactions.some((tr) => tr.isUserEvent("select.pointer"));
            options.onCursor(charPosition(update.state, update.state.selection.main.head), pointer);
          }
          reportProblems(update.state);
        }),
      ],
    }),
  });

  /** Finds references or implementations for the symbol at the cursor and lists every file. */
  async function navigate(kind: NavigationKind) {
    const plugin = LSPPlugin.get(view);
    const capability = kind === "references" ? "referencesProvider" : "implementationProvider";
    if (!plugin) {
      options.onNavigation(null);
      options.onNotice("The language server is not running.");
      return;
    }
    if (plugin.client.serverCapabilities?.[capability] === false) {
      options.onNavigation(null);
      options.onNotice(
        kind === "references"
          ? "This language server does not support find references."
          : "This language server does not support go to implementation.",
      );
      return;
    }
    const seq = ++navigationSeq;
    options.onNavigation({ kind, locations: [], pending: true });
    plugin.client.sync();
    const position = plugin.toPosition(view.state.selection.main.head);
    const response =
      kind === "references"
        ? plugin.client.request("textDocument/references", {
            textDocument: { uri: plugin.uri },
            position,
            context: { includeDeclaration: true },
          })
        : plugin.client.request("textDocument/implementation", {
            textDocument: { uri: plugin.uri },
            position,
          });
    try {
      const targets = normalizeLocations(await response);
      if (seq !== navigationSeq) return;
      if (targets.length === 0) {
        options.onNavigation(null);
        options.onNotice(
          kind === "references" ? "No references found." : "No implementations found.",
        );
        return;
      }
      const currentUri = plugin.uri;
      const files = new Map<string, Promise<string[] | null>>();
      const linesFor = (uri: string) => {
        let pending = files.get(uri);
        if (!pending) {
          pending = options
            .readFile(uri)
            .then((text) => (text === null ? null : text.split(/\r?\n/)))
            .catch(() => null);
          files.set(uri, pending);
        }
        return pending;
      };
      const locations = await Promise.all(
        targets.map(async (target): Promise<NavigationLocation> => {
          if (target.uri === currentUri) {
            const line = view.state.doc.line(
              Math.min(Math.max(1, target.line + 1), view.state.doc.lines),
            );
            return {
              uri: target.uri,
              line: target.line,
              character: utf16ToCharColumn(line.text, Math.max(0, target.character)),
              preview: previewLine(line.text),
              current: true,
            };
          }
          const lines = await linesFor(target.uri);
          const text = lines && target.line >= 0 ? lines[target.line] : undefined;
          return {
            uri: target.uri,
            line: target.line,
            character:
              text === undefined
                ? Math.max(0, target.character)
                : utf16ToCharColumn(text, Math.max(0, target.character)),
            preview: previewLine(text),
            current: false,
          };
        }),
      );
      if (seq !== navigationSeq) return;
      options.onNavigation({ kind, locations, pending: false });
    } catch (error) {
      if (seq !== navigationSeq) return;
      options.onNavigation(null);
      const label = kind === "references" ? "Finding references" : "Finding implementations";
      options.onNotice(
        `${label} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    setText(text) {
      if (view.state.doc.toString() === text) return;
      applyingHostText = true;
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      } finally {
        applyingHostText = false;
      }
    },
    reveal(start, end) {
      const anchor = offset(view.state, start);
      const head = end ? offset(view.state, end) : anchor;
      view.dispatch({
        selection: EditorSelection.single(anchor, head),
        effects: EditorView.scrollIntoView(anchor, { y: "center" }),
        userEvent: "select.reveal",
      });
      view.focus();
    },
    cursor() {
      return charPosition(view.state, view.state.selection.main.head);
    },
    excerpt() {
      const { state } = view;
      const range = state.selection.main;
      const first = state.doc.lineAt(range.from);
      // A selection that ends at the start of a line does not cover that line.
      const last = state.doc.lineAt(
        range.empty || range.to === first.from ? range.to : Math.max(range.from, range.to - 1),
      );
      const problems: ExcerptProblem[] = [];
      forEachDiagnostic(state, (diagnostic, from) => {
        const line = state.doc.lineAt(Math.min(from, state.doc.length)).number;
        if (line < first.number || line > last.number) return;
        problems.push({
          line,
          severity: diagnostic.severity,
          message: diagnostic.message,
          source: diagnostic.source ?? null,
        });
      });
      return {
        startLine: first.number,
        endLine: last.number,
        selection: state.sliceDoc(range.from, range.to),
        lines: state.sliceDoc(first.from, last.to),
        problems,
      };
    },
    setLanguageClient(client, file: LanguageClientFile | null) {
      const lsp = (client as (LanguageClient & { lsp: LSPClient }) | null)?.lsp ?? null;
      view.dispatch({
        effects: lspSlot.reconfigure(
          lsp && file
            ? [lsp.plugin(file.uri, file.languageId), semanticTokens(file.plainTokenTypes)]
            : [],
        ),
      });
    },
    refreshSemanticTokens() {
      view.dispatch({ effects: refreshSemanticTokens.of(null) });
    },
    format() {
      formatDocument(view);
    },
    setTheme(theme: PluginTheme) {
      view.dispatch({ effects: themeSlot.reconfigure(editorTheme(theme, language)) });
    },
    toggleProblems() {
      if (view.dom.querySelector(".cm-panel-lint")) closeLintPanel(view);
      else openLintPanel(view);
    },
    findReferences() {
      void navigate("references");
    },
    goToImplementation() {
      void navigate("implementations");
    },
    dismissNavigation() {
      navigationSeq += 1;
    },
    setSpellcheck(enabled) {
      view.dispatch({ effects: spellSlot.reconfigure(spelling(enabled)) });
    },
    focus() {
      view.focus();
    },
    destroy() {
      navigationSeq += 1;
      view.destroy();
    },
  };
}
