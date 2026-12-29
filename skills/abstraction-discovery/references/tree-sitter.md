# The tree-sitter tools: one reader for every language

The tools in `assets/sitter/` are the tools of `assets/ts/` with another reader under them.
They parse with tree-sitter grammars, so one set of tools reads Rust, Python, Go, Java, C, C++, C#, Ruby, JavaScript and TypeScript.
The finding is done by the same code as in `assets/ts/`: the anti-unifier, the families of values, the weighted footprints and the sets of names are copied from there.
`references/tools.md` describes the reports; they read the same here.

## Setup

Run `npm install` once in `assets/sitter/`.
It installs `web-tree-sitter` (the parser, as WebAssembly) and one npm package per grammar, each at a pinned version.
The folder's `.npmrc` turns install scripts off, so nothing is compiled: the tools use only the `.wasm` file that each grammar's package ships.
The tools were run on Node 22.
They need nothing of the project that they read: no dependencies installed, no build, no compiler.

## What the reader takes from a grammar

The reader knows a language only by its grammar's node kinds and field names.
The rules are in `assets/sitter/langs.mjs` (`DEFAULTS`) and `assets/sitter/read.mjs`.

- **A tree** holds the grammar's named nodes, without comments.
  Two nodes head the same code when they have one kind, the same fields on their children, and the same tokens of their own other than brackets and separators.
  So `a + b` and `a - b` differ, and a trailing comma changes nothing.
- **A function** is a node with a `body` field, and with a `parameters` field or a kind that names a function, a method, a lambda or a closure.
  Only the body is compared.
  Its name is its `name` field, or the name that it is bound to, qualified by the type or class around it (`Type::method`, `Class.method`).
