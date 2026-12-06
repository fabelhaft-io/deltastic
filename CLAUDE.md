# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this project is

`deltastic` is an open-source, **browser-only** diff tool for **text, CSV / TSV, JSON, JSON5, XML and Excel (`.xlsx`)**
files. Instead of only comparing lines, it parses both files into a common structure, normalizes them and reports
changes by path / key / cell. Anyone can clone and run it locally; a hosted version is the same static build.

**Current state: M1 (text diff), M2 (Reformat), M3 / M4 (structural JSON / XML diff) and M5 (tables).** Any two
text files (or pasted text) are compared line by line with a word diff inside changed lines, shown in a windowed
side-by-side / unified view with folding, change navigation, search, a keyboard cursor, horizontal scrolling, an
overview ruler, a line detail panel and a "changed values" list. JSON, JSON5, XML and CSV / TSV can be reformatted
(pretty-printed, canonical, or for CSV normalized in one of three layouts) before the line diff. **JSON / JSON5 /
XML** files are compared by structure by default (see "Structural diff"): a tree collapsed to the changes, a change
list, change patterns and exports (JSON, CSV, JSON Patch for JSON). **CSV / TSV and Excel (`.xlsx`)** are compared
as tables by default (see "Table diff"): a windowed grid, a change list, patterns per column, a cell heatmap, one
tab per sheet. Binary files and files above the hard limit fall back to a byte comparison
(`core/diff/bytes.ts`). Every other result also says below its A / B lines whether the files are the same byte
for byte ("Bytes do match" / "Bytes do not match", `identicalBytes` of `compare`, `sameBytes`): a check, since
options, Reformat and the structure can hide differences. Files of different sizes are not read for it; others up
to their first difference. Follow the stack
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
2. **Hosted = local.** One static build, no host-specific code paths. Only two things are set at build time: the
   base path (GitHub Pages serves under `/deltastic/`) and `DELTASTIC_OFFICIAL`, which adds the operator's own
   pages (imprint, privacy policy) to the official instance - the app itself is the same.
3. **No third parties at runtime.** No CDNs, external fonts, analytics, error-reporting services or telemetry.
   Everything is bundled, so the app also works offline.
4. **Structure over lines.** Parse -> normalize -> diff the structure. Text diff is one format among others and the
   fallback for "compare as text", not the base of the other formats.
5. **Permissive licenses only** for dependencies (MIT, BSD, ISC, Apache-2.0). Check the license before adding a
   package, and check that it runs in a Web Worker (no DOM access).
   deltastic itself is **Apache-2.0** (`LICENSE`, `NOTICE`; `"license": "Apache-2.0"` in `package.json`). The
   build ships the license texts of all bundled dependencies: `scripts/third-party-licenses.mjs` writes
   `dist/THIRD-PARTY-LICENSES.txt` (plus `LICENSE.txt` / `NOTICE.txt`), linked from the Licenses page (`#/licenses`;
   the dev server answers the same files from the same code, `devLicenseFiles` in `vite.config.ts`),
   and **fails the build** on a non-dev dependency whose license isn't in its allow-list. Dev-only tools that never
   ship may have another OSI license: `axe-core` (MPL-2.0, unmodified) runs the accessibility checks in `e2e/`.
6. **Synthetic test data only.** Fixtures are hand-written or generated; never commit real customer, company or
   personal data.

## Stack

- **TypeScript** (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), **Vite**, **React**,
  **npm**, Node.js 24 (`.nvmrc`). Imports use explicit `.ts` / `.tsx` extensions. `erasableSyntaxOnly`: no enums,
  namespaces or constructor parameter properties, so Node runs `core/` directly (type stripping, see `bench/`).
- **Vitest** for unit tests (`*.test.ts` next to the code, Node environment), **Playwright** (Chromium) for
  end-to-end tests in `e2e/` against the production build, ESLint (flat config) + Prettier (120 columns, single
  quotes; Markdown is formatted by hand and excluded).
