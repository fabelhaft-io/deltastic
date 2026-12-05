# deltastic

Compare two files in your browser - **text, CSV, JSON, JSON5, XML and Excel** - and see what actually changed:
not just which lines differ, but which keys, elements and cells.

> **Status: early development.** Text diffs work (side by side / unified, word diff, files up to 150 MB), JSON,
> JSON5, XML and CSV can be reformatted before comparing, JSON, JSON5 and XML are compared by structure (tree,
> change list, change patterns, export as JSON, CSV or - for JSON - JSON Patch), and CSV / TSV and Excel files are
> compared as tables (rows matched by key, changed cells, one tab per sheet, patterns per column, a heatmap). This
> README describes what the tool is meant to become; features marked as planned don't exist yet.

## Why

Line-based diff tools are great for code, but on structured data they produce noise: a JSON object with its keys
in a different order, a reformatted XML file or a re-sorted Excel sheet all show up as "everything changed".
deltastic parses both files, normalizes them and compares their **structure**:

```
$.items[3].price          12.50  ->  13.00
$.items[7]                added
/catalog/book[@id="b42"]  @lang  "de"  ->  "en"
Sheet1 / row "4711" / Stock   12  ->  0
```

## Your files never leave your machine

Everything - reading, parsing, comparing, rendering - happens in your browser. There is no server that receives
your files, not even on the hosted version: it is the same static build you can run locally. The page ships a
Content Security Policy that forbids network requests (`connect-src 'none'`), so this can be verified in the
browser's developer tools instead of taken on trust. There is no tracking and no analytics.

## Formats (planned)

| Format              | Compared as                          | Options                                                                  |
| ------------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| Text (any file)     | lines, with word-level highlights    | ignore whitespace, case, line endings                                    |
| JSON                | tree (key order never matters)       | ignore paths, match arrays by position / as a set / by a key field       |
| JSON5               | tree, same as JSON                   | same as JSON; comments and formatting are not compared                   |
| XML                 | tree of elements and attributes      | ignore paths, whitespace, namespaces, match repeated elements by a key   |
| CSV / TSV           | table                                | delimiter, header row, key column(s) to match rows                       |
| Excel (`.xlsx`)     | one table per sheet                  | header row, key column(s) to match rows, compare values or formulas      |

- JSON and JSON5 can be compared with each other (both become the same tree).
- Every file can also be compared as plain text - with **Reformat** (below).

## Reformat: readable text diffs for minified files

Most diff tools give up on minified JSON or XML: the whole file is one line, so "line 1 changed" is all you get.
deltastic can **reformat both files with identical settings** before comparing them - pretty-printed, or
*canonical* (keys and attributes sorted, number and escape notation unified) - so every change lands on its own
line, and files that only differ in formatting show no differences at all. Works for JSON, JSON5, XML and CSV;
minified files are detected automatically.

## Views (planned)

- **Side by side** - both files next to each other, changes highlighted
- **Tree** - the merged structure, collapsed to what changed
- **Table** - for CSV and Excel sheets: rows matched by key, changed cells highlighted, added / removed rows marked
- **Change list** - one line per change (path, old value, new value), exportable as JSON, CSV or JSON Patch
  (RFC 6902)

## Getting started

### Hosted

Coming soon.

### Locally

Requires [Node.js](https://nodejs.org/) (current LTS).

```bash
git clone https://github.com/fabelhaft-io/deltastic.git
cd deltastic
npm install
npm run dev
```

Then open the URL printed in the terminal.

### Docker (planned)

```bash
docker run --rm -p 8080:8080 ghcr.io/fabelhaft-io/deltastic
```

## Contributing

```bash
npm test                          # unit tests
npm run lint && npm run typecheck
npm run build                     # production build into dist/
npx playwright install chromium   # once
npm run test:e2e                  # browser tests against the build, incl. the "no network requests" checks
```

Issues and pull requests are welcome. Architecture, conventions and design decisions are described in
[CLAUDE.md](CLAUDE.md). Test fixtures must be synthetic: never commit real customer or company data.

## License

[Apache License 2.0](LICENSE) - see also [NOTICE](NOTICE). The license grants no rights to the name
"deltastic": forks are welcome, but please give them their own name.
