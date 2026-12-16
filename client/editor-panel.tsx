import {
  openExternalUrl,
  PluginFileConflictError,
  PluginFileDeletedError,
  type PluginFilePanelProps,
  useRpc,
  useSettings,
  useTabState,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { z } from "zod";
import {
  addSpellingWord,
  checkSpelling,
  closeSession,
  componentChanges,
  connectPreview,
  latexLogChanges,
  locatePdf,
  openSession,
  pdfChanges,
  pdfjsBinary,
  pdfjsPart,
  readFileText,
  readPdf,
  renderMarkdown,
  sendLsp,
  sendPreview,
  sessionEvents,
  AUTO_SAVE_DEFAULT_MS,
  serverSettings,
  suggestSpelling,
  synctexForward,
  synctexInverse,
} from "../shared/rpc";
import { COMPONENTS, type ComponentId } from "../shared/components";
import { type LanguageProfile, languageIdFor, serverOptions } from "../shared/languages";
import { agentMessage, displayPath } from "./agent-message";
import { AgentPicker, useWorkspaceAgents } from "./agent-picker";
import { messageOf, SessionConnection } from "./connection";
import { buildDiagnostics } from "./latex-log";
import { LspTransport } from "./lsp-transport";
import { pluginClient } from "./plugin-client";
import { previewProvider } from "./previews";
import { componentDescription, componentDetails, useComponent } from "./component-install";
import {
  formatSize,
  InstallConfirm,
  installing,
  progressText,
  useServerStatus,
} from "./server-install";
import type { Preview, PreviewCalls, SourceLocation } from "./previews/types";
import { TooltipProvider, useTooltip } from "./tooltip";
import type {
  CharPosition,
  CodeEditor,
  DockSide,
  ProblemCounts,
  LanguageClient,
  NavigationLocation,
  NavigationResult,
  PreviewFrame,
  SpellingService,
  WebModules,
} from "./web-contract";

/** After a save fails for another reason than a conflict, auto-save tries again this long after. */
const SAVE_RETRY_MS = 3000;
/** With auto-save off, unsaved edits are kept in the tab's state this long after the last edit. */
const DRAFT_DELAY_MS = 1000;
/** Cursor moves sent to the preview at most this often. */
const SCROLL_INTERVAL_MS = 120;

const VIEW_MODES = ["editor", "split", "preview"] as const;
type ViewMode = (typeof VIEW_MODES)[number];

const DOCK_SIDES = ["left", "right", "top", "bottom"] as const;

const savedSchema = z.object({
  /** Where the preview sits in the split; compact layouts stack it above or below. */
  dock: z.enum(DOCK_SIDES).optional(),
  /** The preview's share of the split. */
  ratio: z.number().min(0.05).max(0.95).optional(),
  /** Which panes show, for a language with a preview. */
  view: z.enum(VIEW_MODES).optional(),
  /** Tabs saved before the three-way choice: false showed the editor alone. */
  preview: z.boolean().optional(),
  /** Invert the preview's colors. Null, from earlier versions, means off. */
  invert: z.boolean().nullable().default(false),
  /**
   * Edits not yet saved, with auto-save off: kept with the tab so they survive the panel unmounting
   * or the app reloading, and dropped with the tab when it closes without saving.
   */
  draft: z.string().nullable().optional(),
  /** Check spelling in this file. Unset follows the language (on for prose, off for code). */
  spellcheck: z.boolean().nullable().optional(),
});
type Saved = z.infer<typeof savedSchema>;
const defaultSaved: Saved = { view: "split", invert: false };

function viewMode(saved: Saved): ViewMode {
  return saved.view ?? (saved.preview === false ? "editor" : "split");
}

type FileState = "loading" | "ready" | "conflict" | "deleted";
type ServerState =
  | { status: "starting" }
  | { status: "ready"; version: string | null }
  | { status: "missing" | "failed" | "ended"; message: string };

function pathFromUri(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  try {
    return decodeURIComponent(uri.slice("file://".length));
  } catch {
    return uri;
  }
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export interface EditorPanelProps extends PluginFilePanelProps {
  language: LanguageProfile;
  openSettings(): void;
}

export function EditorPanel(props: EditorPanelProps) {
  const { file, tab, theme, workspaceId, layout, params, revision, openSettings, language, host } =
    props;
  const provider = useMemo(() => previewProvider(language.preview), [language.preview]);
  const serverName = language.server.name;
  const { setModified } = tab;
  const web = useMemo(() => (require("./web") as { webModules: WebModules }).webModules, []);
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const workspaceDir = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const workspaceDirRef = useRef(workspaceDir);
  workspaceDirRef.current = workspaceDir;
  const [saved, setSaved] = useTabState(tab, savedSchema, defaultSaved);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  // Off unless the reader turns it on. Tabs saved before this default have null.
  const invert = saved.invert ?? false;
  const invertRef = useRef(invert);
  invertRef.current = invert;
  const spellcheck = saved.spellcheck ?? language.spellcheck;
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const settings = useSettings(serverSettings);
  const compileOnSave =
    settings.status === "ready" && settings.values.servers[language.id]?.compileOnSave === true;
  const spellcheckRef = useRef(spellcheck);
  spellcheckRef.current = spellcheck;
  // Unknown (null) until the settings load: a draft restored meanwhile must not be saved.
  const autoSave = {
    on: settings.status === "ready" ? settings.values.autoSave : null,
    delayMs: settings.status === "ready" ? settings.values.autoSaveDelayMs : AUTO_SAVE_DEFAULT_MS,
  };
  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;
  const setSavedRef = useRef(setSaved);
  setSavedRef.current = setSaved;

  const calls = {
    open: useRpc(openSession),
    send: useRpc(sendLsp),
    sendPreview: useRpc(sendPreview),
    close: useRpc(closeSession),
  };
  const callsRef = useRef(calls);
  callsRef.current = calls;
  const readFileTextRpc = useRpc(readFileText);
  const readFileTextRef = useRef(readFileTextRpc);
  readFileTextRef.current = readFileTextRpc;
  const previewCalls: PreviewCalls = {
    connectPreview: useRpc(connectPreview),
    renderMarkdown: useRpc(renderMarkdown),
    locatePdf: useRpc(locatePdf),
    pdfChanges: (input, event) => pluginClient().subscribe(pdfChanges, input, event),
    readPdf: useRpc(readPdf),
    synctexForward: useRpc(synctexForward),
    synctexInverse: useRpc(synctexInverse),
    pdfjsPart: useRpc(pdfjsPart),
    pdfjsBinary: useRpc(pdfjsBinary),
    componentChanges: (input, event) => pluginClient().subscribe(componentChanges, input, event),
  };
  const previewCallsRef = useRef(previewCalls);
  previewCallsRef.current = previewCalls;
  const spellingCalls = {
    check: useRpc(checkSpelling),
    suggest: useRpc(suggestSpelling),
    add: useRpc(addSpellingWord),
  };
  const spellingCallsRef = useRef(spellingCalls);
  spellingCallsRef.current = spellingCalls;
  const [spellingMessage, setSpellingMessage] = useState<string | null>(null);
  const [problems, setProblems] = useState<ProblemCounts>({ errors: 0, warnings: 0, infos: 0 });
  const [navigationResults, setNavigationResults] = useState<NavigationResult | null>(null);
  // Components something here needs but the host lacks, and those the user put off for this tab.
  const [neededComponents, setNeededComponents] = useState<readonly ComponentId[]>([]);
  const [deferredComponents, setDeferredComponents] = useState<readonly ComponentId[]>([]);
  const requestComponent = useCallback((id: ComponentId) => {
    setNeededComponents((ids) => (ids.includes(id) ? ids : [...ids, id]));
  }, []);
  const requestComponentRef = useRef(requestComponent);
  requestComponentRef.current = requestComponent;

  const panel = useRef<View>(null);
  const editorHost = useRef<View>(null);
  const splitHost = useRef<View>(null);
  /** The split's share while the divider is dragged; saved to the tab once released. */
  const [liveRatio, setLiveRatio] = useState<number | null>(null);
  const previewHost = useRef<View>(null);
  const editor = useRef<CodeEditor | null>(null);
  const text = useRef("");
  const unsaved = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [fileState, setFileState] = useState<FileState>("loading");
  const [fileError, setFileError] = useState<string | null>(null);
  const [editorReady, setEditorReady] = useState(false);

  const [server, setServer] = useState<ServerState>({ status: "starting" });
  const [restarts, setRestarts] = useState(0);
  const session = useRef<{
    connection: SessionConnection;
    client: LanguageClient;
    transport: LspTransport;
    fileUri: string;
  } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewRetries, setPreviewRetries] = useState(0);
  const preview = useRef<{
    instance: Preview | null;
    /** Frames that arrived before the preview was ready. */
    pending: PreviewFrame[];
  } | null>(null);
  const lastScroll = useRef(0);

  // --- The file: read once, save shortly after edits (or on Mod-S with auto-save off), follow the
  // disk while nothing is unsaved.

  /** Keeps unsaved edits with the tab, or forgets them (null). */
  const storeDraft = useCallback((draft: string | null) => {
    if (draftTimer.current !== undefined) clearTimeout(draftTimer.current);
    draftTimer.current = undefined;
    if ((savedRef.current.draft ?? null) === draft) return;
    const next = { ...savedRef.current, draft };
    // Read back before the tab state re-renders: a load right after must see it.
    savedRef.current = next;
    setSavedRef.current(next);
  }, []);

  const scheduleSave = useCallback(() => {
    if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    if (draftTimer.current !== undefined) clearTimeout(draftTimer.current);
    if (autoSaveRef.current.on === true) {
      saveTimer.current = setTimeout(() => {
        saveTimer.current = undefined;
        void saveRef.current(false);
      }, autoSaveRef.current.delayMs);
    } else {
      // Off, or not known yet: keep the edits with the tab until it is.
      draftTimer.current = setTimeout(() => storeDraft(unsaved.current), DRAFT_DELAY_MS);
    }
  }, [storeDraft]);

  /** Reads the file; `restoreDraft` brings back edits the tab kept from before. */
  const load = useCallback(
    async (restoreDraft = false) => {
      let disk: string;
      try {
        disk = await file.readText();
      } catch (cause) {
        setFileError(messageOf(cause));
        return;
      }
      const draft = restoreDraft ? (savedRef.current.draft ?? null) : null;
      if (draft !== null && draft !== disk) {
        text.current = draft;
        unsaved.current = draft;
        setModified(true);
        scheduleSave();
      } else {
        text.current = disk;
        unsaved.current = null;
        setModified(false);
        storeDraft(null);
      }
      editor.current?.setText(text.current);
      setFileError(null);
      setFileState("ready");
    },
    [file, scheduleSave, setModified, storeDraft],
  );

  const save = useCallback(
    async (force: boolean) => {
      const next = unsaved.current;
      if (next === null) return;
      try {
        await file.writeText(next, { force });
      } catch (cause) {
        if (cause instanceof PluginFileConflictError) setFileState("conflict");
        else if (cause instanceof PluginFileDeletedError) setFileState("deleted");
        else {
          setFileError(messageOf(cause));
          // Most often the app is reconnecting: auto-save tries again until it gets through.
          if (autoSaveRef.current.on === true && saveTimer.current === undefined) {
            saveTimer.current = setTimeout(() => {
              saveTimer.current = undefined;
              void saveRef.current(false);
            }, SAVE_RETRY_MS);
          }
        }
        return;
      }
      if (unsaved.current === next) {
        unsaved.current = null;
        setModified(false);
        storeDraft(null);
      }
      setFileError(null);
      setFileState("ready");
      // Servers build on save (tinymist, texlab) when told the file was saved.
      const current = session.current;
      current?.client.notify("textDocument/didSave", { textDocument: { uri: current.fileUri } });
      preview.current?.instance?.saved();
    },
    [file, setModified, storeDraft],
  );
  const saveRef = useRef(save);
  saveRef.current = save;

  const loadRef = useRef(load);
  loadRef.current = load;
  const storeDraftRef = useRef(storeDraft);
  storeDraftRef.current = storeDraft;

  // Once per file: the host re-creates `tab` (and so `load`) as it re-renders, and running this
  // again would reload the file over unsaved edits.
  useEffect(() => {
    void loadRef.current(true);
    const unwatch = file.watch((event) => {
      if (event.type === "deleted") setFileState("deleted");
      else if (unsaved.current === null) void loadRef.current();
      else setFileState("conflict");
    });
    return () => {
      unwatch();
      if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
      if (unsaved.current === null) return;
      if (autoSaveRef.current.on === true) {
        void file.writeText(unsaved.current).catch((cause) => {
          console.warn(`Unsaved edits to ${file.name} were not written: ${messageOf(cause)}`);
        });
      } else {
        // Paseo asks before closing a modified tab, and the panel cannot tell a close from other
        // unmounts: keep the edits with the tab, which a close without saving discards.
        storeDraftRef.current(unsaved.current);
      }
    };
  }, [file]);

  // Turning auto-save on, or learning that it is, saves what is pending.
  useEffect(() => {
    if (autoSave.on === true && unsaved.current !== null) scheduleSave();
  }, [autoSave.on, scheduleSave]);

  // --- The preview, inside this panel.

  /** A jump from the preview (or an inverse search) to a source location. */
  const jumpToSource = useCallback(
    (jump: SourceLocation) => {
      if (jump.path === file.path) {
        // A click in the preview asks for its source; with the preview alone, show the editor.
        if (viewMode(savedRef.current) === "preview") {
          setViewRef.current("split");
          setTimeout(() => editor.current?.reveal(jump.start, jump.end), 50);
        } else {
          editor.current?.reveal(jump.start, jump.end);
        }
        return;
      }
      toastRef.current.show(
        `That is in ${baseName(jump.path)}, line ${jump.start.line + 1}. Open it from Files.`,
      );
    },
    [file.path],
  );

  const scrollPreview = useCallback((position: CharPosition) => {
    preview.current?.instance?.reveal(position);
  }, []);

  const stopPreview = useCallback(() => {
    const task = preview.current;
    preview.current = null;
    task?.instance?.destroy();
    setPreviewLoading(false);
  }, []);

  const startPreview = useCallback(async () => {
    if (!provider || preview.current) return;
    const current = session.current;
    if (provider.needsServer && !current) return;
    const task = { instance: null as Preview | null, pending: [] as PreviewFrame[] };
    preview.current = task;
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const instance = await provider.start({
        filePath: file.path,
        text: () => text.current,
        client: current?.client ?? null,
        session: current
          ? {
              id: current.connection.sessionId,
              sendPreview: (message) => current.connection.sendPreview(message),
            }
          : null,
        calls: previewCallsRef.current,
        web,
        parent: previewHost.current,
        theme: themeRef.current,
        invert: invertRef.current,
        jump: (location) => jumpToSourceRef.current(location),
        requestComponent: (id) => requestComponentRef.current(id),
        openExternal: (url) => void openExternalUrl(url).catch(() => {}),
        notice: (message) => toastRef.current.show(message),
      });
      if (preview.current !== task) {
        instance.destroy();
        return;
      }
      task.instance = instance;
      for (const frame of task.pending) instance.deliver(frame);
      task.pending = [];
    } catch (cause) {
      if (preview.current === task) {
        preview.current = null;
        setPreviewError(messageOf(cause));
      }
    } finally {
      setPreviewLoading(false);
    }
  }, [file.path, provider, web]);

  // --- The editor, mounted once the text is known.

  useLayoutEffect(() => {
    if (fileState === "loading" || editor.current) return;
    editor.current = web.createEditor({
      parent: editorHost.current,
      language: language.id,
      extension: file.extension,
      text: text.current,
      theme: themeRef.current,
      spellcheck: spellcheckRef.current,
      spelling: {
        check: (words) => spellingCallsRef.current.check({ file: file.path, words }),
        suggest: (word) => spellingCallsRef.current.suggest({ file: file.path, word }),
        add: (word) => spellingCallsRef.current.add({ word }),
        onStatus: setSpellingMessage,
        onMissing: () => requestComponentRef.current("spelling"),
      } satisfies SpellingService,
      onChange: (next) => {
        text.current = next;
        unsaved.current = next;
        setModified(true);
        preview.current?.instance?.textChanged();
        scheduleSave();
      },
      onProblems: setProblems,
      onSave: () => {
        if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
        saveTimer.current = undefined;
        void saveRef.current(false);
      },
      onCursor: (position, pointer) => {
        if (!pointer) return;
        const now = Date.now();
        if (now - lastScroll.current < SCROLL_INTERVAL_MS) return;
        lastScroll.current = now;
        scrollPreview(position);
      },
      onNavigation: setNavigationResults,
      onNotice: (message) => toastRef.current.show(message),
      readFile: (uri) =>
        readFileTextRef
          .current({ uri })
          .then((result) => result.text)
          .catch(() => null),
    });
    setEditorReady(true);
    // Mounts once; theme changes go through setTheme below.
  }, [fileState, language.id, scheduleSave, scrollPreview, setModified, web]);

  useEffect(
    () => () => {
      editor.current?.destroy();
      editor.current = null;
    },
    [],
  );

  useEffect(() => {
    editor.current?.setTheme(theme);
    preview.current?.instance?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    preview.current?.instance?.setInvert(invert);
  }, [invert]);

  useEffect(() => {
    if (editorReady) editor.current?.setSpellcheck(spellcheck);
    if (!spellcheck) setSpellingMessage(null);
  }, [editorReady, spellcheck]);

  // Navigation results belong to one file and one server session.
  useEffect(() => {
    editor.current?.dismissNavigation();
    setNavigationResults(null);
  }, [file.path]);
  useEffect(() => {
    if (server.status === "ready") return;
    editor.current?.dismissNavigation();
    setNavigationResults(null);
  }, [server.status]);

  // Open at the line Paseo asked for, such as from an agent's file reference.
  useEffect(() => {
    if (!editorReady || params.lineStart === undefined) return;
    editor.current?.reveal({ line: Math.max(0, params.lineStart - 1), character: 0 });
  }, [editorReady, params.lineStart, revision]);

  // --- The session: the language server on the daemon host, connected to the editor.

  useEffect(() => {
    if (!editorReady) return;
    let disposed = false;
    setServer({ status: "starting" });
    void (async () => {
      const rpc = callsRef.current;
      let opened;
      try {
        opened = await rpc.open({
          language: language.id,
          file: file.path,
          root: workspaceDirRef.current ?? "",
        });
      } catch (cause) {
        if (!disposed) setServer({ status: "failed", message: messageOf(cause) });
        return;
      }
      if (disposed) {
        if (opened.ok) void rpc.close({ sessionId: opened.sessionId }).catch(() => {});
        return;
      }
      if (!opened.ok) {
        setServer({ status: opened.reason, message: opened.message });
        return;
      }
      const options = serverOptions(language, compileOnSave);
      const clientFile = {
        uri: opened.fileUri,
        languageId: languageIdFor(language, file.extension),
        plainTokenTypes: language.plainTokenTypes,
      };
      let transport: LspTransport | null = null;
      const connection = new SessionConnection(
        {
          send: (input) => callsRef.current.send(input),
          sendPreview: (input) => callsRef.current.sendPreview(input),
          close: (input) => callsRef.current.close(input),
          subscribe: (sessionId, event, closed) =>
            pluginClient().subscribe(sessionEvents, { sessionId }, event, {
              onClosed: ({ error }) => closed(error),
            }),
        },
        opened.sessionId,
        {
          lsp: (message) => transport?.receive(message),
          preview: (frame) => {
            const task = preview.current;
            if (!task) return;
            if (task.instance) task.instance.deliver(frame);
            else task.pending.push(frame);
          },
          ended: (reason) => {
            if (disposed) return;
            editor.current?.setLanguageClient(null, null);
            if (provider?.needsServer) stopPreview();
            session.current = null;
            setServer({ status: "ended", message: reason });
          },
        },
      );
      transport = new LspTransport(
        (message) => connection.sendLsp(message),
        {
          notification: (method, params) => {
            if (!provider) return false;
            const jump = provider.sourceJump(method, params);
            if (jump) {
              jumpToSourceRef.current(jump);
              return true;
            }
            return provider.swallows(method);
          },
          refreshSemanticTokens: () => editor.current?.refreshSemanticTokens(),
        },
        options,
        language.server.configSection,
      );
      const client = web.createLanguageClient({
        rootUri: opened.rootUri,
        transport,
        initializationOptions: options,
        otherFile: (uri) =>
          toastRef.current.show(
            `The definition is in ${baseName(pathFromUri(uri))}. Open it from Files.`,
          ),
      });
      session.current = { connection, client, transport, fileUri: opened.fileUri };
      editor.current?.setLanguageClient(client, clientFile);
      try {
        await client.initializing;
      } catch (cause) {
        if (!disposed) setServer({ status: "failed", message: messageOf(cause) });
        return;
      }
      if (disposed) return;
      client.notify("workspace/didChangeConfiguration", {
        settings: { [language.server.configSection]: options },
      });
      setServer({ status: "ready", version: opened.version });
    })();
    return () => {
      disposed = true;
      if (provider?.needsServer) stopPreview();
      const current = session.current;
      session.current = null;
      if (current) {
        editor.current?.setLanguageClient(null, null);
        current.client.disconnect();
        current.connection.close();
      }
    };
  }, [compileOnSave, editorReady, file.path, language, provider, restarts, stopPreview, web]);

  // --- LaTeX: the build log's errors, which texlab reports only in part (none without a line, and
  // none for a file without \documentclass), shown with the server's problems.

  useEffect(() => {
    if (language.id !== "latex" || server.status !== "ready") return;
    return pluginClient().subscribe(latexLogChanges, { file: file.path }, ({ errors }) => {
      const current = session.current;
      if (!current) return;
      current.transport.setExtraDiagnostics(
        current.fileUri,
        buildDiagnostics(errors, file.path, text.current),
      );
    });
  }, [file.path, language.id, server.status]);

  // --- Toolbar actions.

  const setView = useCallback(
    (next: ViewMode) =>
      // Drops `preview`, the setting the view mode replaced.
      setSaved({ ...savedRef.current, view: next, preview: undefined }),
    [setSaved],
  );
  const toggleInvert = useCallback(() => {
    setSaved({ ...savedRef.current, invert: !invert });
  }, [invert, setSaved]);
  const toggleSpellcheck = useCallback(() => {
    setSaved({ ...savedRef.current, spellcheck: !spellcheck });
  }, [spellcheck, setSaved]);
  const showInPreview = useCallback(() => {
    const position = editor.current?.cursor();
    if (position) scrollPreview(position);
  }, [scrollPreview]);
  const format = useCallback(() => editor.current?.format(), []);
  const jumpToNavigation = useCallback((location: NavigationLocation) => {
    if (viewMode(savedRef.current) === "preview") {
      setViewRef.current("split");
      setTimeout(
        () => editor.current?.reveal({ line: location.line, character: location.character }),
        50,
      );
    } else {
      editor.current?.reveal({ line: location.line, character: location.character });
    }
  }, []);
  const copyNavigation = useCallback(async (location: NavigationLocation) => {
    const target = `${displayPath(pathFromUri(location.uri), workspaceDirRef.current)}:${location.line + 1}`;
    try {
      await copyText(target);
      toastRef.current.show(`Copied ${target}. Open it from Files.`);
    } catch {
      toastRef.current.show(`That is in ${target}. Open it from Files.`);
    }
  }, []);
  const closeNavigation = useCallback(() => {
    editor.current?.dismissNavigation();
    setNavigationResults(null);
  }, []);
  const restart = useCallback(() => setRestarts((count) => count + 1), []);
  const reload = useCallback(() => void load(false), [load]);
  const overwrite = useCallback(() => void save(true), [save]);

  // --- Send to agent: the selection (or the cursor's line) and its problems, into the message box of
  // an agent working in this workspace.

  const agents = useWorkspaceAgents(host.id, workspaceId);
  const [pickingAgent, setPickingAgent] = useState(false);
  const sendTo = useCallback(
    async (agentId: string) => {
      setPickingAgent(false);
      const excerpt = editor.current?.excerpt();
      const [composer] = pluginClient().composers({ agentId });
      if (!excerpt) return;
      if (!composer) {
        toastRef.current.error("That agent is no longer running.");
        return;
      }
      composer.insertText(
        agentMessage({
          path: displayPath(file.path, workspaceDirRef.current),
          language: file.extension,
          excerpt,
          prompt: composer.prompt,
        }),
      );
      try {
        await composer.focus();
      } catch (cause) {
        toastRef.current.error(messageOf(cause));
      }
    },
    [file.extension, file.path],
  );
  const sendToAgent = useCallback(() => {
    if (agents.length === 0) {
      toastRef.current.show("No agent is running in this workspace. Start one, then send again.");
    } else if (agents.length === 1) {
      void sendTo(agents[0].id);
    } else {
      setPickingAgent(true);
    }
  }, [agents, sendTo]);

  const setViewRef = useRef(setView);
  setViewRef.current = setView;
  const jumpToSourceRef = useRef(jumpToSource);
  jumpToSourceRef.current = jumpToSource;

  const compileNow = useCallback(async () => {
    const current = session.current;
    const compile = language.compile;
    if (!current || !compile) return;
    // Build what is on screen: save first.
    if (unsaved.current !== null) await saveRef.current(false);
    try {
      if (compile.now.kind === "command") {
        await current.client.request("workspace/executeCommand", {
          command: compile.now.command,
          arguments: [file.path],
        });
      } else {
        const result = (await current.client.request(compile.now.method, {
          textDocument: { uri: current.fileUri },
        })) as { status?: number } | null;
        // texlab: 0 success, 1 error, 2 failure, 3 cancelled.
        if (result && typeof result.status === "number" && result.status !== 0) {
          toastRef.current.error("The build reported errors; see the problems in the editor.");
          return;
        }
      }
      toastRef.current.show("Compiled to PDF.");
      preview.current?.instance?.saved();
    } catch (cause) {
      toastRef.current.error(`Compiling failed: ${messageOf(cause)}`);
    }
  }, [file.path, language.compile]);

  const styles = useMemo(() => panelStyles(theme), [theme]);
  const ready = server.status === "ready";
  const mode: ViewMode = provider ? viewMode(saved) : "editor";
  const previewPossible = provider !== null && (!provider.needsServer || ready);
  const showPreview = previewPossible && mode !== "editor";
  const wantPreview = showPreview && editorReady;

  // The preview runs while it is shown; a server-backed one restarts with its server.
  useEffect(() => {
    if (wantPreview) void startPreview();
    else stopPreview();
  }, [previewRetries, startPreview, stopPreview, wantPreview]);
  useEffect(() => stopPreview, [stopPreview]);
  // Until the preview can show (no server yet), keep the editor rather than an empty panel.
  const showEditor = mode !== "preview" || !showPreview;
  const split = showEditor && showPreview;
  const side: DockSide = layout.compact
    ? saved.dock === "left" || saved.dock === "top"
      ? "top"
      : "bottom"
    : (saved.dock ?? "right");
  const ratio = liveRatio ?? saved.ratio ?? 0.5;
  const sideways = side === "left" || side === "right";
  const dock = (pane: "editor" | "preview", event: unknown) =>
    web.dockSplit({
      container: splitHost.current,
      event,
      pane,
      side,
      ratio,
      accent: theme.colors.accent,
      onDock: (next) => setSaved({ ...savedRef.current, dock: next }),
    });
  // The panes keep their DOM order (editor, divider, preview); the direction puts the preview first
  // on the left or top. Moving the preview's element would reload the Typst preview's iframe.
  const direction = sideways
    ? side === "left"
      ? ("row-reverse" as const)
      : ("row" as const)
    : side === "top"
      ? ("column-reverse" as const)
      : ("column" as const);
  let status: string;
  if (server.status === "starting") status = `Starting ${serverName}…`;
  else if (server.status === "ready")
    status = server.version ? `${serverName} ${server.version}` : serverName;
  else status = server.status === "missing" ? `${serverName} not found` : `${serverName} stopped`;
  if (spellcheck && spellingMessage) status = `${status} · ${spellingMessage}`;

  return (
    <View ref={panel} style={styles.panel}>
      <TooltipProvider panel={panel} theme={theme}>
        <View style={styles.toolbar} testID="editor-plus-toolbar">
          <Text style={styles.status} numberOfLines={1} testID="editor-plus-status">
            {status}
          </Text>
          <ProblemsButton
            theme={theme}
            counts={problems}
            onPress={() => editor.current?.toggleProblems()}
          />
          <View style={styles.group}>
            <IconButton
              theme={theme}
              icon="FileSearch"
              label="Find references"
              tooltip="Find references (Shift+F12)"
              disabled={!ready}
              onPress={() => editor.current?.findReferences()}
            />
            <IconButton
              theme={theme}
              icon="GitBranch"
              label="Go to implementation"
              tooltip="Go to implementation (Ctrl/Cmd+F12)"
              disabled={!ready}
              onPress={() => editor.current?.goToImplementation()}
            />
            <IconButton
              theme={theme}
              icon="WandSparkles"
              label="Format document"
              tooltip="Format document (Shift+Alt+F)"
              disabled={!ready}
              onPress={format}
            />
            <IconButton
              theme={theme}
              icon="SpellCheck"
              label={spellcheck ? "Stop checking spelling" : "Check spelling"}
              tooltip={
                spellcheck ? "Checking spelling in this file" : "Check spelling in this file"
              }
              selected={spellcheck}
              onPress={toggleSpellcheck}
            />
            <IconButton
              theme={theme}
              icon="MessageSquareShare"
              label="Send to agent"
              tooltip="Send the selection, or the cursor's line, with its problems to an agent"
              disabled={fileState === "loading"}
              onPress={sendToAgent}
            />
            {language.compile ? (
              <IconButton
                theme={theme}
                icon="Hammer"
                label="Compile PDF"
                tooltip={compileOnSave ? "Compile to PDF (also on every save)" : "Compile to PDF"}
                disabled={!ready}
                onPress={() => void compileNow()}
              />
            ) : null}
            {provider ? (
              <>
                <IconButton
                  theme={theme}
                  icon="LocateFixed"
                  label="Show in preview"
                  tooltip="Show the cursor's position in the preview"
                  disabled={!showPreview}
                  onPress={showInPreview}
                />
                <IconButton
                  theme={theme}
                  icon="Contrast"
                  label={invert ? "Show original preview colors" : "Invert preview colors"}
                  selected={invert}
                  disabled={!showPreview}
                  onPress={toggleInvert}
                />
                <View style={styles.segment} testID="editor-plus-view-mode">
                  <IconButton
                    theme={theme}
                    icon="Code"
                    label="Editor only"
                    selected={mode === "editor"}
                    onPress={() => setView("editor")}
                  />
                  <IconButton
                    theme={theme}
                    icon={layout.compact ? "Rows2" : "Columns2"}
                    label="Side by side"
                    tooltip={layout.compact ? "Editor and preview" : "Side by side"}
                    selected={mode === "split"}
                    disabled={!previewPossible}
                    onPress={() => setView("split")}
                  />
                  <IconButton
                    theme={theme}
                    icon="Eye"
                    label="Preview only"
                    selected={mode === "preview"}
                    disabled={!previewPossible}
                    onPress={() => setView("preview")}
                  />
                </View>
              </>
            ) : null}
          </View>
        </View>
      </TooltipProvider>
      <AgentPicker
        open={pickingAgent}
        agents={agents}
        theme={theme}
        onPick={(agentId) => void sendTo(agentId)}
        onClose={() => setPickingAgent(false)}
      />
      {fileState === "conflict" ? (
        <Banner theme={theme} testID="editor-plus-conflict" text="The file changed on disk.">
          <TextButton theme={theme} label="Reload" onPress={reload} />
          <TextButton theme={theme} label="Overwrite" onPress={overwrite} />
        </Banner>
      ) : null}
      {fileState === "deleted" ? (
        <Banner theme={theme} text="The file was deleted. Edits are kept here." />
      ) : null}
      {fileError ? <Banner theme={theme} danger text={fileError} /> : null}
      {server.status === "missing" ? (
        <MissingServer
          language={language}
          theme={theme}
          message={server.message}
          onInstalled={restart}
          onSettings={openSettings}
          onRetry={restart}
        />
      ) : null}
      {neededComponents
        .filter((id) => !deferredComponents.includes(id) && (id !== "spelling" || spellcheck))
        .map((id) => (
          <MissingComponent
            key={id}
            id={id}
            theme={theme}
            onReady={() => setNeededComponents((ids) => ids.filter((other) => other !== id))}
            onDefer={() => setDeferredComponents((ids) => [...ids, id])}
          />
        ))}
      {server.status === "failed" || server.status === "ended" ? (
        <Banner theme={theme} danger text={server.message} testID="editor-plus-server-error">
          <TextButton
            theme={theme}
            label={server.status === "ended" ? "Restart" : "Retry"}
            onPress={restart}
          />
        </Banner>
      ) : null}
      {navigationResults ? (
        <NavigationResults
          theme={theme}
          results={navigationResults}
          workspaceDir={workspaceDir}
          onJump={jumpToNavigation}
          onCopy={(location) => void copyNavigation(location)}
          onClose={closeNavigation}
        />
      ) : null}
      <View ref={splitHost} style={[styles.body, { flexDirection: direction }]}>
        <View
          style={[
            styles.pane,
            { flexGrow: split ? 1 - ratio : 1 },
            showEditor ? null : styles.hidden,
          ]}
        >
          {split ? (
            <PaneGrip theme={theme} pane="editor" onDock={(event) => dock("editor", event)} />
          ) : null}
          <View ref={editorHost} style={styles.fill} testID="editor-plus-editor" />
          {fileState === "loading" && !fileError ? <Loading /> : null}
        </View>
        {split ? (
          <SplitDivider
            theme={theme}
            sideways={sideways}
            onResize={(event) =>
              web.resizeSplit({
                container: splitHost.current,
                event,
                side,
                ratio,
                onRatio: setLiveRatio,
                onEnd: (next) => {
                  setLiveRatio(null);
                  setSaved({ ...savedRef.current, ratio: next });
                },
              })
            }
          />
        ) : null}
        {showPreview ? (
          <View style={[styles.pane, { flexGrow: split ? ratio : 1 }]}>
            {split ? (
              <PaneGrip theme={theme} pane="preview" onDock={(event) => dock("preview", event)} />
            ) : null}
            <View ref={previewHost} style={styles.fill} testID="editor-plus-preview" />
            {previewLoading ? (
              <View style={styles.overlay}>
                <Loading />
              </View>
            ) : null}
            {previewError ? (
              <View style={styles.overlay}>
                <Text style={styles.error}>{previewError}</Text>
                <TextButton
                  theme={theme}
                  label="Retry"
                  onPress={() => setPreviewRetries((count) => count + 1)}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The language server is not on this host. Offer to install it (after confirming what is
 * downloaded), show progress, and start it when the install finishes.
 */
function MissingServer({
  language,
  theme,
  message,
  onInstalled,
  onSettings,
  onRetry,
}: {
  language: LanguageProfile;
  theme: PluginTheme;
  message: string;
  onInstalled(): void;
  onSettings(): void;
  onRetry(): void;
}) {
  const { status, error, install } = useServerStatus(language.id);
  const [confirming, setConfirming] = useState(false);
  const busy = installing(status);
  const phase = status?.job?.phase;
  const onInstalledRef = useRef(onInstalled);
  onInstalledRef.current = onInstalled;
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && phase === "done") onInstalledRef.current();
    wasBusy.current = busy;
  }, [busy, phase]);
  const offer = status?.install ?? null;
  // The server's own reason, such as a configured path that is not executable, until an install
  // runs.
  let text = message;
  if (busy || phase === "failed") text = progressText(status!);
  else if (error) text = error;
  return (
    <>
      <Banner
        theme={theme}
        danger={phase === "failed" || !!error}
        text={text}
        testID="editor-plus-server-error"
      >
        {offer && !busy ? (
          <TextButton theme={theme} label="Install…" onPress={() => setConfirming(true)} />
        ) : null}
        <TextButton theme={theme} label="Settings" onPress={onSettings} />
        {!busy ? <TextButton theme={theme} label="Retry" onPress={onRetry} /> : null}
      </Banner>
      <InstallConfirm
        details={offer}
        open={confirming}
        theme={theme}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void install();
        }}
      />
    </>
  );
}

/** A component (PDF.js, cspell) something in the tab needs: offered for install, with consent. */
function MissingComponent({
  id,
  theme,
  onReady,
  onDefer,
}: {
  id: ComponentId;
  theme: PluginTheme;
  onReady(): void;
  onDefer(): void;
}) {
  const { status, error, install } = useComponent(id);
  const [confirming, setConfirming] = useState(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  useEffect(() => {
    if (status?.state === "ready") onReadyRef.current();
  }, [status?.state]);
  if (!status || status.state === "ready") return null;
  const info = COMPONENTS[id];
  const downloading = status.state === "installing";
  const failed = status.state === "failed" || !!error;
  const text = downloading
    ? `Downloading ${info.name} ${info.version}…`
    : failed
      ? `Could not download ${info.name}: ${error ?? status.error ?? "unknown error"}`
      : `${info.neededBy} needs ${info.name} ${info.version}, downloaded from npm (about ${formatSize(info.installedSize)} installed).`;
  return (
    <>
      <Banner theme={theme} danger={failed} text={text} testID={`editor-plus-component-${id}`}>
        {!downloading ? (
          <TextButton theme={theme} label="Install…" onPress={() => setConfirming(true)} />
        ) : null}
        {!downloading ? <TextButton theme={theme} label="Not now" onPress={onDefer} /> : null}
      </Banner>
      <InstallConfirm
        details={componentDetails(id, status.destination)}
        description={componentDescription(id)}
        approximateSize
        open={confirming}
        theme={theme}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void install();
        }}
      />
    </>
  );
}