- No runtime dependencies besides React yet - every library below is added in the milestone that needs it.
- Libraries (initial choice, all permissively licensed):
  - text: **own diff** in `core/diff/sequence.ts` (not jsdiff): lines are interned to `Int32Array` ids, then
    prefix / suffix trimming, patience anchors (lines unique in both files) and Myers' middle snake between them,
    without recursion and with a **work budget** - a region that exceeds it becomes one replace block and the
    result is marked inexact. jsdiff works on strings / arrays of strings, recurses and can only give up as a whole
    (`timeout` returns nothing), and it can't checkpoint for the worker queue. Word diff inside a changed line
    (`core/diff/text/words.ts`) uses the same sequence diff on tokens. Which lines of a replace block are
    "modified" (paired, one row, word diff) and which are removed / added is decided after the diff
    (`core/diff/text/pairing.ts`): a single line between equal lines stays paired; small blocks (up to 2,500 line
    pairs) are aligned by similarity (Dice coefficient of character pairs, trimmed, case ignored, at least 0.5) and
    split into replace / delete / insert blocks; large blocks are judged from 64 lines paired by position - mostly
    dissimilar, they become one delete and one insert. Before, lines were paired by position, so two unrelated files
    showed as hundreds of thousands of "modified" lines. Cost (Node, 4 M lines, 400k blocks of two lines, one edited
    and one rewritten): ~2.3 s in memory, ~4.4 s in index mode (runs of blocks are read back with one read each).
    A work budget (about one step per character compared: 600 M for aligning, 750 M in all) caps the worst case at
    ~4 s; after it, blocks stay paired by position. It checkpoints every 500k steps, also inside a block. Last,
    every modified line becomes a change of its own (`splitPairs`): a replace block is split into one 1 x 1 block
    per pair, and what is left over on the longer side becomes a delete / insert block - so the change list, `n` /
    `p` and the ruler step line by line, each with its own word-diff snippet, and unified shows old / new line by
    line instead of all old, then all new lines. Runs of added or removed lines stay one change. Blocks of more
    than `SPLIT_MAX` (2,000) pairs stay one block, so a huge block doesn't become millions of changes.
  - JSON5: **own lexer** (`core/reformat/json.ts`, shared by Reformat and the tree parser), not `json5`: it
    streams, keeps number literals exact and reports errors with line / column like the rest.
  - XML: **own tokenizer** (`core/reformat/xml.ts`, shared by Reformat, the tree parser and the Excel reader), not
    `fast-xml-parser`: streaming, positioned errors, no DTD processing (`DOMParser` is not available in workers
    anyway).
  - CSV / TSV: **own streaming tokenizer** (`CsvTokenizer` in `core/reformat/csv.ts`, shared by Reformat and the
    table model), not Papa Parse: one tokenizer for both paths, resumable at any chunk boundary, lines counted for
    the grid's row labels.
  - Excel: **own reader** (`core/formats/xlsx/`), not ExcelJS: a minimal zip reader (central directory, ZIP64,
    stored / deflated entries unpacked with the platform's `DecompressionStream('deflate-raw')`) plus the XML
    tokenizer, sheet by sheet, streaming. ExcelJS is ~1 MB, reads the whole workbook into one object per cell and
    knows nothing of our budget; we only need values, formulas and date formats. The SheetJS community edition on
    the npm registry is outdated (current versions only on SheetJS' own CDN) - don't add it without discussing that
    first.
  - text view: an own windowed diff view for every size (see "Streaming view"). CodeMirror 6 with
    `@codemirror/merge` for small files is an **open question** (editing, search, syntax highlighting vs. a second
    view to maintain; it also needs `style-src` checks under our CSP) - not added.
  - charts: **own canvas drawings** (`ui/analysis/`), no chart library. Decided in M7 over Apache ECharts: the
    views are few and simple (histogram, scatter, Sankey, icicle, moves lines, heatmap), receive small aggregates
    from the worker, and need our colours, symbols and linking; ECharts would add several hundred kB to the inlined
    bundle for that. Revisit if views need zooming / brushing beyond what a few lines of canvas code give.
  - reformat: own token-based lexers / pretty-printers in `core/reformat` (see below), no parse-and-stringify
  - tree diff: own implementation in `core/diff` (needs our normalization options and path format);
    `jsondiffpatch` is fine for inspiration or rendering, but the change model is ours.

## Commands

```bash
npm install
npm run dev            # dev server (no CSP - it only exists in the build)
npm run build          # static build into dist/ + license files; DELTASTIC_BASE=/deltastic/ for GitHub Pages,
                       #   DELTASTIC_OFFICIAL=true for the official instance (imprint, privacy policy)
npm run preview        # serve dist/ on http://localhost:4173
npm test               # vitest (unit tests)
npm run test:e2e       # playwright against the build - run `npm run build` first,
                       #   and once `npx playwright install chromium`
npm run screenshots    # the README images in docs/screenshots/ (e2e/readme.shot.ts, synthetic data; build first)
npm run typecheck
npm run lint           # eslint + prettier --check
npm run format         # prettier --write
npm run licenses:check # license allow-list check without building
npm run bench          # text diff: generated files of 1-150 MiB, time and retained memory (npm run bench -- 50);
                       #   index mode: npm run bench -- --index 200
npm run bench:reformat # Reformat: minified JSON / XML (pretty, canonical), CSV (each layout); -- 100 for 100 MiB
npm run bench:tree     # structural diff of JSON / XML records
npm run bench:table    # table diff of CSV records (by position, by key)
npm run bench:xlsx     # Excel: read + diff of two workbooks (-- 100 400 for 100k and 400k rows)
docker build -t deltastic . && docker run --rm -p 8080:8080 deltastic   # the self-hosting image (podman works too)
```

In Git Bash on Windows, `DELTASTIC_BASE=/deltastic/ npm run build` gets the path rewritten to a Windows path: prefix
it with `MSYS_NO_PATHCONV=1`. `npm run test:e2e` needs the same `DELTASTIC_BASE` and `DELTASTIC_OFFICIAL` as the
build it tests (the legal-page tests run only with `DELTASTIC_OFFICIAL=true`, the check that other builds leave them
out only without).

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
    model/              # TaskContext (checkpoint / progress / cancel); tree.ts: JsonNode, PathRef, JSON Pointers;
                        #   table.ts: Table; hash.ts: 53-bit string hashes (trees and table rows)
    formats/            # one module per format -> model; text/: decoding (BOM, UTF-8, windows-1252), line splitting,
                        #   source.ts (LineSource: lines in memory or read back from the file), indexed.ts (index
                        #   mode: line index, hash interning);
                        #   json/parse.ts: JSON / JSON5 -> tree; xml/parse.ts: XML -> tree; csv/table.ts: CSV ->
                        #   Table; xlsx/: zip reader, workbook reader (sheets -> tables), as text, a test writer
    reformat/           # lexers + pretty-printers / canonicalizers for the text view
    normalize/          # tree.ts: options (ignore paths, key case, empty = missing, array rules) + subtree hashes
    diff/               # bytes, sequence (the line / token diff); text/: compare, word diff, layout (rows, folds,
                        #   ruler, navigation, line <-> row), search, changes (the "changed values" list);
                        #   tree/: diff, view (change tree, layout, ruler, change list), compare, export;
                        #   table/: diff, keys (key column suggestion), view (grid layout, change list), compare,
                        #   workbook (sheets), export
    limits.ts           # soft / hard size limits per format (measured with bench/)
    analyze/            # aggregates for the views: patterns.ts (change patterns), keys.ts (array key
                        #   suggestions), table.ts (patterns per column, cell heatmap, column statistics),
                        #   values.ts (value views of a group), schema.ts (schema of both trees), moves.ts
                        # (exports live next to their diff: diff/tree/export.ts, diff/table/export.ts)
  worker/               # owns the data, parses + diffs, answers page requests, posts progress
    protocol.ts         # message types + the request map, shared by UI and worker (see "Worker protocol")
    dispatcher.ts       # worker side: work queue, priorities, supersede, cancel, throttled progress
    client.ts           # UI side: typed requests as promises, progress callbacks, cancel, terminate
    handlers.ts         # request type -> core function
    main.ts             # worker entry (started inline, see principle 1)
  ui/                   # React: file input (drag & drop, paste), options, comparison state, pages (#/licenses,
                        #   #/imprint, #/privacy),
                        #   styles.css (design tokens, see "Design"), examples.ts (the "Try an example" pairs),
                        #   theme.ts (light / dark: the header toggle, else the system)
    brand/              # Wordmark, icons (inline SVG)
    text/               # text result: summary, TextDiffView (windowed rows), DiffRow, Ruler, LineDetail,
                        #   SearchBar, ChangesList; useWindowedList / usePages (windowing + page cache, shared)
    tree/               # structural result: TreeResult (summary, suggestions, exports), TreePatterns,
                        #   TreeDiffView (windowed change tree + Ruler), TreeChangesList
    table/              # table result: TableResult (sheet tabs, summary, key suggestion, exports), TableDiffView
                        #   (grid windowed in both directions), TableHeatmap, TableChangesList; patterns reuse
                        #   TreePatterns
    analysis/           # the analysis panel (tabs): ValuesView (HistogramChart, ScatterChart, FlowChart), Icicle,
                        #   SchemaDiffTable, ColumnStatsTable, MovesChart; canvas.ts (sharp canvas as wide as its
                        #   parent, redrawn on colour-scheme changes), useLoad (one worker request per key)
e2e/                    # Playwright tests against the production build (privacy / CSP, accessibility, end to
                        #   end); readme.shot.ts makes the README screenshots (npm run screenshots)
docker/                 # nginx config of the Docker image (Dockerfile in the root)
docs/screenshots/       # README images, generated
docs/logo.svg           # the wordmark for the README (public/favicon.svg: a coral-magenta "d" on dark grey)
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
- A tree change (`core/diff/tree/diff.ts`): `{ kind: 'added' | 'removed' | 'changed' | 'moved', path, pathA?, a, b }`
  with the nodes themselves as `a` / `b` (no copies). `path` is where the change is in B; for `removed` it is B's
  parent path plus A's key / index (so the change sits under the element it belongs to). `pathA` is the place in A
  (for `added`: A's parent path plus B's key / index, which JSON Patch needs with `ignoreKeyCase`).
- **Paths are JSON Pointers** (RFC 6901) for trees, so the JSON Patch export needs no translation. The UI may
  render them more readably (`$.items[3].price`, XPath-like for XML).
- A **Table** (`core/model/table.ts`): column names (from the header row, or `column N`; made unique), the data rows
  as `string[][]` (values as written; a short row has empty cells), per row where it is in the file (`lines`: the
  CSV line it starts on, or the Excel row number) and the `unit` for labels (`line 12` / `row 12`). A table change
  is addressed by row and column, not by a path: the row by its key values (or `line N` / `row N`), the column by
  name.

### Format rules

- **JSON**: object key order is never a difference. Arrays are compared by position by default; options: as a
  set, or matched by a key field (per path). Note that `JSON.parse` loses precision above 2^53: big integers must
  not show up as false (or hidden) changes - parse losslessly or keep the source text of numbers.
- **JSON5**: parsed by the own lexer into the same Tree as JSON, so JSON and JSON5 files can be compared with each
  other. Comments and formatting are not compared (only in the text view).
- **XML**: one documented tree convention - attributes as `@name`, text as `#text`, repeated child elements as
  arrays, namespaces kept as prefixes or stripped (option). Attribute order is never a difference; sibling element
  order is (option to ignore). Disable entity expansion / enforce limits (billion-laughs).
- **Excel**: sheets matched by name; one header row (configurable); rows matched by key column(s) chosen by the
  user, by position otherwise; columns matched by header. Compare stored values by default (numbers as written,
  `TRUE` / `FALSE`, errors like `#N/A`), formulas as an option; dates as ISO strings; formatting is ignored. Only
  `.xlsx` / `.xlsm` for now (no `.xls` / `.ods`).
- **CSV / TSV**: delimiter, header row and encoding detected (header and key columns overridable); then the same
  rules as an Excel sheet.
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
- CSV: one record per line (quoted newlines escaped), options aligned columns / one field per line. XLSX "as text":
  every sheet as tab-separated rows under a line `=== <sheet> ===` (`core/formats/xlsx/text.ts`; not Reformat
  itself - a workbook has no text to reformat).
- Minified input is detected and Reformat suggested. A banner states what was applied; line numbers refer to the
  formatted text. A syntax error never blocks the comparison: show it and fall back to the raw text diff.

How it is built:

- **Detection** (`core/formats/detect.ts`): a known extension wins (`.jsonl` / `.ndjson` stay text, `.tsv` is
  CSV), else the first characters (`{`, `[` followed by a JSON value, `<` + a tag; HTML is not XML), else CSV if
  there are 3+ lines and one of `,` `;` tab `|` gives 80 % of the records the same field count (2+). An empty side takes the
  other side's format. Both sides must have the same format (JSON + JSON5 read as JSON5), unless one is chosen.
- **Modes** (`core/reformat/prepare.ts`, `ReformatSettings`, the same for both sides): `auto` (default) pretty-
  prints only if a side **looks minified** (its first line is over 1000 characters, or it is one line of more than
  80) - readable files keep their own lines and line numbers, and the banner says how to switch it on; `pretty`;
  `canonical`; `off`. Indent 2 / 4 / tab; indentation stops growing at depth 100 (`MAX_INDENT_DEPTH`), so absurd
  nesting can't blow up the output quadratically.
- **Streaming**: a formatter is a `TextSink` (`core/formats/text/lines.ts`) that `readText` feeds the decoded
  chunks instead of the `LineSplitter`; its lines replace the raw lines in the worker (no second copy). Lexers
  are resumable at any chunk boundary (tests cut the input into 1-character chunks). Errors carry line / column
  (`ReformatError`); then **both** sides are read raw again - a formatted side against a raw one would differ
  everywhere.
- **JSON / JSON5** (`core/reformat/json.ts`): lexer + grammar state machine (errors like `expected "," or "}",
  found a string`). Pretty keeps every token as written (comments too; a line comment ends its line). Canonical
  builds a tree (iteratively, no recursion), sorts keys by UTF-16 code units (stable: duplicate keys stay in
  order), writes numbers in one notation exactly as decimal strings, no double conversion (`1.0`, `10e-1` -> `1`;
  `-0` -> `0`; hex -> decimal), decodes and re-encodes strings, drops comments (with a note). Canonical holds the
  tree in memory: above `LIMITS.reformat.canonicalBytes` (25 MB) it falls back to pretty, with a note.
- **XML** (`core/reformat/xml.ts`): tokenizer for text, tags (quotes may contain `>`), comments, CDATA, PIs and
  declarations (DOCTYPE with an internal subset); end tags must match, nothing may stay open. One element per line,
  text-only elements on one line (text trimmed), whitespace between elements dropped. **Mixed content** (text and
  elements side by side) and `xml:space="preserve"` switch that element to raw output - written as it is up to
  its end tag. Canonical: attributes sorted (namespace declarations first), `"` quotes, character references and
  the five predefined entities decoded and re-escaped minimally (unknown entities kept), CDATA as escaped text,
  `<a></a>` -> `<a/>`, line breaks normalized to LF. No DTD processing, so no entity expansion (billion laughs can't happen). The tokenizer
  (`createXmlTokenReader`) drives an `XmlHandler`: `XmlPrinter` for Reformat, `XmlTreeBuilder` for the structural
  diff; a handler reports problems with `XmlProblem`, which the reader turns into a positioned error.
- **CSV / TSV** (`core/reformat/csv.ts`): own streaming RFC 4180 tokenizer (`CsvTokenizer`, also read by the
  table model), lenient like spreadsheet programs; the only error is a quoted field that never ends. The delimiter is
  detected per side, both sides are written with A's, quoted only where needed. Line breaks inside fields become
  `⏎`, so a record is always one line. Layouts (`csvLayout`): `records` (one per line), `aligned` (columns padded
  to the widest value of **both** sides, at most 40, so equal records stay equal lines; needs all records, limited
  like canonical), `fields` (`name: value` per line, the first field of a record unindented, names from a header
  row if the first row looks like one, else `column N`) - a changed cell is exactly one changed line. In auto mode
  CSV is normalized when a side has line breaks inside quoted fields or the delimiters differ. CSV has no
  canonical form; rows are never sorted (matching rows by key is the table view's job).
- **UI**: a "Reformat" group in the options (mode, format, indent, XML attributes per line); changing it re-runs
  the comparison. A banner above the diff states what was applied and why, the notes (once if both sides say the
  same), and offers "Download formatted A / B" (the worker's lines as a Blob, LF line breaks).

### Structural diff (JSON, JSON5, XML)

- **When**: both sides are JSON / JSON5, or both XML (detected, or chosen as the Reformat format), and the
  "Structure" group's "Compare" is "by structure" (default). A syntax error on either side falls back to the text
  diff, with the reason above it (`structureError`). An empty side counts as the other side's format
  (`treeFormats`, `compareTreeFiles` in `core/diff/tree/compare.ts`).
- **Tree** (`core/model/tree.ts`, `core/formats/json/parse.ts`): `JsonScalar` (kind + the canonical JSON literal:
  numbers exact as text - `1.0`, `1e0` and `0x1` are all `1`, big integers keep every digit), `JsonObject` (keys and
  values in file order, duplicates kept, the last one counts), `JsonArray`. Built iteratively (deep nesting can't
  overflow the stack). Paths are `PathRef` linked lists while diffing, JSON Pointers in results, `$.items[3].price`
  in the UI (`PathStyle` `json`).
- **XML as a tree** (`core/formats/xml/parse.ts`), so XML uses the same diff, views and exports: the document is an
  object of its top-level elements; an element without attributes and children is its text (a string), otherwise
  an object with `@attr`, `#text` and one member per child name. Same-named siblings are an array - and so is every
  element at a path where the name repeats **in either document** (computed over both before converting), so one
  `<item>` against two is not a type change. The order of differently named siblings is lost (on purpose). Text is
  trimmed (mixed content: pieces trimmed and joined with a space) unless `xml:space="preserve"`; references decoded,
  unknown entities kept, CDATA is text, comments / PIs dropped, no DTD processing. Line breaks are normalized first
  (XML 1.0, 2.11: CRLF / CR -> LF in text and CDATA; in attributes a line break is one space). Namespaces: prefixes
  kept as written, or stripped with the `xmlns` declarations (option "XML namespaces"); attributes whose local
  names collide when stripped keep their prefixes, end tags must match as written. Paths are shown XPath-like
  (`PathStyle` `xml`: `/catalog/book[2]/@id`, 1-based, `#text` as `text()`). No JSON Patch for XML.
- **Options** (`core/normalize/tree.ts`, `TreeDiffOptions`): ignored paths (pointers, `*` = any one segment), key
  case, empty = missing (`null`, `""`, `[]`, `{}` count as absent), array rules per path (`/items by id`,
  `/tags as set`, `/rows by position`; the first match wins, `*` allowed), `ignoreOrder` (arrays without a rule are
  sets; a key rule reports no moves; an explicit `by position` still counts order). A key rule reads the key member as
  written (ignored paths and empty = missing don't apply to it; of duplicate keys the last); with empty = missing an
  empty last duplicate removes the member. `TreeNormalizer.hash` gives every node a
  53-bit hash under these options (objects order-independent, `set` arrays as a multiset sum), computed iteratively.
- **Diff** (`core/diff/tree/diff.ts`): an explicit task stack, equal hashes skipped; changes come out in document
  order (B's members, then what only A has). Arrays: **position** (the sequence diff on interned element hashes;
  elements inside a replaced block are paired by index and compared in depth), **set** (multiset matching by hash;
  what is left over is paired by an identifying member if there is one - `identifyingKey` in
  `core/diff/tree/identity.ts`, presence 50 % - so a changed element is `changed`, not removed + added),
  **key** (a map by key value; elements that keep their relative order (LIS) are not moved, the rest is `moved`;
  changes in B's order, then the removals).
  `exact: false` if an array hit the sequence diff's budget. Checkpoints every 4,096 pairs.
- **View** (`core/diff/tree/view.ts`): a change tree (only paths that lead to a change; what only A has is a leaf of
  its own, never merged with B's element at the same index) with "… N unchanged" per branch; a `TreeLayout` per
  expand state (depth-first rows, ruler marks); the flat change list with kind filters, numbers stable across
  filters. The UI (`ui/tree/`) requests rows and changes page by page like the text view; Previous / Next and a
  click in the list reveal the change in the tree (its ancestors are opened).
- **Patterns** (`core/analyze/patterns.ts`, computed on the first request): changes grouped by kind and wildcard
  path (array indices as `*`, found by walking the tree, so numeric object keys stay keys), largest first. Per group
  the findings, best first: scale (`+5.0 %`, tolerant of rounding to the decimals the values are written with) or
  shift (`+5`), type changes (`number → string (same value)`), null / empty, value mappings (`"EUR" → "USD"`, only
  if nothing else explains every change), repeated added / removed values. Partial findings say so: `+5 (9 of 10)`.
  Clicking a group filters the change list to it and shows its first change in the tree.
- **Key suggestions** (`core/analyze/keys.ts`): an array without a rule records samples of the objects it paired
  by position and of those it reported as removed / added (`TreeDiff.positional`). If a member identifies the
  elements (`identifyingKey`: a scalar in 90 % of them, unique per side, half of B's values also in A; `id`, `sku`,
  `...Id`, `@id` win ties) and pairs disagree on it, or a removed object's value comes back in an added one,
  elements were inserted, removed or re-ordered: the summary offers "Match by <key>", which adds the rule and
  compares again.
- **Exports** (`core/diff/tree/export.ts`, request `treeExport`, built as a Blob in the worker): JSON (options,
  stats and every change with full values, one per line), CSV (number, kind, readable path, pointer, A, B, moved
  from; RFC 4180 with a BOM; values are JSON, so no cell starts a formula) and **JSON Patch** that turns A into B:
  `replace` at A paths, then `remove` last-first, then `add` first-first (B's indices, A's spelling of keys); an
  array with moves is replaced as a whole, and so is an element of an unordered array (`set`, `ignoreOrder`) with an
  addition inside, at its A path (its B index isn't its place in the patched array). Differences hidden by options
  are not in it. JSON5's `Infinity` / `NaN`
  are written as strings. Tested by applying the patch to random documents (also with `ignoreOrder`: equal up to
  order; random keyed arrays in every unordered mode). The CSV shows paths in the document's `PathStyle`.
  **Changed elements of A / B** ("Changed A" / "Changed B", JSON only like the patch; `changed-a` /
  `changed-b`): that side's document pruned to what changed, pretty-printed - every array keeps only its elements with a change inside, each the
  outermost array element on the way to a change and complete (a whole record, not its changed field); objects
  outside arrays keep only the members leading to a change. Changed and moved elements are in both files, removed
  ones only in A's, added ones only in B's; numbers canonical, as compared. Positional arrays pair by index, so
  after an insertion every later element counts as changed - match by key first.

### Table diff (CSV / TSV, Excel)

- **When**: both sides are CSV / TSV (detected, or "CSV" chosen as the Reformat format; `bothTables`), or both are
  Excel workbooks (`.xlsx` / `.xlsm`, or a zip with `xl/workbook.xml`; `bothWorkbooks` - checked first, before any
  text path), and "Compare" is "by structure". An empty side counts as the other side's format. CSV: a broken file
  (a quoted field that never ends) falls back to the text diff with the reason; Excel: a side that isn't a
  readable workbook (or is encrypted) leaves only the byte comparison, with the reason. Excel "as text" renders the
  sheets as TSV (see "Reformat").
- **Reading**: CSV with the shared tokenizer into a `Table` (`core/formats/csv/table.ts`; blank lines skipped; line breaks inside quoted
  fields read as `
`, so CRLF and LF files compare alike). The
  header row: `auto` takes the first row if at least half of its fields are filled and none looks like a number,
  date or time (`looksLikeValue`), or `yes` / `no`; B follows A's decision (unless A is empty), so both sides are read alike. Excel
  (`core/formats/xlsx/workbook.ts`): the workbook's relationships lead to the sheets, shared and inline strings
  (phonetic runs skipped, `_xHHHH_` escapes decoded) and the styles (`cellXfs` with a date number format, built-in 14-22 / 45-47 or a custom format
  with `d m y h s` outside quotes and brackets). Cells: shared / inline strings, numbers as written, booleans as
  `TRUE` / `FALSE`, errors as written, dates as ISO (`2024-03-31`, `…T08:30:00`, `08:30:00`; 1900 and 1904
  systems; 1900 serials before 1900-03-01 as Excel counts them, serial 60 as Excel's `1900-02-29`; a time format
  shows 0 as `00:00:00`, a time rounding up to midnight as `24:00:00`; numbers Excel can't show as a date -
  negative, after 9999-12-31 - stay numbers), formulas (option) as `=…` - shared formulas are shifted from their master cell (relative references
  and whole-column / whole-row ranges only, also into other sheets, not inside strings or names). Empty rows are skipped, the row numbers stay
  Excel's. Everything unpacked is counted against `LIMITS.xlsx.unpackBytes` (both sides together), so a zip bomb
  or a huge sheet stops with a message - also the padding before a far-right cell (8 bytes per cell). A corrupt
  archive (bad deflate data, a directory pointing outside the file) is a `ZipError`: the byte comparison remains.
- **Diff** (`core/diff/table/diff.ts`, `TableDiffOptions`: key columns, ignored columns, ignore case, trim spaces):
  columns matched by name, in B's order with A-only columns after their A predecessor. Rows **by key** (a map of
  the key values; duplicates paired n-th with n-th, reported; the order doesn't count; a removed row is placed
  after the B partner of the row before it in A) or **by position** (the sequence diff on interned 53-bit row
  hashes over the compared columns, like lines; `exact: false` if it hit its budget). Changed rows are compared
  cell by cell, and rows are compared and hashed only as far as they reach, so one value far right doesn't slow
  every row. Ignored columns that were added or removed don't count as changes. The result is struct-of-arrays: merged rows (`rowA` / `rowB` / `state`) and the changed columns
  per row in CSR form (`cellStart` / `cellColumns`), no object per row or cell.
- **Key suggestion** (`core/diff/table/keys.ts`): by position, if a column identifies the rows (filled in 90 %,
  unique on both sides, half of B's values in A; `id`, `sku`, `ean`, … win ties) and pairs disagree on it, or a
  removed row's value comes back in an added one, the summary offers "Match rows by <column>".
- **Workbooks** (`core/diff/table/workbook.ts`): sheets matched by name, then ignoring case; two workbooks with one
  sheet each are paired whatever the names. A sheet only in one workbook is compared with an empty one (all rows
  added / removed). Every sheet is diffed up front; the summary of each carries the list of sheets with their
  change counts, the worker switches the current sheet with `tableSheet`. The result opens on the first sheet with
  changes, and comparing the same files again (other options) stays on the sheet shown.
- **View** (`core/diff/table/view.ts`): change numbers are column changes first, then per merged row its changed
  cells - or the row itself if added / removed. A `TableLayout` per "changed rows only" state folds unchanged runs
  (1 row of context; a fold's id is its first merged row); `rows` requests ask for a window of rows **and** columns
  (at most 200 columns), so wide tables are windowed both ways. The UI (`ui/table/`) labels rows with the file's own
  numbering, highlights changed cells (old → new), marks added / removed rows and columns, and keeps the header
  outside the scroll container.
- **Patterns** (`core/analyze/table.ts`): the tree detectors per column (`ValuePair` with string scalars): "all
  +5.0 %", "toys → games", plus groups for added / removed rows and columns. **Heatmap**: changes per region,
  merged rows in at most 80 (UI) buckets × columns, drawn on a canvas.
- **Exports** (`core/diff/table/export.ts`): JSON and CSV (number, kind, row, column, A, B); CSV values that would
  start a formula (`=`, `@`, tab, CR, or `+` / `-` not followed by a number) get a `'` prefix.

### Visualizations

Besides the tree (changes only + context) and the text diff:

- **Overview ruler** (where are the changes, click to jump) and **summary header** (counts per kind) on every view.
- **Grouped change patterns** (done for JSON, see "Structural diff"): paths with wildcards (`$.items[*].price`),
  identical changes grouped, with detectors for value mappings (`"EUR" -> "€"` 300x), number shifts (all +5 %),
  type changes, null / empty.
- An **analysis panel** below the patterns, as tabs (trees: Values, Structure, Schema, Moves; tables: Values,
  Columns, Moves). Moves only appears if something can move (moved changes; rows matched by key).
- **Values** of a pattern group (`core/analyze/values.ts`): changed numbers (80 % of the pairs, also written as
  strings) as a histogram of `new - old` (absolute or percent) and an old-vs-new scatter with the line y = x (at
  most 2,000 points, sampled); other changes as **flows** from old to new values (Sankey, top 12 pairs, with a
  table); added / removed values as a histogram (numbers) or the most frequent values.
- **Structure** (trees): an **icicle chart** of the schema (`core/analyze/schema.ts`: every path with array
  indices as `*`, objects with more than 100 distinct keys collapsed into a `*` map, at most 5,000 paths), width
  by values or by changes, darker with more changes per value; a click zooms in and selects the path, the
  breadcrumb zooms out. **Schema** lists the same paths: count, types and array lengths per side, changes below;
  "only paths that differ" (changes, only on one side, other types).
- **Columns** (tables): per column and side the type (95 % rule: number / ISO date / boolean / text), fill rate,
  distinct values (counted up to 10,000), range, and the changed cells; differences shown as `A → B`.
- **Moves**: the array with the most moved elements of a group (or of all), or the rows matched by key that are
  off the longest run in A's order - a line per element from its position in A to its position in B (sampled to
  2,000 lines).
- Tables: **cell heatmap** (downsampled) above the grid; a click on a column chooses its group. Its columns share at
  most 720 px and narrow to the available width (at least 2 px; beyond that it scrolls in its own region).

Rules:

- Everything is computed in the worker by `core/analyze/`; the UI receives aggregates (counts, samples,
  downsampled grids), never all changes per group. Group while diffing, don't hold the change list twice.
- **Linked views**: a pattern group selects the Values tab, filters the change list (chip) and highlights its
  path in the structure views; a path (icicle, schema, breadcrumb) filters the change list to the changes at and
  below it (`treeSelect`, ids from `PATH_SELECTION` = 2^20 in `handlers.ts`, one per path) and the patterns to the
  groups below it; a column (statistics, heatmap) chooses its group. Clearing the chip clears the selection.
- Canvas rendering for anything with many elements (no SVG / DOM node per change).
- **Colour-blind safe** palette (blue / red, not green / red) and the kind of change is always also shown as a
  symbol (`+ - ~ ↕`), never by colour alone.

### Accessibility

- **Checked by axe** (`e2e/accessibility.spec.ts`, WCAG 2.1 A / AA): the start page, every kind of result (text,
  tree, table, Excel with tabs) and the licenses page, in light and dark mode. A new view or state gets a case
  there. The start page and an example result are also checked at phone width. Text colours keep 4.5:1 on every
  background they appear on (the red of side A is `#b24444` in light mode, `#f38787` in dark mode, for that reason). The check waits until
  running transitions end, so it sees the final colours.
- **Keyboard**: everything clickable is a `button` or a form control; `n` / `p` step through the changes in every
  view (`useChangeKeys`, ignored while typing in a field); the scroll areas (the change lists too) are focusable with a
  label that names the keys; a control that disappears when clicked (a fold) moves the focus to its scroll area
  (`preventScroll`); the text view has its own cursor (see "Streaming view"); sheet tabs follow the ARIA tabs pattern (one
  tab stop, arrow keys / Home / End).
- **Roles**: the table grid is a `role="table"` (not `grid`: it has no cell-by-cell keyboard model) with
  `aria-rowcount` / `aria-rowindex` / `aria-colindex`, since only a window of rows and columns is in the DOM;
  clickable cells hold a button inside the `cell`.
- **Light / dark**: the system's `prefers-color-scheme` until the header toggle sets one, which `theme.ts` keeps in
  `localStorage` (the word "light" or "dark" only). The mode in effect is `data-theme` on `<html>`, set before
  the first render; the dark colours are `:root[data-theme='dark']`, and a media-query fallback paints the dark
  background before the script runs (no white flash). Canvases read their colours when they draw and redraw when
  the mode changes (`useColorScheme`, which follows the toggle and the system). e2e tests pick a mode with
  Playwright's `colorScheme` (no choice stored, so the system's applies).
- Not planned: force-directed graphs, Venn diagrams, sunbursts, 3D.

### Design

- **Two colours only** (besides greys): red `#ef5b5b` (brand, accent, side A) and blue `#508991` (side B). Nothing
  else gets a colour of its own - errors use the A colour, search hits are grey, the charts use `--accent` and the
  change colours, and even the browser's blue clear button in search fields is replaced by a grey one. Open select
  lists use customizable select (`appearance: base-select`, in `@supports`) where available (Chromium): chosen
  entry grey, entry under the pointer `--hover` with white text; other browsers keep their native list (system
  highlight colour). A new element picks from these tokens.
- **Tokens** (`:root` in `ui/styles.css`): colours (`--bg`, `--fg`, `--muted`, `--border`, `--surface`, `--accent`
  for outlines, focus and charts, `--accent-fill` / `--accent-fill-fg` where white text sits on the red,
  `--accent-text` for other text in the red, `--link`, `--button-bg` / `--button-border` / `--button-pressed`,
  `--hover` / `--hover-fg`, `--accent-hover` / `--accent-hover-fg`, `--brand` (charts), `--wordmark-from` /
  `--wordmark-to`, the change colours,
  `--hit` / `--hit-current`), spacing `--space-1..6`, type `--text-xs/s/m/base/l`, radii `--radius-s/m/l`,
  `--control-height`, `--duration`, `--shadow`. New CSS uses them instead of literal values; dark mode only
  overrides colours. Dark mode is a dark grey (`--bg` `#242424`, `--surface` `#2e2e2e`), not black.
- **Exact or closest passing**: the two colours are used exactly wherever no text sits on them -
  `--accent` (outlines, focus, charts, bars; 3.3:1 on white, enough for non-text), the icicle and the tints below. Text on them is white, and white on `#ef5b5b` is only 3.3:1 (on `#508991` 3.9:1), so where white
  text sits on the red the closest shade with 4.5:1 is used: `--accent-fill` / `--hover` `#c94c4c` (16 % black
  mixed in). Coloured text uses the closest shades with 4.5:1 on `--bg`, `--surface` and both change backgrounds:
  `--accent-text` / `--changed-a` `#b24444` / `#f38787`, `--changed-b` / `--same` `#417076` / `#85adb3`, links
  (`--link`, only on `--bg` / `--surface`) `#c24a4a` / `#f06a6a`. Shades are the exact colour mixed with black
  (light) or white (dark), so they keep its hue.
- **Brand**: the only exception to the two colours. The wordmark is "deltastic" in a left-to-right gradient
  from coral (`--wordmark-from`, the palette's red: `#ef5b5b` / `#f27474`) to magenta (`--wordmark-to`, `#c0307f` /
  `#e266ad`), mixed `in oklch` so the middle stays clear (an sRGB declaration before it as the fallback) - the
  user's choice over the earlier `#ff0059` to blue, whose pink clashed with the coral UI and whose middle went
  muddy violet. Large bold text, so 3:1 suffices: 3.3:1 / 5.3:1 on white, 5.6:1 / 5.0:1 on `#242424`. Plain
  `CanvasText` under `forced-colors`; no icon in the header. System fonts only. `docs/logo.svg` is the same
  wordmark (SVG gradients mix in sRGB, so it has the OKLCH midpoints `#da436e` / `#ed6b90` as an explicit stop);
  the favicon (`public/favicon.svg`) a lowercase "d" in the dark gradient on a dark grey (`#242424`) rounded
  square, drawn as a circle and a stem (no font: fonts in SVG favicons are unreliable).
- **Change colours**: `--bg-a` / `--bg-b` for changed lines, cells and list snippets; the stronger `--word-a` /
  `--word-b` for changed words and the values in the change tree. They are the exact colours mixed into the page
  background, so they share their hue: lines light red 12 % / blue 18 %, dark 25 %; words light red 50 % / blue
  60 %, dark red 67 % / blue 75 % - in dark mode as strong as 4.5:1 for `--fg` on them allows.
  `--changed-a` / `--changed-b` / `--accent-text` as text keep 4.5:1 on `--bg`, `--surface` and both change
  backgrounds - check that (axe) when touching any of them.
- **Buttons** are grey (`--button-bg`; `secondary` and chips outlined) and turn red (`--hover` `#c94c4c`, white
  text) only on hover; a pressed toggle is a darker grey, a pressed chip a `--fg` outline - so red on a button
  means hover, with one exception: the main button (`primary`: "Compare" and "Clear"; "Cancel" stays
  `secondary`) is `--accent-fill` as soon as it can act and a darker shade on hover (`--accent-hover` `#a74040`), white text in both modes; disabled it is grey. Charts
  like the icicle use at most 40 % of `--brand` over the surface, with `--fg`
  text. A plain `<button>` is the primary one; `secondary`, `link`, `chip`, `swap` and the others are classes. Tabs (`role="tab"`) and toggles (`aria-pressed`) are styled where they are used and
  are excluded from the primary hover / disabled rules - a plain button inside a new tab bar or segmented control
  needs the same. One option is marked: "Compare by structure / as text" decides most about the result, so its
  select has a 2 px `--accent` border and a hint below it (`key-setting`, `aria-describedby`) - keep that for this
  one setting, or the mark stops meaning anything.
- **Layout**: a top-to-bottom flow (header, slots, one full-width main button, empty page or options, result); the
  header gets compact once a result is shown (`onResultShown`). The main button is "Compare", "Cancel" while a
  comparison runs, and "Clear" (both sides and the result, back to the empty page; the options stay) while the
  result shows exactly the current inputs and settings - editing a side turns it back into "Compare", emptying a
  side ("Clear text", "Remove file", deleting the text) drops the result (`changeSlot` in `ComparePage`). It is one
  element, and a click does what it said when the pointer pressed it: pressing it leaves a text option, which may
  re-run the comparison, so typing an option and clicking "Clear" still clears. Changing options re-runs only a
  shown or running comparison, not a cancelled or failed one. Any slot change or swap drops the large-file
  warning. A file dropped beside the slots is ignored (`guardFileDrops` in `App`), instead of the browser opening it.
  The headline starts over without a reload: `App` re-keys `ComparePage` (empty sides, no result, default
  options - except "Compare by structure / as text", which is kept in `localStorage` once chosen (`compareMode.ts`),
  like the colour scheme; the worker is terminated by the unmount). One breakpoint, `max-width: 40rem`: slots stack (the swap icon turns), the toolbars
  wrap. No page scrolls sideways on a phone (`e2e/start.spec.ts`): wide content lives in its own scroll region,
  and a scroll region that holds `.visually-hidden` text is `position: relative` (otherwise the absolutely
  positioned text escapes it and widens the page). That test runs twice: with the system fonts and with wider ones
  (Verdana / Courier New, close to Linux's DejaVu fonts), because CI runs on Linux and a layout that fits only with
  Segoe UI / Consolas fails there. A `@media` block must come after the rules it overrides (same specificity: the
  later rule wins). Columns sized in `ch` are measured in the element's own font: the head rows of the change
  lists keep the rows' `--mono` on the grid and set `--sans` only on their labels, so head and rows line up.
- **Empty page**: `Welcome` in `ComparePage` says what the tool does and offers four synthetic examples
  (`ui/examples.ts`: text, JSON with a +5 % pattern, re-sorted CSV, an XML catalog with a book inserted at the
  top - match by `@id`); it disappears once a side has input.
- **Motion**: short colour transitions on controls, none under `prefers-reduced-motion`. Focus is a visible ring
  (`:focus-visible`) on everything except text fields: they have a single border instead, `--accent` on hover and
  doubled (border + inset ring) while focused, so no second line appears around them. The file slots use the same
  `--space-3` between label row, box and buttons as around them.

## Limits & performance

Target: **two 50 MB files per format on a desktop browser** (Excel lower, see below) without freezing the tab.
Everything runs on the user's machine, so hosted and local behave the same: the limit is their RAM.

What breaks first, in order - design against these, not against the string length limit (~512 M characters in
V8, far away):

1. **Memory of parsed structures.** `JSON.parse` / XML parsing yields roughly 3-10x the file size in objects
   (150-500 MB per 50 MB file). Desktop Chrome caps the JS heap at around 4 GB; mobile browsers, especially
   iOS Safari, kill tabs far earlier. Never hold more copies than needed. **Excel is the worst case**: an `.xlsx`
   is a zip, and its sheet XML is ~20 times larger than the file - hence a separate limit on what it unpacks to.
2. **Diff complexity.** Myers line diff is O(N*D): fine for large files with few differences, endless for large
   files that mostly differ - the sequence diff has a work budget and falls back to a coarser (inexact) result.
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
- **Benchmarks**: `bench/` generates synthetic files per format (few and many differences, and a worst case) and
  measures time and retained memory (`npm run bench`, Node with type stripping, importing `src/core` directly).
  Re-run it when changing a parser or a diff algorithm, and adjust the limits from the results. Files are generated
  in memory; if a generator ever writes files, they go to `bench/out/` (git-ignored).
- **Reformat, measured** (M2; Node 24, `npm run bench:reformat`): 50 MiB of minified JSON pretty-printed in
  ~2 s (5.5 M lines, ~240 MiB kept), canonical ~3.5 s; XML ~2.4 s / ~3.2 s (3.2 M lines, ~160 MiB); CSV ~1.3 s
  per record or field per line, ~1.9 s aligned. Pretty-printing streams, so the text limits apply; canonical and
  aligned CSV are limited to 25 MB per file.
- **Tree, measured** (M3; Node 24, `npm run bench:tree`, records with every price +5 %, 1 % removed / added):
  50 MiB per side parse ~4.5 s (both), diff ~6 s by position (~0.9 M changes - elements after an insertion are
  paired with their neighbours, hence the key suggestion) or ~5.5 s by key with moves (~0.5 M changes), change tree
  ~2-3 s, patterns + suggestions ~1-2 s, ~1.9 GiB kept (~40 bytes per byte of JSON). 10 MiB: ~2.5 s in all,
  ~400 MiB. XML (M4, the same records as elements with attributes): 50 MiB per side parse ~6 s (tokenizer ~1 s
  per side, the rest building and converting), ~1.5 GiB kept (~30 bytes per byte). This set a 60 MiB limit per
  file at first; it is now a value budget (next point). The XML parser keeps no whitespace between child elements,
  copies long texts and frees A's parsed elements once they are converted: 50 MiB of pretty-printed XML per side,
  parsed state -25 % (617 -> 462 MiB per side), peak with both parsed 1,234 -> 931 MiB.
- **Tree, real data** (a 264 MB pretty-printed JSON array of 50k records, ~126 keys each, 9.2 M values; B with 1 %
  changed, 0.5 % removed / added; Node 24 and Chromium with the limit lifted): the heap depends on the number of
  values far more than on bytes - ~100 bytes per value in Node, ~1,450 changes add little, and even 75k changes
  (every record changed) only ~50 MiB. Node: parse ~6 s per side, diff ~9-11 s, ~2.2 GiB kept. Chromium: result
  after ~20-26 s, renderer peak ~2.3-2.9 GB (heap limit ~3.5 GiB), match by key ~27 s, Structure 2 s, JSON Patch
  ~6 s. So the 60 MiB limit was far too low for files like this, and a byte limit is the wrong measure: dense
  minified JSON of small values has several times more values per byte. Both parsers share keys and short values
  and copy long numbers (`core/formats/pool.ts`, `StringPool`): a string read from the input is a view into its
  chunk in V8 (13+ characters), so every key or long number kept a chunk of the file alive. On this file heap after
  parsing -28 % (1,152 -> 830 MiB per side), process memory -44 %, parsing ~1.5 s slower per side (the user
  prefers memory over a few seconds); `bench:tree` -12 % heap for JSON and XML. Deriving `JsonScalar.type` /
  `kind` from getters (-7 to -15 % heap, but the diff ~40-70 % slower) was measured and rejected.
- **Tree budget** (`LIMITS.tree`, `TreeBudget` in `core/model/budget.ts`): both files together may hold **22 M
  units** - one per value (JSON: every node; XML: every element and attribute), **5 per change** (Node: ~100-145
  bytes of heap per value, a change with its view ~750). The parsers and `diffTrees` take from it and throw a
  `BudgetError` once it is used up; the worker then compares the files as text, with the reason shown. Above
  `hardBytes` (400 MB per file) they are not even parsed. Chromium: a real pair of JSON exports (18.4 M values,
  ~1,500 changes) ~22 s, renderer peak ~1.6 GB; dense synthetic records just under the budget (2 x 120 MB, 21.6 M values,
  12k changes) ~48 s, peak ~2.2 GB; just over it (2 x 130 MB) the budget runs out while reading B, and the text
  result comes after ~54 s in all, peak ~2.3 GB. The peaks are about those of the old 60 MiB limit (50 MiB of
  dense JSON per side ~1.9 GiB). The large-file warning no longer says JSON / XML files are compared from an index
  when they are to be compared by structure.
- **Table, measured** (M5; Node 24, `npm run bench:table`, six columns, every price +5 %, 1 % removed / added):
  50 MiB of CSV per side read + diff ~4.6 s by position, ~2.9 s by key (B re-sorted), ~670 MiB kept (~13 bytes per
  byte); 10 MiB ~0.5 s, ~135 MiB. Hence `LIMITS.table.hardBytes` = 100 MB per file.
- **Excel, measured** (M5; `npm run bench:xlsx`, the same records with a date column, rows by key): ~20 MiB of
  sheet XML per second (the XML tokenizer is most of it), ~1.2 bytes of heap per unpacked byte. 400k rows per side
  (13.6 MiB files, 256 MiB unpacked): ~13 s, ~290 MiB kept. `LIMITS.xlsx`: a warning above 10 MB per file, refused
  above 50 MB, and at most 500 MB unpacked for both sides (~800k rows of six columns, ~25 s, ~600 MiB) - the
  real limit, since files compress very differently.
- **Text, measured** (M1; Node 24 and Chromium on a desktop): in memory, two 150 MiB files: read ~2 s, diff ~6 s
  (also in the worst case, thanks to the budget), ~300 MiB kept in the worker (about one byte per byte of input for
  ASCII text; non-Latin-1 text needs about twice that). Chromium: two 140 MiB files ~7 s to the first rows, jumping
  to a change ~50 ms.
- **Text in index mode, measured** (M8; `npm run bench -- --index 200`): two 200 MiB files (4 M lines each): read +
  diff ~5.5 s, peak ~190 MiB live in the worker (after GC; with 20 % of the lines changed ~200 MiB, nothing in
  common ~250 MiB), a page of rows ~1-2 ms, a search ~3 s (it reads both files again). Kept after the diff: ~9
  bytes per line plus the diff blocks (with 20 % changed the blocks dominate, ~330 MiB). Chromium: two 234 MB
  files ~7.5 s to the first rows, jumping to a change ~40 ms, a search ~4 s. Hence `LIMITS.text`: a warning above
  25 MB, index mode above **50 MB**, byte comparison above **1.25 GB** per file.
- **Text in index mode, 1 GiB** (Chromium, limit raised from 500 MiB): two 1 GiB JSON files with ~2 KB lines (740k
  lines, ~1,500 changes) ~21 s to the result, renderer peak ~400 MiB, a search across both ~11 s. Worst case,
  two 1 GiB files of 20.5 M short lines (~50 bytes) with 20 % changed (3.3 M changes): ~36 s, rows 1.4 s later,
  search ~13 s, renderer peak ~3 GB (Node: ~30 s, ~750 MiB RSS - the typed arrays are outside the JS heap). Hence
  1.25 GB per file (room above 1 GiB; offsets are `Uint32`, so never above 4 GiB).

### Index mode

Text files above `LIMITS.text.indexBytes` (50 MB) are compared without holding their text
(`core/formats/text/indexed.ts`, `compareIndexedFiles` in `core/diff/text/compare.ts`):

- **One streaming pass per file**: decoded in 1 MiB chunks with the same encoding rules as `readText` (BOM, strict
  UTF-8, windows-1252) and split by the same `LineSplitter` (with an `onLine` callback instead of keeping lines).
  Per line only its **byte offset** (`Uint32Array`, hence files below 4 GiB; found in the raw bytes - CR / LF
  bytes, UTF-16 code units - so invalid bytes decoded as U+FFFD can't shift them), its line ending and a **64-bit hash of its key**
  (`normalizeLine` with the options: whitespace, case, line endings) are kept. The final offset must equal the file
  size, or the index throws instead of showing shifted lines. Lines over 1 Mi characters are hashed in pieces
  (`LongLineKey` in `core/formats/text/key.ts`, the same hash as `normalizeLine`), never joined.
- **Interning** (`internHashes`): an open-addressing table over the hashes of both files (8 bytes per slot, at most
  70 % full); a line's id is its slot, written over the low hash lane in place, then the table is dropped. Two
  different lines with the same 64-bit hash would count as equal - about 1 in 2 million for 8 million distinct
  lines, accepted and documented.
- **The diff** is the normal sequence diff on the ids; with `idCount` set, large ranges find unique lines with a
  typed array instead of a Map (also used for texts in memory).
- **Reading back**: views get lines through `LineSource` (`core/formats/text/source.ts`): `MemoryLines` (a string
  array) or `IndexedLines`, which reads blocks of up to 256 lines and 4 MiB by their offsets (`blob.slice`, decoded and split
  again), keeps at most 64 blocks / 32 MiB and reads a line only up to 1 MiB (`READ_LIMITS`); such rows carry
  `partial` and an estimated `cut`. `lines()` may return fewer lines than asked for; a failed read is not cached.
  `chunks()` streams all lines in ~4 MiB pieces for the search, which sees only the first 1 MiB of a longer line.
- **No Reformat** in index mode: a formatted text has no byte offsets in the file. Files that would be reformatted
  stay in memory up to `LIMITS.reformat.prettyBytes` (150 MB); above it Reformat is off with reason `too-large`
  and a hint. The summary has `indexed: true`, shown as a note.
- **Not done**: a node index for JSON / XML (path, byte range, subtree hash per node). Larger JSON / XML than
  the tree budget (or `LIMITS.tree.hardBytes`) is compared as text - in index mode above 50 MB - which covers "what changed where" for
  big files; a structural index would need a streaming JSON / XML lexer that records byte ranges, and the tree diff
  would have to read subtrees back. Revisit if large structural comparisons are asked for.

### Streaming view

- **The worker owns the data, the UI requests pages**: lines of the text diff, children of a tree node, rows /
  columns of a table - and gets exactly that slice with its diff annotations. Scrolling, expanding and ruler jumps
  are requests. The UI keeps the visible window plus a small cache.
- A view scrolls to the current change once per change; a new layout or a scroll never scrolls back to it.
  Viewports and rows of the windowed lists use `overflow: clip`, never `hidden`: a hidden box is a scroll container,
  and a focused button would scroll it out of step with the list.
- Sizes use decimal units (`formatBytes`: 1 KB = 1,000 B, rounded before the unit is picked), like the limits and
  file managers; byte positions read "byte N (offset N-1)".
- **The text view** (`ui/text/TextDiffView.tsx`) is one windowed view for every size: the worker builds a
  `TextLayout` (rows of the current mode, folds, expanded blocks) and answers `rows` / `ruler` / `navigate` /
  `lineDetail`; the UI keeps a row cache per layout (a new layout id starts a new cache) and renders only the
  visible rows. Fixed row height (20 px, `ROW_HEIGHT` = `.row` in CSS), a sticky viewport and a spacer; above
  ~8 M px the scrollbar is scaled (browsers cap element heights). "Changes only" is the default (3 lines of
  context, folds expand on click), "Show all lines" disables folding. Rows cut lines at 1,000 characters; the
  line detail panel shows up to 200,000 with the word diff.
- **Horizontal scrolling** is one shared offset for the text columns (`--scroll-x` on the rows, line numbers stay):
  a scrollbar under the diff, horizontal / shift+wheel and `←` / `→`. Its range comes from the longest line
  (`TextSideInfo.longestLine`, capped at the row cut) and the widest rendered row.
- **Keyboard**: the diff has a cursor row (`↑` `↓` PgUp PgDn Home End; Enter opens a fold or the line detail, which
  then follows the cursor; Esc closes it); `n` / `p` jump between changes, `/` or Ctrl+F (inside the diff) focus
  the search, Enter / Shift+Enter or F3 / Shift+F3 step through hits. Browser find can't see unrendered rows -
  that's why Ctrl+F is taken over inside the diff.
- **Search** runs in the worker (`core/diff/text/search.ts`): plain text, optionally case-sensitive, over both
  files. Hits are kept as typed arrays in diff order - block, line offset, side - so they don't depend on the
  layout: "hit k of N" stays the same when folds open; an unchanged line counts once. The order inside a replaced
  block follows the view mode (side by side: A1 B1 A2 B2; unified: A1 A2 B1 B2). A hit inside a fold expands it.
  Highlighting the matches in the visible rows happens in the UI (`ui/text/highlight.ts`, same matching rules).
  No regular expressions: a catastrophic pattern would block the worker in one uninterruptible call.
- **"Changed values"** (`ChangesList`, below the diff): one line per change with its kind (modified / removed /
  added - the same words as the summary), its line ranges and only the changed words plus a little context
  (`core/diff/text/changes.ts`), windowed and paged like the diff. Filter chips show the count per kind and filter
  the list in the worker; a change keeps its number in every filter. Clicking one shows it in the diff, and the
  current change is highlighted there.
- **Inputs**: one box per side - paste or type text into it, or drop a file onto it ("Choose a file…" below it
  does the same). A chosen file replaces the text box until "Remove file"; the text is kept meanwhile. The slot
  state (`SlotState` in `ui/inputs.ts`: mode, file and text) lives in `ComparePage`, so "swap" swaps whole sides.
  Empty text counts as no input. Only file drags are intercepted; dragging selected text into the box works as
  usual. e2e tests set files with `chooseFile` (`e2e/helpers.ts`, the hidden input labelled "File for side A/B").
- If CodeMirror is added for small files (open question, see "Stack"), it shares decorations and shortcuts with
  the own text view.
- **Progressive results**: changes are posted in throttled batches (at most every ~100 ms); counts, ruler and
  pattern groups fill in live. Results that can change until both sides are read (removed vs. moved in a keyed
  diff) are marked provisional.
- **Large intermediate output** (Reformat of large inputs) goes to the Origin Private File System, never to the
  network; check the quota first, delete it after the comparison and clean up leftovers on start. Not needed yet:
  the formatted lines replace the raw ones in the worker, so Reformat costs no extra memory; it becomes relevant
  with index mode, where the worker keeps no lines.
- **Index mode** for text: see "Index mode". The same per node (path, byte range, subtree hash from a streaming
  lexer) for JSON / XML is not built: only if benchmarks call for it.

### Worker protocol

Plain `postMessage` with an own typed protocol - **no Comlink**. The protocol *is* the streaming design: dropping
stale page requests, priorities, throttled batches and the cost of every message (copied vs. transferred) must be
explicit, not hidden behind RPC proxies. Messages are plain data, so the handlers are testable without a worker
and reusable with Node `worker_threads` (CLI).

`src/worker/protocol.ts` holds the message types, shared by UI and worker. Request types are declared once, in a
map from type to params and result; client and dispatcher are typed from it:

```ts
type DeltasticRequests = {
  compare: { params: { a; b; names; options; reformat; structure: StructureSettings }; result: CompareResult }; // work
  // CompareResult: { kind: 'text'; summary; reformat; structureError } | { kind: 'tree'; summary }
  //   | { kind: 'table'; summary } | { kind: 'bytes'; reason; problem }
  layout: { params: { mode; context; expanded }; result: LayoutInfo };    // page: rebuilds rows, new layoutId
  rows: { params: { layoutId; from; count }; result: { from; rows: Row[] } };   // page, key 'rows'
  ruler / navigate / lineDetail / changeRow / changes / searchHit / formatted: ...   // page
  search: { params: { query; caseSensitive }; result: { searchId; total } };    // work, key 'search'
  treeLayout / treeRows / treeRuler / treeNodeOf / treeRowOf / treeChanges / treeCounts: ...  // page (tree view)
  treePatterns / treeValues / treeSchema / treeSelect / treeMoves / treeExport: ...   // work
  tableLayout / tableRows / tableRuler / tableColumns / tableLocate / tableChanges / tableCounts: ...
                                                                                 // page (table view)
  tablePatterns / tableValues / tableColumnStats / tableMoves / tableHeatmap / tableExport / tableSheet: ... // work
};

type ClientMessage =                                  // UI -> worker
  | { kind: 'request'; id: number; type: string; params: unknown; key?: string }
  | { kind: 'cancel'; target: number };

type WorkerMessage =                                  // worker -> UI; every request ends with response or error
  | { kind: 'response'; id: number; result: unknown }
  | { kind: 'error'; id: number; code: 'superseded' | 'cancelled' | 'failed'; message: string }
  | { kind: 'progress'; id: number; phase: string; done: number; total: number };
  // later (tree / table diff): { kind: 'changes'; batch; provisional } - throttled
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
- **Requests for an old layout fail as `superseded`** (`StaleError` in `handlers.ts`): a `rows` request that races a
  view switch is dropped, not answered with rows of the wrong layout.
- **Progress (and later change batches) is throttled** in one place (at most every ~100 ms, the final report is
  always sent); large results use transferables (`withTransfer(value, buffers)`).
- A comparison is cancelled with `worker.terminate()` (frees all memory); `cancel` only stops a single request.
  A crashed worker (an uncaught error, out of memory) is terminated as well: pending and later requests reject
  with `crashed`, and `onCrash` shows the failure, also after a result.
  Every comparison runs in a fresh worker.

## Hosting & release

- GitHub Actions (`.github/workflows/ci.yml`) on pushes to `main`, `v*` tags and pull requests: lint, typecheck,
  unit tests, build (with the license check) and the Playwright tests - all with `DELTASTIC_BASE=/deltastic/` and
  `DELTASTIC_OFFICIAL=true`, so the tested build is the deployed one. For a `v*` tag the same `dist/` is deployed to GitHub Pages - like the
  Docker image, so the hosted app is always a release - and only **opt-in**: when the repository variable
  `DEPLOY_PAGES` is `true`, Pages source is "GitHub Actions" and the `github-pages` environment allows `v*` tags
  (by default it allows only the default branch). Nothing is published before the app is finished and reviewed.
- Every action is pinned to a commit SHA (with `# vX.Y.Z` after it), since a tag can be moved;
  `.github/dependabot.yml` proposes updates once a month as one pull request.
- A **Docker image** for self-hosting (`Dockerfile`, `docker/`): the app built in a `node:24-alpine` stage (on the
  build platform - the output is the same static files for every image platform), served by
  `nginxinc/nginx-unprivileged` on port 8080 with base path `/`. nginx adds the headers a `<meta>` CSP can't
  express (`frame-ancestors 'none'`, `nosniff`, `no-referrer`, COOP, Permissions-Policy; `docker/headers.conf`,
  included in every location because nginx doesn't inherit `add_header`), caches `/assets/` for good and
  revalidates the rest. `.github/workflows/docker.yml` builds the image on every push / PR and runs **the whole
  e2e suite against the container** (`DELTASTIC_E2E_SERVER=external` makes Playwright use what already serves port
  4173). It **publishes** to `ghcr.io/fabelhaft-io/deltastic` (amd64 + arm64; tags `X.Y.Z`, `X.Y`, `latest` for
  non-pre-releases) **only for a `v*` tag** - nothing is published before a release is tagged.
- Both serve the same app - see principle 2; only the official instance has the operator's pages (below).
- The **imprint** (`#/imprint`, `ImprintPage.tsx`) and the **privacy policy** (`#/privacy`, `PrivacyPage.tsx`),
  both linked in the footer, in English and German (the German version applies, and both versions must say the
  same), are what German law requires (§ 5 DDG, GDPR Art. 13); both take the operator from `Operator.tsx`. The
  privacy policy states what the code does - files only in the browser, the colour scheme and
  the compare mode in `localStorage`, server logs only at the host (GitHub Pages): a new kind of storage, request or
  third-party content, or another host, needs it updated. Both name the operator and the host, so they are only
  in the **official build** (`DELTASTIC_OFFICIAL=true`, set in `ci.yml` only when the repository is
  `fabelhaft-io/deltastic`, so a fork running the same workflow doesn't publish them; `src/ui/official.ts`): the build replaces
  the constant with a literal, so in every other build - the Docker image, `npm run build`, forks - the routes,
  the footer links and the pages themselves (the operator's address included) are not in the bundle at all, not
  just hidden (e2e: `start.spec.ts` reads the scripts). Whoever runs deltastic publicly adds their own. The
  **support link** (Ko-fi, `OPERATOR_SUPPORT` in `Operator.tsx`) goes the same way: a small "☕ Support" pill in
  the header next to the light / dark switch (on a phone just the cup, round like the switch) and "Buy me a coffee"
  in the footer, both in the official build only, plain links (no Ko-fi widget - it would load a third-party script, which the CSP forbids
  and principle 3 rules out), named in the privacy policy's "Links" section. Not "Spende" / "donate": in Germany
  that suggests a tax-deductible donation to a charity. `.github/FUNDING.yml` is the "Sponsor" button on the
  repository page (Ko-fi; GitHub Sponsors can be added there).
- The footer ends with **"More from fabelhaft"**, the overview of the family's tools at
  <https://fabelhaft-io.github.io/overview/> (repo `fabelhaft-io/overview`; in every build, like the GitHub link):
  a red button (`--accent-fill`) below the links, as wide as its text, below 48rem as wide as the page - the same
  as in overthyme, there in its green.
- Before the first release: a new ghcr.io package is **private** - make it public in the package settings after
  the first publish, or `docker run ghcr.io/fabelhaft-io/deltastic` fails for everyone else. On Pages, all project
  sites of `fabelhaft-io` share the origin `fabelhaft-io.github.io` (storage, permissions) and Pages can't send
  `frame-ancestors`: a custom domain gives the app its own origin. Pages from a private repository needs a paid
  plan.

## Not now (roadmap)

- More than two versions (history of one record over time): that is the sibling project **overthyme**
  (`fabelhaft-io/overthyme`), which follows one record through many files, also browser-only - not a feature of
  this app. It may copy code from `core/` (see its `CLAUDE.md`, "Code from deltastic").
- Database sources such as SQL Server temporal tables: they need a server and must not go into this browser app
  (principle 1).
- A CLI on top of `core/` (diff in CI, output as JSON).

## Naming

The project is called `deltastic` (lowercase in code, package names, URLs and images; "deltastic" in texts).
The unscoped npm name `deltastic` is free: publish under it (e.g. `deltastic` for a CLI, `@deltastic/core` if the
core is ever published separately).
