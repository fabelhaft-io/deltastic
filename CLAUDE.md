# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this project is

`deltastic` is an open-source, **browser-only** diff tool for **text, CSV / TSV, JSON, JSON5, XML and Excel (`.xlsx`)**
files. Instead of only comparing lines, it parses both files into a common structure, normalizes them and reports
changes by path / key / cell. Anyone can clone and run it locally; a hosted version is the same static build.

**Current state: M0 (scaffolding).** The app runs end to end - two files in, a fresh worker per comparison,
progress, cancel - but only compares **bytes** (`core/diff/bytes.ts`); no format is parsed yet. Follow the stack
and layout below; if a decision here turns out to be wrong, change this file in the same commit. The order of
work is in `PLAN.md` (local, git-ignored - it may not exist in every clone).

## Principles (don't break these)

1. **Client-side only.** No backend, no uploads, no network requests at runtime (`fetch`, XHR, WebSocket,
   beacons). A feature that needs a server does not go into this app. Enforced three times:
   - the production build injects a CSP `<meta>` tag (`default-src 'none'`, `connect-src 'none'`; see
     `vite.config.ts`). Meta CSP works on any static host, including GitHub Pages, which can't set headers;
   - the worker is started **inline** (`?worker&inline`, a `blob:` URL), because a blob worker inherits the page's
     policy - a worker loaded from its own URL would get that response's (missing) CSP headers and could fetch
     freely. Never switch to a URL worker without re-checking this;
   - ESLint forbids `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `WebTransport` and `sendBeacon` in
     `src/`, and `e2e/privacy.spec.ts` proves in a real browser that requests are blocked on the page and in a
     blob worker (with a control run that bypasses the CSP and expects them to go through).
2. **Hosted = local.** One static build, no host-specific code paths. The base path is configurable at build time
   (GitHub Pages serves under `/deltastic/`).
3. **No third parties at runtime.** No CDNs, external fonts, analytics, error-reporting services or telemetry.
   Everything is bundled, so the app also works offline.
4. **Structure over lines.** Parse -> normalize -> diff the structure. Text diff is one format among others and the
   fallback for "compare as text", not the base of the other formats.
5. **Permissive licenses only** for dependencies (MIT, BSD, ISC, Apache-2.0). Check the license before adding a
   package, and check that it runs in a Web Worker (no DOM access).
   deltastic itself is **Apache-2.0** (`LICENSE`, `NOTICE`; `"license": "Apache-2.0"` in `package.json`). The
   build ships the license texts of all bundled dependencies: `scripts/third-party-licenses.mjs` writes
   `dist/THIRD-PARTY-LICENSES.txt` (plus `LICENSE.txt` / `NOTICE.txt`), linked from the Licenses page (`#/licenses`),
   and **fails the build** on a non-dev dependency whose license isn't in its allow-list.
6. **Synthetic test data only.** Fixtures are hand-written or generated; never commit real customer, company or
   personal data.

## Stack

- **TypeScript** (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), **Vite**, **React**,
  **npm**, Node.js 24 (`.nvmrc`). Imports use explicit `.ts` / `.tsx` extensions.
- **Vitest** for unit tests (`*.test.ts` next to the code, Node environment), **Playwright** (Chromium) for
  end-to-end tests in `e2e/` against the production build, ESLint (flat config) + Prettier (120 columns, single
  quotes; Markdown is formatted by hand and excluded).