/** The language server's errors and warnings: opens the list of them. Hidden when there are none. */
function ProblemsButton({
  theme,
  counts,
  onPress,
}: {
  theme: PluginTheme;
  counts: ProblemCounts;
  onPress(): void;
}) {
  const total = counts.errors + counts.warnings + counts.infos;
  const label = [
    counts.errors ? `${counts.errors} ${counts.errors === 1 ? "error" : "errors"}` : null,
    counts.warnings ? `${counts.warnings} ${counts.warnings === 1 ? "warning" : "warnings"}` : null,
    counts.infos ? `${counts.infos} ${counts.infos === 1 ? "note" : "notes"}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const hover = useTooltip({ text: `${label} · show the list (F8 for the next one)` });
  if (total === 0) return null;
  const item = (icon: string, color: string, count: number) =>
    count > 0 ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
        <Icon name={icon} size={13} color={color} />
        <Text style={{ fontSize: 12, color: theme.colors.foreground }}>{count}</Text>
      </View>
    ) : null;
  return (
    <View ref={hover.ref} onPointerEnter={hover.onHoverIn} onPointerLeave={hover.onHoverOut}>
      <Pressable
        testID="editor-plus-problems"
        accessibilityRole="button"
        accessibilityLabel={`Problems: ${label}`}
        onPressIn={hover.onPressIn}
        onPress={onPress}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 8,
          paddingVertical: 4,
          marginRight: 6,
          borderRadius: 6,
          backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
        })}
      >
        {item("CircleX", theme.colors.statusDanger, counts.errors)}
        {item("TriangleAlert", theme.colors.statusWarning, counts.warnings)}
        {item("Info", theme.colors.foregroundMuted, counts.infos)}
      </Pressable>
    </View>
  );
}

interface IconButtonProps {
  theme: PluginTheme;
  icon: string;
  label: string;
  tooltip?: string;
  disabled?: boolean;
  selected?: boolean;
  onPress(): void;
}

function IconButton({ theme, icon, label, tooltip, disabled, selected, onPress }: IconButtonProps) {
  const hover = useTooltip({ text: tooltip ?? label });
  // The tooltip listens on a wrapper: a disabled Pressable reports no hover.
  return (
    <View ref={hover.ref} onPointerEnter={hover.onHoverIn} onPointerLeave={hover.onHoverOut}>
      <Pressable
        onPressIn={hover.onPressIn}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !!disabled, selected: !!selected }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
          padding: 6,
          borderRadius: 6,
          opacity: disabled ? 0.4 : 1,
          backgroundColor: selected || pressed || hovered ? theme.colors.surface2 : "transparent",
        })}
      >
        <Icon name={icon} size={16} color={theme.colors.foreground} />
      </Pressable>
    </View>
  );
}

/** React Native Web passes any CSS cursor through; React Native's types know only two. */
const cursor = (value: "col-resize" | "row-resize" | "grab") =>
  value as unknown as ViewStyle["cursor"];

/** The line between the editor and the preview: drag to resize, double-click for half and half. */
function SplitDivider({
  theme,
  sideways,
  onResize,
}: {
  theme: PluginTheme;
  sideways: boolean;
  onResize(event: unknown): void;
}) {
  const hover = useTooltip({ text: "Drag to resize · double-click for half and half" });
  return (
    <View
      ref={hover.ref}
      testID="editor-plus-divider"
      accessibilityLabel="Resize the preview"
      onPointerEnter={hover.onHoverIn}
      onPointerLeave={hover.onHoverOut}
      onPointerDown={(event) => {
        hover.onPressIn();
        if (event.nativeEvent.button === 0) onResize(event.nativeEvent);
      }}
      style={{
        flexShrink: 0,
        zIndex: 2,
        ...(sideways
          ? { width: 7, marginHorizontal: -3, cursor: cursor("col-resize") }
          : { height: 7, marginVertical: -3, cursor: cursor("row-resize") }),
      }}
    >
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          backgroundColor: theme.colors.border,
          ...(sideways
            ? { top: 0, bottom: 0, left: 3, width: 1 }
            : { left: 0, right: 0, top: 3, height: 1 }),
        }}
      />
    </View>
  );
}

/** A bar at the top of a pane in the split: drag it to dock the pane on another side. */
function PaneGrip({
  theme,
  pane,
  onDock,
}: {
  theme: PluginTheme;
  pane: "editor" | "preview";
  onDock(event: unknown): void;
}) {
  const hover = useTooltip({ text: `Drag to move the ${pane}` });
  return (
    <View
      ref={hover.ref}
      testID={`editor-plus-grip-${pane}`}
      accessibilityLabel={`Move the ${pane}`}
      onPointerEnter={hover.onHoverIn}
      onPointerLeave={hover.onHoverOut}
      onPointerDown={(event) => {
        hover.onPressIn();
        if (event.nativeEvent.button === 0) onDock(event.nativeEvent);
      }}
      style={{
        height: 14,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: theme.colors.surface1,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        cursor: cursor("grab"),
      }}
    >
      <Icon name="GripHorizontal" size={12} color={theme.colors.foregroundMuted} />
    </View>
  );
}

function TextButton({
  theme,
  label,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  onPress(): void;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ paddingHorizontal: 4 }}>
      <Text style={{ color: theme.colors.accent, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

function Banner({
  theme,
  text,
  danger,
  testID,
  children,
}: {
  theme: PluginTheme;
  text: string;
  danger?: boolean;
  testID?: string;
  children?: ReactNode;
}) {
  return (
    <View
      testID={testID}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 12,
        paddingVertical: 6,
        backgroundColor: theme.colors.surface1,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <Text
        style={{
          flex: 1,
          fontSize: 13,
          color: danger ? theme.colors.statusDanger : theme.colors.foreground,
        }}
      >
        {text}
      </Text>
      {children}
    </View>
  );
}

/** References or implementations across files, from the language server. */
function NavigationResults({
  theme,
  results,
  workspaceDir,
  onJump,
  onCopy,
  onClose,
}: {
  theme: PluginTheme;
  results: NavigationResult;
  workspaceDir: string | null;
  onJump(location: NavigationLocation): void;
  onCopy(location: NavigationLocation): void;
  onClose(): void;
}) {
  const title = results.kind === "references" ? "References" : "Implementations";
  const pendingTitle =
    results.kind === "references" ? "Finding references" : "Finding implementations";
  return (
    <View
      testID="editor-plus-navigation"
      style={{
        backgroundColor: theme.colors.surface1,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 10,
          paddingVertical: 4,
          gap: 8,
        }}
      >
        <Text style={{ flex: 1, fontSize: 12, fontWeight: "600", color: theme.colors.foreground }}>
          {results.pending ? `${pendingTitle}…` : `${title} (${results.locations.length})`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Close ${title.toLowerCase()}`}
          onPress={onClose}
          style={({ pressed }) => ({
            padding: 4,
            borderRadius: 4,
            backgroundColor: pressed ? theme.colors.surface2 : "transparent",
          })}
        >
          <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      {results.pending ? null : (
        <ScrollView style={{ maxHeight: 180 }} contentContainerStyle={{ paddingBottom: 4 }}>
          {results.locations.map((location, index) => {
            const path = displayPath(pathFromUri(location.uri), workspaceDir);
            const firstInFile = index === 0 || results.locations[index - 1].uri !== location.uri;
            const target = `${path}:${location.line + 1}`;
            return (
              <View key={`${location.uri}:${location.line}:${location.character}:${index}`}>
                {firstInFile ? (
                  <Text
                    selectable
                    style={{
                      paddingHorizontal: 10,
                      paddingTop: 4,
                      fontSize: 11,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {path}
                  </Text>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    location.current
                      ? `Go to line ${location.line + 1}`
                      : `Copy ${target} to the clipboard`
                  }
                  onPress={() => (location.current ? onJump(location) : onCopy(location))}
                  style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 2,
                    backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
                  })}
                >
                  <Text
                    style={{
                      minWidth: 42,
                      textAlign: "right",
                      fontSize: 12,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {location.line + 1}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{ flex: 1, fontSize: 12, color: theme.colors.foreground }}
                  >
                    {location.preview ?? ""}
                  </Text>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

function panelStyles(theme: PluginTheme) {
  return {
    panel: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
    toolbar: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    status: { flex: 1, fontSize: 12, color: theme.colors.foregroundMuted },
    group: { flexDirection: "row" as const, alignItems: "center" as const, gap: 2 },
    body: { flex: 1, minHeight: 0 },
    // Longhands only: the split sets flexGrow, and React clearing a longhand that overrode the
    // `flex` shorthand leaves no grow at all, so a pane shown alone shrank to its content.
    pane: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, minHeight: 0 },
    // The editor stays mounted while hidden: its language server session and text live on.
    hidden: { display: "none" as const },
    segment: {
      flexDirection: "row" as const,
      gap: 2,
      paddingLeft: 6,
      marginLeft: 4,
      borderLeftWidth: 1,
      borderLeftColor: theme.colors.border,
    },
    fill: { flex: 1, minHeight: 0 },
    overlay: {
      position: "absolute" as const,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: 8,
      padding: 16,
      backgroundColor: theme.colors.surface1,
    },
    error: { color: theme.colors.statusDanger, fontSize: 13, textAlign: "center" as const },
  };
}
