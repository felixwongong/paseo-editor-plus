# Editor Plus for Paseo

A [Paseo](https://paseo.sh) plugin that opens files in the file tab with a CodeMirror editor backed
by a language server on the daemon host, with a live preview beside it where the language has one:

- completion, hover documentation, signature help, diagnostics (underlined, marked in the gutter,
  counted in the toolbar, and listed in a problems panel), formatting, rename, go to definition,
  go to implementation (Ctrl/Cmd+F12), and find references (Shift+F12);
- find references and go to implementation list every file the server reports, with each result's
  line number and code. Results in the open file jump there when clicked; results in another file
  copy `path:line` and say to open it from Files;
- highlighting in two layers: a grammar in the app that colours as you type, and the server's
  semantic tokens over it;
- live previews, updated before saving and shown beside the editor, alone, or not at all; drag
  the divider to resize the split, or the grip bar at the top of either pane to put that pane on
  the left, right, top, or bottom (kept per tab); clicking the preview moves the cursor to the source (bringing the editor
  back if it was hidden), and clicking the source shows its place in the preview:
  - Typst: tinymist's own preview;
  - Markdown: rendered on the daemon host, as slides when the file is a
    [Marp](https://marp.app) deck (`marp: true` in its front matter);
  - LaTeX: the built PDF, linked to the source with SyncTeX (Ctrl/Cmd-click or double-click the
    PDF to go to the source);
- for Typst and LaTeX, a PDF built on every save when switched on in the settings, or with the
  toolbar's **Compile PDF**;
- spellchecking with [cspell](https://cspell.org), the engine of VS Code's Code Spell Checker, of
  prose only: text and comments in Typst, LaTeX, and Markdown (on by default), comments in code
  (off by default), switched per file from the toolbar; right-click or Alt+Enter on an underlined
  word for suggestions and **Add to dictionary**;
- **Send to agent** in the toolbar: the selection, or the cursor's line, goes into the message box
  of an agent in the workspace as `path:lines`, the code, and the problems the editor shows there
  (a failed LaTeX build's errors included); with several agents you pick one;
- language servers found on the daemon host, or installed by the plugin when you ask, pinned and
  verified.

| Language              | Extensions                                                    | Server                                                                                                                     | Installs from           |
| --------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Typst                 | `typ`                                                         | [tinymist](https://github.com/Myriad-Dreamin/tinymist)                                                                     | GitHub release          |
| Python                | `py`, `pyi`                                                   | [basedpyright](https://docs.basedpyright.com)                                                                              | npm                     |
| Rust                  | `rs`                                                          | [rust-analyzer](https://rust-analyzer.github.io)                                                                           | GitHub release          |
| Go                    | `go`                                                          | [gopls](https://go.dev/gopls)                                                                                              | `go install` (needs Go) |
| C/C++ and CUDA        | `c`, `h`, `cc`, `cpp`, `cxx`, `hh`, `hpp`, `hxx`, `cu`, `cuh` | [clangd](https://clangd.llvm.org)                                                                                          | GitHub release          |
| C#                    | `cs`, `csx`                                                   | [csharp-ls](https://github.com/razzmatazz/csharp-language-server)                                                          | NuGet (needs .NET SDK)  |
| JavaScript/TypeScript | `js`, `mjs`, `cjs`, `jsx`, `ts`, `mts`, `cts`, `tsx`          | [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server) with TypeScript 5.9 | npm                     |
| LaTeX                 | `tex`, `sty`, `cls`, `ltx`, `bib`                             | [texlab](https://github.com/latex-lsp/texlab)                                                                              | GitHub release          |
| Markdown              | `md`, `markdown`                                              | [marksman](https://github.com/artempyanykh/marksman)                                                                       | GitHub release          |
| JSON, CSS, HTML       | `json`, `jsonc`; `css`, `scss`, `less`; `html`, `htm`         | [vscode-langservers-extracted](https://github.com/hrsh7th/vscode-langservers-extracted)                                    | npm                     |

See [OVERVIEW.md](OVERVIEW.md) for what it does from a user's point of view.

Requires Paseo 0.16.0 or later on both the app and the daemon (for plugin subscriptions and raw
bytes). On older Paseo, install 0.1.3: `paseo plugin add github:bendavid/paseo-editor-plus --ref
v0.1.3`. Runs in the desktop app and the web app. On iOS and Android it
registers no file panels, so Paseo's own panels open these files without asking; its settings
screen works there too.

## Install

From a checkout:

```sh
npm install
paseo plugin install "$PWD"
```

From Git (Paseo runs the `build` step in paseo-plugin.json on the daemon host, which needs `npm` on
its PATH):

```sh
paseo plugin add git:bendavid/paseo-editor-plus
```

Open a file of a supported type from Files. Paseo asks how to open each extension the first time;
choose the language's panel (such as **Python**). Markdown and HTML also have Paseo's own panels,
and Paseo opens files reached from an agent's link or a search result in its own panel.

## Language servers

The plugin looks for each server in this order: the path set in **Settings › Plugins ›
Editor Plus › Language servers**, a copy the plugin installed, the daemon's `PATH`, your login
shell's `PATH`, and common install directories.

When none is found, the editor offers **Install…**. A confirmation shows the version, where it is
downloaded from, its size and license, and where it goes; nothing downloads before you confirm.
Installs go to `$PASEO_HOME/plugin-data/editor-plus/servers/<server>/<version>/` on the daemon
host (`~/.paseo/…` by default), the folder other Paseo plugins use for their data, with a record in
`installed.json`. Each daemon home and each host has its own copies.

CUDA files use clangd, which needs the CUDA toolkit on the daemon host (or `--cuda-path` in the
project's compile flags). A `.cuh` header outside a `compile_commands.json` project fails with
"expected exactly one compiler job"; a `.clangd` file in the project fixes that:

```yaml
If:
  PathMatch: .*\.cuh
CompileFlags:
  Add: [-xcuda, --cuda-host-only]
```

- **GitHub releases** are pinned per platform with the SHA-256 GitHub records for each asset
  (`shared/server-releases.ts`, written by `scripts/update-servers.mjs`), checked after download.
  `.tar.gz` archives unpack with `tar`; `.zip` archives with the plugin's own extractor.
- **npm servers** install from the manifest and lockfile in `server/npm/<server>/` with
  `npm ci --omit=dev --ignore-scripts`, and run on the Node.js that runs the plugin (in the desktop
  app, Electron's), so they need no `node` on PATH.
- **gopls** installs with `go install golang.org/x/tools/gopls@v<version>`, which checks Go's
  checksum database.
- **csharp-ls** is a .NET tool installed from NuGet with `dotnet tool install`, which needs the
  .NET SDK on the daemon host. csharp-ls loads a `.csproj` or `.sln` from the workspace; a `.cs` or
  `.csx` file outside a project does not get language features from it.

Settings show the server in use for each language and offer the plugin's own pinned copy even when
another is found (the plugin's copy is then used instead); the editor asks only when none is found.
They update and remove the plugin's copies. Removing the plugin does not delete them (Paseo gives plugins no uninstall hook); use
**Remove** first, or delete `plugin-data/editor-plus`.

## Downloads

PDF.js (for the LaTeX preview) and cspell with its dictionaries (for spelling) are installed when
you confirm, into `$PASEO_HOME/plugin-data/editor-plus/components/<id>/<version>/`.
Paseo runs a plugin's server code without a way to find the plugin's own folder
([#6257](https://github.com/getpaseo/paseo/issues/6257)), so the server can read files only from
where it can name them. Each installs with `npm ci --omit=dev --omit=optional --ignore-scripts` from
the lockfile in `server/npm/<id>/`, so it needs npm on the daemon host. The server never installs
one on its own: when the LaTeX preview or the spellchecker finds one missing, the editor shows a
banner, and **Install…** opens the same confirmation as for language servers (source, size,
license, destination). The **Downloads** tab of the plugin's settings lists, installs, and removes them.

Words added from the editor go to `plugin-data/editor-plus/spelling/words.txt`. cspell also reads
the workspace's `cspell.json`, `.cspell.json`, `cspell.config.yaml`, and the like, nearest the
file, so a project's word list applies as it does in VS Code.

## How it works

- **One language server per tab.** Opening a tab starts the language's server on the daemon host,
  in the workspace directory, through the plugin's server code. Closing the tab stops it; a
  session whose subscription is gone for 60 seconds (closed window, lost connection) is stopped.
- **The language client runs in the app.** The editor uses
  [`@codemirror/lsp-client`](https://github.com/codemirror/lsp-client). Messages to the server go
  out as plugin calls, one at a time so they arrive in order. Everything the session sends back
  (the server's messages, the preview's, and why it ended) arrives on one plugin subscription
  (`editorplus.session.events`), as it happens. Paseo subscribes again after the app reconnects;
  the daemon keeps the session's output queued while no subscription is attached, and the new one
  takes the queue over. Paseo does not replay events, so a message in flight when the connection
  drops is lost; restart the server from the banner if the editor stops answering.
- **Highlighting in two layers.** A grammar in the app colours every keystroke: CodeMirror's
  official Lezer grammars, [codemirror-lang-typst](https://github.com/kxxt/codemirror-lang-typst)
  for Typst, and the legacy stex mode for LaTeX. The server's semantic tokens arrive a round trip
  later and draw over it with the same palette; `@codemirror/lsp-client` has no semantic tokens, so
  `client/web/semantic-tokens.ts` requests full and delta tokens, maps them through edits made
  while the request was out, and leaves comments (and, for Typst, plain text) to the grammar.
- **Previews run in the panel, without opening a port.** Each kind is a provider in
  `client/previews/`; all of them reach the daemon host only through plugin calls, so they work
  over SSH, the relay, or a LAN.
  - **Typst:** tinymist serves its preview page and a WebSocket on `127.0.0.1`. The plugin server
    fetches the page and holds the WebSocket; the panel writes the page into an iframe and replaces
    its `WebSocket` with one that travels through the session: the page's messages go out as plugin
    calls, and the server's come back on the session's subscription, binary frames as raw bytes
    (no base64). The server only connects to ports the session's language server announced.
  - **Markdown:** the plugin server renders the editor's text with markdown-it, or Marp for a
    deck, with raw HTML off, local images inlined, and `data-source-line` on block elements. The
    panel shows it in a shadow root (after removing anything executable) and uses the line marks
    to scroll with the editor and to jump back.
  - **LaTeX:** the panel shows the PDF beside the root document (`% !TEX root = …` names it for
    an included file) with PDF.js, which the plugin server serves from its download (the app has
    no URL for it). The plugin server watches the PDF's folder and tells the panel when a build
    rewrites it (`server/watch.ts`, with a check every 5 seconds for file systems whose folder
    watches miss changes); the panel reads it as raw bytes in 8 MB chunks and swaps it in keeping
    the reader's place. `synctex view` and `synctex edit` on the
    daemon host map lines to PDF boxes and back.
- **Building PDFs.** Compile to PDF on save sets tinymist's `exportPdf` to `onSave`, and texlab's
  `build.onSave` with latexmk (`-pdf -interaction=nonstopmode -synctex=1`). The editor tells the
  server when it saves (`textDocument/didSave`), and sends settings both ways servers read them:
  in answer to `workspace/configuration` and with `workspace/didChangeConfiguration`. **Compile
  PDF** runs `tinymist.exportPdf` or texlab's `textDocument/build`.
- **LaTeX build errors come from the log too.** texlab reports a build's errors only when they
  have a line and only for documents with `\documentclass`, so a file that ends inside an argument,
  or a bare file, failed silently. `server/latex.ts` parses the root's log (following the files TeX
  opens to attribute each error) whenever the log changes and pushes the errors to the LaTeX tab,
  and the transport merges them into the server's diagnostics, skipping ones texlab already
  reports.
- **Send to agent uses Paseo's composer API.** `client/agent-picker.tsx` lists the workspace's
  agents on the panel's host (`useAgents`), and `client/agent-message.ts` builds the text. The
  panel inserts it with `composers({ agentId })` and focuses that composer, which opens the
  agent's tab. Only text goes in: plugin attachments carry text, not files.
- **Spelling is checked by cspell on the daemon host, not by the browser.** The browser's
  spellchecker drops its marks whenever the editor redraws a span, which language-server
  highlighting and diagnostics do all the time, and checks again only where you type.
  `client/web/spelling.ts` finds the prose from the grammar's tree: Typst keeps its `Text` nodes,
  Markdown and LaTeX keep what the grammar doesn't highlight as code, and code keeps comments.
  stex reads the arguments of commands such as `\input` and `\label` as text, so the LaTeX
  profile lists them. `client/web/spellchecker.ts` sends the visible words cspell hasn't seen
  (each word once per editor) and underlines what it flags; cspell picks dictionaries by the
  file's language and splits compounds such as `usageSumary`. Alt+Enter because Paseo takes
  Ctrl+. for the sidebar.
- **The split is the panel's own.** Plugins cannot split Paseo's panes or open a panel for a file
  ([#6287](https://github.com/getpaseo/paseo/discussions/6287)), so the editor and preview share
  one tab. `client/web/split.ts` handles the divider and the grips: a shield covers the page while
  dragging, so the Typst preview's iframe cannot swallow the pointer, and the panes keep their DOM
  order (the flex direction reverses for left and top), since moving an iframe reloads it.
  Tooltips are mounted in `document.body`: React Native Web makes every View a stacking context, so
  a popup inside the editor's pane was drawn under the preview.
- **Edits reach the server before saving.** The editor sends changes 120 ms after typing; a preview
  recompiles from them. A change on disk while edits are unsaved offers Reload or Overwrite.
- **Saving.** By default a file is saved 800 ms after the last edit, as Paseo's own editor does;
  The **Editor** tab of the plugin's settings turns that off or sets the delay. Ctrl/Cmd+S saves at any time. With
  auto-save off, unsaved edits are kept in the tab's state (`draft`): Paseo asks before closing a
  modified tab but the panel cannot tell that close from other unmounts, so writing on unmount
  would save edits you chose to discard. The draft survives unmounting and app reloads and goes
  with the tab. The panel loads its file once per mount; the host re-creates `tab` as it
  re-renders, and loading again would replace unsaved edits.

## Adding a language

1. Add a profile to `shared/languages.ts`: extensions and their LSP language ids, the server's
   binary, arguments, settings, and which semantic token types to leave to the grammar.
2. Add its grammar to `client/web/languages/`. Without one, the editor shows plain text and relies
   on semantic tokens.
3. To offer an install, add the server to `scripts/update-servers.mjs` (GitHub release) and run it,
   or to `shared/servers.ts` with a lockfile in `server/npm/<server>/` (npm) or a Go module.
4. For a preview, add a provider to `client/previews/`: start it, show the cursor's place, follow
   edits or saves, and report jumps back to the source. A preview served on a port also needs
   `server/previews/` to recognise the port it announces.
5. For building a PDF, add `compile` to the profile: the server settings for building on save, and
   the command or request that builds now.
6. Set `spellcheck` in the profile (whether files start with spelling checked) and `spelling` in its grammar entry:
   which parts of the file are prose.

## Limits

- Not available in the iOS and Android apps: plugins there cannot run a DOM editor or a web page
  ([#5834](https://github.com/getpaseo/paseo/discussions/5834)).
- Go to definition and preview clicks that land in another file show a message instead of opening
  it: plugins cannot open a file tab at a line
  ([#7585](https://github.com/getpaseo/paseo/discussions/7585)). Find references and go to
  implementation show results from every file, but clicking a result in another file copies
  `path:line` instead of opening that file.
- The client bundle is about 2 MB: Paseo does not minify plugin bundles, and the native apps load
  (but never run) the editor and its grammars. Loading them from the plugin server on web only
  would shrink it.
- tinymist's preview protocol is internal to tinymist; tested with tinymist 0.15.10. The Typst
  preview treats the open file as the document entry.
- Building LaTeX needs latexmk and a TeX distribution on the daemon host, and SyncTeX linking needs
  its `synctex` tool. The PDF is expected beside the root document.
- Spelling uses cspell's bundled dictionaries: English (US and GB) and its technical word lists.
  Only the visible part of a file is checked, and there is no list of all mistakes. LaTeX
  arguments of commands not in the profile's list are checked as text.
- The first LaTeX preview and the first spellcheck on a host need network access and npm there.
- The Markdown preview is read-only (no rich editing), and Marp decks show as a scrolling list of
  slides, without presenter mode.

## Develop

```sh
npm install
npm run typecheck
npm test                                   # the session test runs when tinymist is on PATH
EDITOR_PLUS_NETWORK_TESTS=1 npx vitest run test/installer.network.test.ts test/servers.network.test.ts test/components.network.test.ts
npm run format                             # Prettier
node scripts/update-servers.mjs            # after changing a pinned release
paseo plugin install "$PWD"
paseo plugin reload editor-plus            # after changes
```

The network tests download every server (several hundred megabytes) and both components into a
temporary `PASEO_HOME`, and check each works the way the plugin uses it. The other tests use
`pdfjs-dist` and `cspell-lib` from the dev dependencies in place of the downloads.

`test/plugin-build.test.ts` repeats the dependency walk Paseo's plugin compiler does over type
declarations, which fails on `declare module` names and outdated paths inside dependencies'
declarations; `paths` in tsconfig.json maps the ones Marp brings in.

The PDF viewer uses its own PDF.js types (`client/web/pdf/pdfjs-types.ts`): Paseo checks every type
import against the plugin's installed packages, and `pdfjs-dist` is only a dev dependency.
`pdfjs-types.check.ts`, which nothing imports, fails the typecheck when they drift from PDF.js.

`client/web/` is the only code that touches the DOM; it is type-checked with `tsconfig.web.json`,
and the panel reaches it through `client/web-contract.ts`. The rest of the client is type-checked
without the DOM library and must stay safe to evaluate in the native apps. `test/bundle.test.ts`
compiles the client with Paseo's compiler options, rejects `import()` syntax (Hermes cannot parse
it), and evaluates the bundle without a DOM. Server code is type-checked with
`tsconfig.server.json`.

## Credits

- The language servers listed above, run as separate programs and never bundled.
- [tinymist](https://github.com/Myriad-Dreamin/tinymist) by Myriad-Dreamin and contributors for
  Typst's language server and preview; its VS Code extension showed how to drive the preview.
- [CodeMirror](https://codemirror.net), its language packages, and
  [`@codemirror/lsp-client`](https://github.com/codemirror/lsp-client) by Marijn Haverbeke and
  contributors; [codemirror-lang-typst](https://github.com/kxxt/codemirror-lang-typst) by kxxt;
  [PDF.js](https://github.com/mozilla/pdf.js) by Mozilla; [cspell](https://cspell.org) by Street
  Side Software and contributors; [Marp](https://marp.app) and
  [markdown-it](https://github.com/markdown-it/markdown-it). See
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- The semantic tokens layer follows the approach of
  [Ahdeyyy/typwriter](https://github.com/Ahdeyyy/typwriter)'s `semantic-tokens.ts` (MIT).
- Paseo's [`markdown-panel`](https://github.com/getpaseo/paseo/tree/main/plugin-examples/markdown-panel)
  example is the starting point for the editor panel's load, save, and conflict handling.

## License

MIT. See [LICENSE](LICENSE).