- No runtime dependencies besides React yet - every library below is added in the milestone that needs it.
- Libraries (initial choice, all permissively licensed):
  - text: `diff` (jsdiff) - line diff, then word diff inside changed lines
  - JSON5: `json5`
  - XML: `fast-xml-parser` - runs in a worker (`DOMParser` is **not** available in Web Workers)
  - CSV / TSV: `papaparse` (MIT) - runs in a worker, streaming, delimiter detection
  - Excel: `exceljs` (MIT). Note: the SheetJS community edition on the npm registry is outdated; current versions are
    only published on SheetJS' own CDN - don't add it without discussing that first.
  - text view: CodeMirror 6 with `@codemirror/merge` for small files; an own windowed diff view for large files
    (see "Streaming view")
  - charts: Apache ECharts (Apache-2.0, canvas, tree-shaken via `echarts/core`); small custom canvas drawings for
    the overview ruler and the moves view
  - reformat: own token-based lexers / pretty-printers in `core/reformat` (see below), no parse-and-stringify
  - tree diff: own implementation in `core/diff` (needs our normalization options and path format);
    `jsondiffpatch` is fine for inspiration or rendering, but the change model is ours.

## Commands

```bash
npm install
npm run dev            # dev server (no CSP - it only exists in the build)
npm run build          # static build into dist/ + license files; DELTASTIC_BASE=/deltastic/ for GitHub Pages
npm run preview        # serve dist/ on http://localhost:4173
npm test               # vitest (unit tests)
npm run test:e2e       # playwright against the build - run `npm run build` first,
                       #   and once `npx playwright install chromium`
npm run typecheck
npm run lint           # eslint + prettier --check
npm run format         # prettier --write
npm run licenses:check # license allow-list check without building
npm run bench          # (from M1) large synthetic files, time and peak memory per format
```

Before pushing: `npm run lint && npm run typecheck && npm test && npm run build && npm run test:e2e` - the same
steps CI runs.

## Architecture

```
file A, file B -> detect format -> parse -> normalize -> diff -> Change[] -> analyze -> views / export
                                 \-> (reformat) -> text diff ----------------------/
```

```
src/
  core/                 # framework-free, no DOM: runs in the worker, in tests and (later) in a CLI
    model/              # TaskContext (checkpoint / progress / cancel); later Lines, Tree, Table, Change, DiffOptions
    formats/            # one module per format: text, csv, json, json5, xml, xlsx -> model
    reformat/           # lexers + pretty-printers / canonicalizers for the text view
    normalize/          # ignore paths, case, whitespace, number formats, array matching
    diff/               # bytes (M0); textDiff, treeDiff, tableDiff -> Change[]
    analyze/            # aggregates for the views: patterns, schema, stats, heatmap / ruler data
    export/             # JSON, CSV, JSON Patch (RFC 6902)
  worker/               # owns the data, parses + diffs, answers page requests, posts progress
    protocol.ts         # message types + the request map, shared by UI and worker (see "Worker protocol")
    dispatcher.ts       # worker side: work queue, priorities, supersede, cancel, throttled progress
    client.ts           # UI side: typed requests as promises, progress callbacks, cancel, terminate
    handlers.ts         # request type -> core function
    main.ts             # worker entry (started inline, see principle 1)
  ui/                   # React: file input (drag & drop), comparison state, pages (hash routing: #/licenses)
e2e/                    # Playwright tests against the production build (privacy / CSP, end to end)
scripts/                # build helpers (third-party licenses)
test/fixtures/<format>/ # pairs a.* / b.* plus the expected changes
bench/                  # generators for large synthetic files + time / memory measurements
```

- `core/` must not import from `ui/` or touch the DOM. Keep it usable from Node, so a CLI can reuse it later.
- Parsing and diffing always run in the **worker**; the main thread only renders. Large inputs show progress and
  hit explicit, documented limits with a clear message instead of freezing the tab.

### Model

- Three shapes: **Lines** (text), **Tree** (JSON, JSON5, XML), **Table** (CSV / TSV; Excel: a **Workbook** with one
  Table per sheet).
- A change: `{ path, kind: 'added' | 'removed' | 'changed' | 'moved', oldValue?, newValue? }`.
- **Paths are JSON Pointers** (RFC 6901) for trees, so the JSON Patch export needs no translation. The UI may
  render them more readably (`$.items[3].price`, XPath-like for XML). Tables use
  `/<sheet>/<row key>/<column header>` (CSV without the sheet).

