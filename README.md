# <img src="docs/logo.svg" alt="deltastic" width="220" height="56">

Compare two files in your browser - **text, CSV, JSON, JSON5, XML and Excel** - and see what actually changed:
not just which lines differ, but which keys, elements and cells.

deltastic is free and open source. If it saves you time, you can [buy me a coffee on Ko-fi](https://ko-fi.com/lucasbrandenburg) ☕

You don't need to install anything, just open the [hosted version](https://fabelhaft-io.github.io/deltastic/ ) in your browser.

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
your files, not even on the hosted version: it is the same app you can run locally. The page ships a
Content Security Policy that forbids sending data anywhere (fetch, XHR, WebSocket, beacons: `connect-src 'none'`)
and loads nothing but the app's own files, so this can be verified in the browser's developer tools instead of
taken on trust. There is no tracking and no analytics.

## Formats

| Format          | Compared as                       | Options                                                                                 |
| --------------- | --------------------------------- | --------------------------------------------------------------------------------------- |
| Text (any file) | lines, with word-level highlights | ignore whitespace, case, line endings                                                   |
| JSON            | tree (key order never matters)    | ignore paths, key case, empty = missing; arrays by position, as a set or by a key field |
| JSON5           | tree, same as JSON                | same as JSON; comments and formatting are not compared                                  |
| XML             | tree of elements and attributes   | ignore paths, keep or strip namespaces, match repeated elements by a key                |
| CSV / TSV       | table                             | header row, key column(s) to match rows, ignore columns, case, spaces                   |
| Excel (`.xlsx`) | one table per sheet               | the same as CSV; compare values or formulas                                             |

- JSON and JSON5 can be compared with each other (both become the same tree).
- If rows or array elements were inserted or re-sorted, deltastic notices a column or field that identifies them
  and offers to match by it ("Match rows by sku").
- Every file can also be compared as plain text - with **Reformat** (below); Excel sheets as tab-separated text.

## Reformat: readable text diffs for minified files

Most diff tools give up on minified JSON or XML: the whole file is one line, so "line 1 changed" is all you get.
deltastic can **reformat both files with identical settings** before comparing them - pretty-printed, or
*canonical* (keys and attributes sorted, number and escape notation unified) - so every change lands on its own
line, and files that only differ in formatting show no differences at all. Works for JSON, JSON5, XML and CSV;
minified files are detected automatically.

## Views

- **Side by side / unified** - both files next to each other, changed words highlighted, unchanged lines folded,
  search, an overview ruler
- **Tree** - the merged structure, collapsed to what changed
- **Table** - for CSV and Excel sheets: rows matched by key, changed cells highlighted, added / removed rows and
  columns marked, a heatmap of where the changes are, one tab per sheet
- **Patterns** - changes grouped by path or column, with what they have in common: "all +5.0 %",
  `"toys" → "games"`
- **Analysis** - for a pattern, what its values look like (differences as a histogram, old against new, flows from
  old to new values); the structure of both files as an icicle chart and a schema side by side; statistics per
  table column; where re-ordered elements or rows went. Choosing a pattern, path or column filters the change list
- **Change list** - one line per change (path or row and column, old value, new value), exportable as JSON, CSV
  or, for JSON, JSON Patch (RFC 6902)
- **Changed elements** - for JSON, a file of A and one of B with only what changed: every record (array element)
  with a change inside, complete, in the shape of the original document

![Two JSON files compared by structure: the change patterns "all +5.0 %" and "toys" to "games", the tree of changes and the change list](docs/screenshots/tree.png)

![Two CSV files with re-sorted rows matched by the sku column: two changed cells, one added and one removed row](docs/screenshots/table.png)

![Two text files side by side with the changed words highlighted](docs/screenshots/text.png)

## Limits

Everything runs on your machine, so the limit is your browser's memory. The limits per file are measured
(`npm run bench:*`) for a desktop browser:

| Compared              | Warning above | Up to                                     | Larger files                    |
| --------------------- | ------------- | ----------------------------------------- | ------------------------------- |
| as text               | 25 MB         | 1.25 GB                                   | compared byte by byte           |
| JSON / XML as a tree  | 25 MB         | 400 MB, and 22 million values in both     | compared as text, with a note   |
| CSV / TSV as a table  | 25 MB         | 100 MB                                    | compared as text, with a note   |
| Excel                 | 10 MB         | 50 MB, and 500 MB unpacked for both files | compared byte by byte           |

Text files above 50 MB are compared from an index of their lines (where each line starts and a hash of it), so they
never have to fit into memory: two 200 MB files take a few seconds, and the lines you look at are read from the
files as you scroll. Such large files are compared as they are, without Reformat above 150 MB.

What limits a comparison by structure is the number of values (every object, array, string and number; in XML every
element and attribute), not bytes: two pretty-printed JSON files of 270 MB with 9 million values each take about
20 seconds, while dense files of many small values reach the limit sooner (at about 120 MB each). Many changes count as well.

Excel files are compressed: what counts is how large their sheets are unpacked (about 800,000 rows of six columns
in all).

## Keyboard and accessibility

- `n` / `p` jump to the next / previous change in every view; in the text view the arrow keys, Page Up / Down,
  Home / End move a cursor, Enter opens a folded block or the full line, `/` or Ctrl+F searches.
- Changes are never shown by colour alone: every kind has a symbol (`+ − ~ ↕`), and the colours (blue / red)
  are safe for colour-blind people. Light and dark mode follow your system, or the
  switch in the header.
- The pages are checked against WCAG 2.1 AA with axe in the browser tests.

## Getting started

### Hosted

At <https://fabelhaft-io.github.io/deltastic/> - the same app as below, plus its imprint and privacy policy.

### Locally

Requires [Node.js](https://nodejs.org/) (current LTS).

```bash
git clone https://github.com/fabelhaft-io/deltastic.git
cd deltastic
npm install
npm run dev
```

Then open the URL printed in the terminal.

### Docker

An unprivileged nginx serving the build on port 8080:

```bash
docker run --rm -p 8080:8080 ghcr.io/fabelhaft-io/deltastic
```

For your own changes, build the image yourself:

```bash
docker build -t deltastic .
docker run --rm -p 8080:8080 deltastic
```

Then open <http://localhost:8080/>.

### Running it publicly

The Docker image and your own builds have no imprint and no privacy policy: those of the hosted version name its
operator, so they are only in that build. If you make deltastic available to others, you are its operator - add
your own where the law requires them (in Germany: § 5 DDG, GDPR Art. 13).

## Contributing

```bash
npm test                          # unit tests
npm run lint && npm run typecheck
npm run build                     # production build into dist/
npx playwright install chromium   # once
npm run test:e2e                  # browser tests against the build: "no network requests", accessibility, ...
npm run screenshots               # the README screenshots, from synthetic data (after npm run build)
```

Issues and pull requests are welcome. Architecture, conventions and design decisions are described in
[CLAUDE.md](CLAUDE.md). Test fixtures must be synthetic: never commit real customer or company data.

## License

[Apache License 2.0](LICENSE) - see also [NOTICE](NOTICE). The license grants no rights to the name
"deltastic": forks are welcome, but please give them their own name.
