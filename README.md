# deltastic

Compare two files in your browser - **text, JSON, JSON5, XML and Excel** - and see what actually changed:
not just which lines differ, but which keys, elements and cells.

> **Status: early development.** There is no usable version yet. This README describes what the tool is
> meant to become; features marked as planned don't exist yet.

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
| Excel (`.xlsx`)     | one table per sheet                  | header row, key column(s) to match rows, compare values or formulas      |

- JSON and JSON5 can be compared with each other (both become the same tree).
- Every file can also be compared as plain text.

## Views (planned)

- **Side by side** - both files next to each other, changes highlighted
- **Tree** - the merged structure, collapsed to what changed
- **Table** - for Excel sheets: rows matched by key, changed cells highlighted, added / removed rows marked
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

Issues and pull requests are welcome. Architecture, conventions and design decisions are described in
[CLAUDE.md](CLAUDE.md). Test fixtures must be synthetic: never commit real customer or company data.

## License

Not chosen yet - a license will be added before the first release.