### Format rules

- **JSON**: object key order is never a difference. Arrays are compared by position by default; options: as a
  set, or matched by a key field (per path). Note that `JSON.parse` loses precision above 2^53: big integers must
  not show up as false (or hidden) changes - parse losslessly or keep the source text of numbers.
- **JSON5**: parsed with `json5` into the same Tree as JSON, so JSON and JSON5 files can be compared with each
  other. Comments and formatting are not compared (only in the text view).
- **XML**: one documented tree convention - attributes as `@name`, text as `#text`, repeated child elements as
  arrays, namespaces kept as prefixes or stripped (option). Attribute order is never a difference; sibling element
  order is (option to ignore). Disable entity expansion / enforce limits (billion-laughs).
- **Excel**: sheets matched by name; one header row (configurable); rows matched by key column(s) chosen by the
  user, by position otherwise; columns matched by header. Compare displayed values by default, formulas as an
  option; dates as ISO strings; formatting is ignored. Only `.xlsx` for now (no `.xls` / `.ods`).
- **CSV / TSV**: delimiter, header row and encoding detected, overridable; then the same rules as an Excel sheet.
- **Text**: UTF-8 by default, honour a BOM; optional ignore whitespace / case / line endings. Any file, including
  the structured ones, can be compared as text.

### Reformat (text view)

Line diffs fail on minified files (one line) and on formatting differences. **Reformat** formats both sides with
identical settings before the line diff, so each change lands on its own line:

- **Pretty-print**: re-indent only, content untouched. **Token-based** (a lexer, no parse): linear, works on
  50 MB, keeps numbers, escapes, duplicate keys and JSON5 comments exactly as written.
- **Canonical**: pretty-print plus normalization (JSON: sorted keys, unified number notation and escapes; XML:
  sorted attributes, `<a/>` = `<a></a>`). Needs a parse, so format limits apply. Never sorts arrays or sibling
  elements.
- XML: option one attribute per line; never touches whitespace in mixed content or under `xml:space="preserve"`.
- CSV: one record per line (quoted newlines escaped), options aligned columns / one field per line. XLSX: sheets
  rendered as TSV.
- Minified input is detected and Reformat suggested. A banner states what was applied; line numbers refer to the
  formatted text. A syntax error never blocks the comparison: show it and fall back to the raw text diff.

### Visualizations

Besides the tree (changes only + context) and the text diff:

- **Overview ruler** (where are the changes, click to jump) and **summary header** (counts per kind) on every view.
- **Grouped change patterns**: paths with wildcards (`$.items[*].price`), identical changes grouped, with
  detectors for value mappings (`"EUR" -> "€"` 300x), number shifts (all +5 %), type changes, null / empty.
- **Icicle chart** of the structure coloured by change density; **schema diff** (fields, types, occurrence).
- Tables: **cell heatmap** (downsampled) and **column statistics**.
- Value views from a pattern group / column: **Sankey** for categories, **histogram / scatter** for numbers,
  **moves** for re-ordered elements.

Rules:

- Everything is computed in the worker by `core/analyze/`; the UI receives aggregates (counts, samples,
  downsampled grids), never all changes per group. Group while diffing, don't hold the change list twice.
- **Linked views**: selecting a pattern group, subtree or column filters all other views.
- Canvas rendering for anything with many elements (no SVG / DOM node per change).
- **Colour-blind safe** palette (blue / orange, not green / red) and the kind of change is always also shown as a
  symbol (`+ - ~ ↕`), never by colour alone.
- Not planned: force-directed graphs, Venn diagrams, sunbursts, 3D.

## Limits & performance

Target: **two 50 MB files per format on a desktop browser** (Excel lower, see below) without freezing the tab.
Everything runs on the user's machine, so hosted and local behave the same: the limit is their RAM.