- **A local** is an identifier that the function binds: under a `parameters`, `pattern` or `declarator` field, as the `name` of a declaration, or on the `left` of a declaring assignment (Python, Go's `:=`).
  A name that starts with a capital is never a local, and neither is a member name, the last part of a path, or a shorthand field (`{ price }`, Rust's `Order { qty, .. }`): renaming one of those changes more than a variable.
- **Call position** is the `function` field of a call, the name of a called method, or the name of an invoked macro.
- **Test code** is a file in a `tests/` folder or named as a test (`_test.`, `.test.`, `.spec.`, `test_*.py`, `*Test.java`), and, in Rust, an item under `#[cfg(test)]` or `#[test]`.

A language's entry in `langs.mjs` overrides a rule only where its grammar breaks it.
Rust's entry is the only one that does: it names the test attributes and the `::` separator.

## Checking a reading, and adding a language

`node <this skill>/assets/sitter/inspect.mjs FILE` prints each function body that the reader found: its place, its name, its size, the names read as its locals, and the names in call position.
With `--tree`, each body's tree follows, with every node's field and kind.
With `--names`, the definitions follow that the body's names were followed to, as `file#name`.

Run it on a few files before you trust a report in a language that you have not checked, and whenever a report looks wrong.
A missing body, a local that is missing or is not one, and a callee that is not marked each point to one rule of `langs.mjs`.
A wrong local costs little in one direction: a local that the reader misses shows as a hole that pairs two names, and such a pair is marked "renames only".
A name wrongly read as a local costs more: two copies that call different functions would be reported as exact copies.

To add a language:

1. Add its grammar's npm package to `assets/sitter/package.json`, and check that the package ships a `.wasm` file (the packages of the tree-sitter organization do; a package without one needs `tree-sitter build --wasm`).
2. Add an entry to `LANGUAGES` in `langs.mjs`: the extensions and the path of the `.wasm` file.
3. Add the language's function to `TOTAL` in `test/languages.test.mjs` and run `node --test` in `assets/sitter/`.
   The three tests for the language say which rule its grammar breaks, if any.
4. Run `inspect.mjs --tree` on real files, and override in the entry what is wrong.

## What differs from the other tools

- In Rust, JavaScript and TypeScript, footprint, namesakes and discriminators follow a name to its definition ("Names", below).
  In every other language footprint keys a project name by the bare name, and namesakes counts a function as called when its bare name is called anywhere in the code read.
  There, an import under another name (`import a as b`) is followed inside its file.
- namesakes marks a function that calls its namesake in another file: `[calls src/a.rs:1 fetch_row]`.
- namesakes reads methods as well as functions, and leaves out a method that implements an interface: a method of a Rust `impl Trait for Type`, a method marked `override` or `@Override`, a Python `__dunder__` method.
  A convention without an interface, such as one method name in a dozen types, is then a set: read it as a candidate for a trait or an interface, not for one function.
- discriminators reads a bare name that is tested against the variants of a type as the type: `match op { PlanOp::Join { .. } => ... }` tests `PlanOp::*`.
  It leaves out tests of `self` and `this`, and the variants `Some`, `None`, `Ok` and `Err`.
  In a language whose compiler checks that a `match` is complete, a type matched in many definitions is not an unchecked dispatch.
  The finding is the count and the spread: behavior that varies by variant, written in many files, is a candidate for methods on the type.
- The arguments of a Rust macro are tokens, not syntax.
  antiunify compares them as nested lists of tokens, which finds copies and marks locals inside them.
  discriminators reads `matches!` from its text, and no other macro.
- antiunify has no contexts, as in `assets/ts/`: a copy inside a guard is found by `--subtrees`.
- Bodies in different languages are never alike, except that JavaScript, TypeScript and TSX share one set of node kinds.
- A file that the grammar cannot read in full is read around the error and counted on stderr.
  C and C++ that lean on macros are the usual case.
- There are no entity declarations.
  For a type or a function that it can follow, discriminators says instead which file defines it and how many definitions test it outside that file.
  A function whose result many other files compare with constants is the leak behind a getter that the Clojure search finds with a declaration.
- There is no `--parallelism`, as in `assets/ts/`.
- There is no `--def-macros` and no `--not-defs`: a grammar says what a function is.
  A function written inside a macro's arguments (Rust's `proptest! { fn ... }`) or inside `macro_rules!` is tokens, and is not read.
- Clojure is not read: use the tools in `assets/design/`.
  A Clojure grammar has only lists, vectors and symbols, no functions, parameters or bodies, so the reader would find nothing without rules for each defining and binding form, which `assets/design/` has.

## Names

`assets/sitter/names.mjs` follows a name to the definition that it means, and `names-rust.mjs` and `names-js.mjs` hold the rules.

- **Rust:** modules (`mod`, `#[path]`, inline), `use` (renamed, grouped, glob, re-exported, inside a function), `crate`, `self`, `super` and `Self`, type aliases, and the crates of the code read, by the names in their `Cargo.toml`.
  A path inside a macro's arguments is followed too.
- **JavaScript and TypeScript:** the top-level names of each file, relative imports and `require`, and what a file exports again from another.
- A name that comes from outside the code read (std, Node's modules, a global) is left out, even when the project defines the same name elsewhere.
- The type of a value is not known.
  So a method called on a value (`x.total()`) counts as a call of every method of that name, and footprint keys it as `.total`.
- An import that is not a relative path (a package, an alias of the build, `/lib/a.mjs`) means the only definition of that name in the code read, when there is only one.
  With several, the name stays bare.
- Two functions that each call their own copy of one helper no longer share the helper's name in footprint.
  namesakes and antiunify still list the copies.

Read the whole workspace in one run: a crate or a file that is not among the paths counts as outside.

## What was checked

- `assets/sitter/test/tools.test.mjs` is the test file of `assets/ts/`, run against these tools on the same TypeScript folders.
  Only the name of a node kind differs.
- On a TypeScript application of 235 files, `assets/ts/antiunify.mjs` and `assets/sitter/antiunify.mjs` each reported 2,118 pairs of places, 2,108 of them the same.
- On a JavaScript application of 559 files, the definitions that `names.mjs` follows were compared with those of the TypeScript compiler's checker: 18,206 of the compiler's 18,218 were found.
  Of footprint's first 100 pairs there, 88 are among the first 100 of `assets/ts/footprint.mjs`; with bare names, 71 were.
- On the same application `assets/ts/antiunify.mjs` and `assets/sitter/antiunify.mjs` agree on fewer pairs than on the TypeScript application: 465, with 202 only in the first and 146 only in the second.
  Both read the same bodies.
  The two parsers give one piece of code different numbers of nodes, so a small body or a pair near a threshold passes in one tool and fails in the other.
- `test/names.test.mjs` tests how names are followed.
- `test/languages.test.mjs` reads one function in each of the eleven languages, and `test/rules.test.mjs` tests the places that bind a local in Rust, Python, Go, TypeScript, Java and C.

## Cost

On one thread, in seconds:

| Corpus | Files | Bodies | antiunify | discriminators | footprint | namesakes |
|---|---|---|---|---|---|---|
| A Rust database | 605 | 5,911 | 4.6 | 1.7 | 2.0 | 1.7 |
| A Java compiler | 918 | 8,775 | 6.9 | not measured | not measured | not measured |
| A TypeScript application | 235 | 1,548 | 0.9 | not measured | not measured | not measured |

Parsing takes 1.4 s of each run on the Rust corpus (645,000 nodes), and the run holds 350 MB of memory.

## ast-grep: from a pattern to its instances

Anti-unification finds a pattern that nobody wrote down.
ast-grep does the opposite: given a pattern, it finds every instance, and can rewrite each.
So the two meet at step 4 and step 5 of the procedure, when a candidate has passed your reading.

Write the candidate's pattern as an ast-grep pattern, with a metavariable for each hole and for each local:

```
ast-grep run -l rust -p 'match self { $T::$A($C) => $C.$M($$$ARGS), $T::$B($C) => $C.$M($$$ARGS) }' src/
```

- A metavariable matches one syntax node, as a hole does, and a metavariable used twice must match the same text, as a repeated hole does.
- The pattern must parse as code of the language.
  Where a hole stands in a place that takes no expression (a variant's name, a field list), widen it to the nearest whole expression around it.
- The pattern must match every member that the report lists: if it does not, the pattern is wrong, not the report.
- Every other match is an instance that the thresholds left out, or a copy inside a larger function that only `--subtrees` would find.
  Count those instances when you judge the extraction.
- After the extraction, the same pattern with `--rewrite` (or a rule file with `fix:`) rewrites the instances, and a run without `--rewrite` that finds nothing shows that none is left.

Without ast-grep on the PATH, `npx --yes @ast-grep/cli` runs it.
