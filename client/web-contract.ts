import type { PluginTheme } from "@getpaseo/plugin";

// The contract between the cross-platform panel and the web-only modules in client/web/. Keep it
// free of DOM types: the panel is type-checked without the DOM library, and the native apps
// evaluate it.

/** A zero-based line and a column in characters (code points), as tinymist's preview counts. */
export interface CharPosition {
  line: number;
  character: number;
}

/** A problem the editor shows, as an agent is told about it. */
export interface ExcerptProblem {
  /** One-based. */
  line: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  /** Who reported it, such as "texlab" or "LaTeX build". */
  source: string | null;
}

export type NavigationKind = "references" | "implementations";

/** One result of find references or go to implementation, ready for the list in the panel. */
export interface NavigationLocation {
  /** The file's URI as the language server reports it. */
  uri: string;
  /** Zero-based line. */
  line: number;
  /** The line's column in characters, as in CharPosition. */
  character: number;
  /** The line's text, trimmed for display; null when the file could not be read. */
  preview: string | null;
  /** Whether the location is in the file this panel shows, so the list can jump to it. */
  current: boolean;
}

export interface NavigationResult {
  kind: NavigationKind;
  locations: NavigationLocation[];
  /** True while the language server is still answering. */
  pending: boolean;
}

/** The lines the selection covers (the cursor's line without one), with their problems. */
export interface EditorExcerpt {
  /** One-based, inclusive. */
  startLine: number;
  endLine: number;
  /** The selected text; empty when nothing is selected. */
  selection: string;
  /** The covered lines in full. */
  lines: string;
  problems: ExcerptProblem[];
}

export interface CodeEditor {
  setText(text: string): void;
  reveal(start: CharPosition, end?: CharPosition | null): void;
  cursor(): CharPosition;
  /** What the user is looking at, for sending to an agent. */
  excerpt(): EditorExcerpt;
  /** Connects the editor to a language server; null disconnects it. */
  setLanguageClient(client: LanguageClient | null, file: LanguageClientFile | null): void;
  /** Requests semantic tokens again, when the server asks. */
  refreshSemanticTokens(): void;
  format(): void;
  setTheme(theme: PluginTheme): void;
  /** Opens or closes the list of the language server's problems at the bottom of the editor. */
  toggleProblems(): void;
  /** Finds references to the symbol at the cursor across the workspace's files. */
  findReferences(): void;
  /** Jumps to, or lists, the implementations of the symbol at the cursor. */
  goToImplementation(): void;
  /** Forgets pending results and cancels an in-flight navigation request. */
  dismissNavigation(): void;
  /** Turns spellchecking of the file's prose on or off. */
  setSpellcheck(enabled: boolean): void;
  focus(): void;
  destroy(): void;
}

export interface LanguageClientFile {
  uri: string;
  languageId: string;
  /** Semantic token types left to the editor's own highlighting. */
  plainTokenTypes: readonly string[];
}

/** The spellchecker's calls to cspell on the daemon host, for one file. */
export interface SpellingService {
  check(words: string[]): Promise<{
    state: "ready" | "missing" | "installing" | "failed";
    error: string | null;
    issues: { index: number; offset: number; length: number }[];
  }>;
  suggest(word: string): Promise<{ suggestions: string[]; error: string | null }>;
  add(word: string): Promise<{ error: string | null }>;
  /** What the spellchecker is waiting for (a download, an error), or null once it works. */
  onStatus(message: string | null): void;
  /** cspell is not installed: the panel offers to install it. */
  onMissing(): void;
}

export interface ProblemCounts {
  errors: number;
  warnings: number;
  /** Information and hints. */
  infos: number;
}

export interface CodeEditorOptions {
  /** On web, a React Native `View` ref is its DOM element. */
  parent: unknown;
  /** A language id from shared/languages.ts, for the editor's own parser and highlighting. */
  language: string;
  /** The file's extension, lowercase without the dot; some languages parse by it (TSX, SCSS). */
  extension: string;
  text: string;
  theme: PluginTheme;
  spellcheck: boolean;
  spelling: SpellingService;
  onChange(text: string): void;
  /** Mod-S: save now. */
  onSave(): void;
  /** The language server's problems in the file, counted by severity, whenever they change. */
  onProblems(counts: ProblemCounts): void;
  /** `pointer` is true when a click or drag moved the cursor. */
  onCursor(position: CharPosition, pointer: boolean): void;
  /** Results for find references or go to implementation; null closes the list. */
  onNavigation(result: NavigationResult | null): void;
  /** A transient message, such as when there are no results or the server cannot answer. */
  onNotice(message: string): void;
  /** Reads another file by URI, for navigation result previews; null when unreadable. */
  readFile(uri: string): Promise<string | null>;
}