What breaks first, in order - design against these, not against the string length limit (~512 M characters in
V8, far away):

1. **Memory of parsed structures.** `JSON.parse` / XML parsing yields roughly 3-10x the file size in objects
   (150-500 MB per 50 MB file). Desktop Chrome caps the JS heap at around 4 GB; mobile browsers, especially
   iOS Safari, kill tabs far earlier. Never hold more copies than needed. **Excel is the worst case**: an `.xlsx`
   is a zip, 50 MB can unpack to 500 MB+ of XML, and ExcelJS creates one object per cell.
2. **Diff complexity.** Myers line diff is O(N*D): fine for large files with few differences, endless for large
   files that mostly differ - always pass jsdiff's `timeout` / `maxEditLength` and fall back to a coarser result.
   LCS on arrays is O(n*m) - never on large arrays; match by key or by hash instead (linear).
3. **Rendering.** Never put the whole file into the DOM: views are virtualized and windowed (see "Streaming
   view"), unchanged regions collapsed and expanded lazily.

Rules:

- **Files go to the worker as `File` objects** (cheap references); the worker reads, parses and diffs them. The main
  thread never holds file contents, only aggregates and the visible window. Use transferables
  (`ArrayBuffer`) for anything larger that has to cross threads - structured clone copies.
- **Hash subtrees** (content hash per node, independent of key order and of ignored paths): equal hashes = equal
  subtree, skipped without a detailed diff. Hashes also make array elements matchable by content in linear time.
- **The UI never holds the full result**: not two trees, and for large inputs not the full change list either -
  only aggregates and the page it currently shows.
- **Progress and cancel**: the worker posts progress; cancel is `worker.terminate()`, which also frees its memory
  at once. Start a fresh worker per comparison.
- **Explicit limits per format**: a soft limit (warning, the user may continue) and a hard limit (refused) per
  format, with a message that offers a way out ("compare as text", "choose a key column", ...). Never let the tab
  run out of memory silently. The numbers live in one place in `core/` and are set by measuring, not guessing.
- **Benchmarks**: `bench/` generates synthetic files of 1 / 10 / 50 / 100 MB per format (few and many differences)
  and measures time and peak memory (`npm run bench`). Re-run it when changing a parser or a diff algorithm, and
  adjust the limits from the results. Generated files go to `bench/out/` (git-ignored), only the generators are
  committed.

### Streaming view

- **The worker owns the data, the UI requests pages**: lines of the text diff, children of a tree node, rows /
  columns of a table - and gets exactly that slice with its diff annotations. Scrolling, expanding and ruler jumps
  are requests. The UI keeps the visible window plus a small cache.
- **Two text-view modes**: CodeMirror keeps the whole document on the main thread, so it is used only below a
  measured size threshold; above it, an own windowed diff view fed by the worker (search in the worker) and a
  "changes only" view (hunks + context, loaded hunk by hunk). Both modes share decorations and shortcuts.
- **Progressive results**: changes are posted in throttled batches (at most every ~100 ms); counts, ruler and
  pattern groups fill in live. Results that can change until both sides are read (removed vs. moved in a keyed
  diff) are marked provisional.
- **Large intermediate output** (Reformat of large inputs) goes to the Origin Private File System, never to the
  network; check the quota first, delete it after the comparison and clean up leftovers on start.
- **Index mode** (planned, only if benchmarks call for it): keep offsets + hashes instead of content - per line for
  text, per node (path, byte range, subtree hash from a streaming lexer) for JSON / XML - and read details with
  `file.slice(start, end)` only for display.

### Worker protocol

Plain `postMessage` with an own typed protocol - **no Comlink**. The protocol *is* the streaming design: dropping
stale page requests, priorities, throttled batches and the cost of every message (copied vs. transferred) must be
explicit, not hidden behind RPC proxies. Messages are plain data, so the handlers are testable without a worker
and reusable with Node `worker_threads` (CLI).

`src/worker/protocol.ts` holds the message types, shared by UI and worker. Request types are declared once, in a
map from type to params and result; client and dispatcher are typed from it:

```ts
type DeltasticRequests = {
  compare: { params: { a: Blob; b: Blob }; result: BytesComparison };
  // from M1: lines / children / rows (page requests), each with a `key` per view
};

type ClientMessage =                                  // UI -> worker
  | { kind: 'request'; id: number; type: string; params: unknown; key?: string }
  | { kind: 'cancel'; target: number };

type WorkerMessage =                                  // worker -> UI; every request ends with response or error
  | { kind: 'response'; id: number; result: unknown }
  | { kind: 'error'; id: number; code: 'superseded' | 'cancelled' | 'failed'; message: string }
  | { kind: 'progress'; id: number; phase: string; done: number; total: number };
  // from M1: { kind: 'changes'; batch; provisional } - throttled
```

- **A new request type** = an entry in `DeltasticRequests` + a handler in `handlers.ts` with a priority: `page`
  (short answers for the views, served first, never yield) or `work` (long-running, must checkpoint).
- **UI side** (`client.ts`): `request(type, params, { key, signal, onProgress, transfer })` returns a promise that
  rejects with a `RequestError` (`code`: `superseded`, `cancelled`, `failed`, or `crashed` if the worker died).
  **Worker side** (`dispatcher.ts`): one dispatcher and a work queue.
- **`core/` never sees the worker**: long-running functions take a `TaskContext` (`core/model/task.ts`) and call
  `await ctx.checkpoint()` between chunks - cheap, it only yields once the time budget (8 ms) is used up - and
  `ctx.progress(phase, done, total)`. Tests pass `immediateContext()`.
- **Stale requests are dropped**: a newer page request for the same view replaces any older one that hasn't been
  answered yet (fast scrolling sends dozens; only the last one matters). Its promise rejects with a "superseded"
  error the UI ignores.
- **Page requests beat the running diff**: the queue serves pending page requests first.
- **Long-running work runs in chunks.** A worker is single-threaded too: parsing, diffing and analysis must process
  bounded chunks and yield to the queue between them (e.g. via a `MessageChannel` tick), or page requests wait
  until the diff is done. A step that can't be chunked is a design bug.
- **Progress (and from M1 change batches) is throttled** in one place (at most every ~100 ms, the final report is
  always sent); large results use transferables (`withTransfer(value, buffers)`).
- A comparison is cancelled with `worker.terminate()` (frees all memory); `cancel` only stops a single request.
  Every comparison runs in a fresh worker.

## Hosting & release

- GitHub Actions (`.github/workflows/ci.yml`) on every push and pull request: lint, typecheck, unit tests, build
  (with the license check) and the Playwright tests - all with `DELTASTIC_BASE=/deltastic/`, so the tested build
  is the deployed one. On `main` the same `dist/` is deployed to GitHub Pages - **opt-in**: only when the
  repository variable `DEPLOY_PAGES` is `true` (and Pages source is "GitHub Actions"). Nothing is published
  before the app is finished and reviewed.
- A Docker image (unprivileged nginx serving `dist/` on port 8080) on `ghcr.io/fabelhaft-io/deltastic`
  for self-hosting.
- Both serve the identical build - see principle 2.

## Not now (roadmap)

- More than two versions (history of one record over time) and database sources such as SQL Server temporal
  tables. These need a server and must not go into this browser app (principle 1): if they come, they come as a
  separate, optional component that reuses `core/`.
- A CLI on top of `core/` (diff in CI, output as JSON).

## Naming

The project is called `deltastic` (lowercase in code, package names, URLs and images; "deltastic" in texts).
The unscoped npm name `deltastic` is free: publish under it (e.g. `deltastic` for a CLI, `@deltastic/core` if the
core is ever published separately).