/** The transport @codemirror/lsp-client reads and writes JSON-RPC messages through. */
export interface MessageTransport {
  send(message: string): void;
  subscribe(handler: (message: string) => void): void;
  unsubscribe(handler: (message: string) => void): void;
}

export interface LanguageClient {
  readonly initializing: Promise<unknown>;
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): void;
  disconnect(): void;
}

export interface LanguageClientOptions {
  rootUri: string;
  transport: MessageTransport;
  initializationOptions: Record<string, unknown>;
  otherFile(uri: string): void;
}

/** A WebSocket message from a preview server, or the end of its connection. */
export type PreviewFrame =
  { kind: "text"; text: string } | { kind: "binary"; bytes: Uint8Array } | { kind: "closed" };

export interface PreviewChannel {
  reconnect(): Promise<void>;
  send(message: string): void;
}

export interface PreviewView {
  deliver(frame: PreviewFrame): void;
  setInvert(invert: boolean): void;
  setBackground(color: string): void;
  destroy(): void;
}

/** A rendered document (Markdown, Marp) with its source lines marked. */
export interface DocumentPreviewView {
  /** Replaces the content, keeping the scroll position. `css` is the document's own (Marp's). */
  setContent(html: string, css: string, kind: "markdown" | "marp"): void;
  /** Scrolls to the element made from the nearest line at or before `line`. */
  scrollToLine(line: number): void;
  setInvert(invert: boolean): void;
  setTheme(theme: PluginTheme): void;
  destroy(): void;
}

export interface DocumentPreviewOptions {
  theme: PluginTheme;
  invert: boolean;
  /** A click in the preview, with the source line of the element clicked. */
  onLine(line: number): void;
  onLink(href: string): void;
}

export interface SyncBox {
  page: number;
  /** In PDF points from the page's top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A built PDF, with SyncTeX linking. */
export interface PdfPreviewView {
  /** Shows a new version, keeping the reader's place. */
  open(bytes: Uint8Array): Promise<void>;
  /** A message instead of a document, such as before the first build; null hides it. */
  message(text: string | null): void;
  /** Scrolls to and flashes the boxes a source line produced. */
  highlight(boxes: SyncBox[]): void;
  setInvert(invert: boolean): void;
  setTheme(theme: PluginTheme): void;
  destroy(): void;
}

export type FetchRuntimePart = (input: {
  part: "pdf" | "viewer" | "worker" | "css";
}) => Promise<{ version: string; source: string }>;
export type FetchBinaryData = (input: {
  kind: "cMapUrl" | "standardFontDataUrl" | "wasmUrl";
  filename: string;
}) => Promise<Uint8Array | null>;

export interface PdfPreviewOptions {
  theme: PluginTheme;
  invert: boolean;
  fetchRuntimePart: FetchRuntimePart;
  fetchBinaryData: FetchBinaryData;
  /** A Ctrl/Cmd-click or double-click on a page, in points from its top-left corner. */
  onPoint(page: number, x: number, y: number): void;
}

/** Where the preview sits relative to the editor. */
export type DockSide = "left" | "right" | "top" | "bottom";

export interface SplitDragOptions {
  /** The element holding the editor, divider, and preview. */
  container: unknown;
  /** The pointerdown that starts the drag (a DOM PointerEvent). */
  event: unknown;
  side: DockSide;
  /** The preview's share of the split. */
  ratio: number;
}

export interface SplitResizeOptions extends SplitDragOptions {
  /** While dragging. */
  onRatio(ratio: number): void;
  /** Once released: the new share, the old one when cancelled, or 0.5 on a double press. */
  onEnd(ratio: number): void;
}

export interface SplitDockOptions extends SplitDragOptions {
  /** The pane being dragged. */
  pane: "editor" | "preview";
  accent: string;
  /** Released: the preview's new side (opposite the editor's); not called on Escape. */
  onDock(side: DockSide): void;
}

export interface WebModules {
  resizeSplit(options: SplitResizeOptions): void;
  dockSplit(options: SplitDockOptions): void;
  mountDocumentPreview(parent: unknown, options: DocumentPreviewOptions): DocumentPreviewView;
  mountPdfPreview(parent: unknown, options: PdfPreviewOptions): PdfPreviewView;
  createEditor(options: CodeEditorOptions): CodeEditor;
  createLanguageClient(options: LanguageClientOptions): LanguageClient;
  mountPreview(
    parent: unknown,
    html: string,
    channel: PreviewChannel,
    options: {
      invert: boolean;
      background: string;
      /** The element that holds the rendered document, which inverting recolours. */
      invertTarget: string;
    },
  ): PreviewView;
}
