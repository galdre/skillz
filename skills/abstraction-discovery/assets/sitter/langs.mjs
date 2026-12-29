// The languages the tree-sitter tools read, and what the reader assumes of a grammar.
//
// A language is a grammar (a .wasm file from the grammar's npm package) and the file extensions it reads. Everything
// else the reader needs it takes from the grammar's own node kinds and field names, by the rules in DEFAULTS: most
// grammars name the parts of a function `parameters` and `body`, a callee `function`, a bound name `name` or
// `pattern`. A language's entry overrides a rule only where its grammar breaks it. `node inspect.mjs FILE` prints
// what the reader made of a file: check a new language, or a doubtful one, there.

export const DEFAULTS = {
  // Leaves that can name a variable. Property, field and type names have kinds of their own in most grammars.
  identifier: /^(simple_)?identifier$/,
  comment: /comment/,
  string: /string|char_literal|char$|heredoc/,
  number: /integer|float|number|int_literal|decimal|numeric/,
  // A node is a function when it has a `body` field and either a `parameters` field or a kind that says so.
  functionKind: /function|method|lambda|closure/,
  // The node around definitions whose name qualifies theirs: `Type.method`.
  container: /class|impl_item|trait_item|interface|struct|enum|object|module|mod_item|namespace/,
  separator: ".",
  // Names that start with a capital are constants, types and variants, never locals.
  capitalIsConstant: true,
  // Units of the subtree search that are only wrappers of the unit inside them.
  wrapper: /^(expression_statement|parenthesized_expression)$/,
  // True of a node that is test code inside a source file, given the siblings just before it.
  testNode: () => false,
};

const TEST_FILE = /(^|\/)(tests?|__tests__|spec|testdata)\/|(_test|\.test|\.spec|_spec)\.[^./]+$|(^|\/)test_[^/]*\.py$|Tests?\.(java|cs|kt|scala)$/;

/** True when the file at path P holds tests, by the conventions of the languages read. */
export const isTestFile = (p) => TEST_FILE.test(p);

const ATTRIBUTE_TEST = /^#\[\s*(cfg\(\s*(all\([^)]*\b)?test\b|test\b|[\w:]+::test\b)/;

export const LANGUAGES = {
  rust: {
    ext: [".rs"],
    wasm: "tree-sitter-rust/tree-sitter-rust.wasm",
    separator: "::",
    // `#[cfg(test)] mod tests { ... }` and `#[test] fn ...`
    testNode: (node, before) => before.some((b) => b.kind === "attribute_item" && ATTRIBUTE_TEST.test(b.text)),
  },
  python: { ext: [".py"], wasm: "tree-sitter-python/tree-sitter-python.wasm" },
  go: { ext: [".go"], wasm: "tree-sitter-go/tree-sitter-go.wasm" },
  javascript: { ext: [".js", ".mjs", ".cjs", ".jsx"], wasm: "tree-sitter-javascript/tree-sitter-javascript.wasm" },
  typescript: { ext: [".ts", ".mts", ".cts"], wasm: "tree-sitter-typescript/tree-sitter-typescript.wasm", skip: /\.d\.[cm]?ts$/ },
  tsx: { ext: [".tsx"], wasm: "tree-sitter-typescript/tree-sitter-tsx.wasm" },
  java: { ext: [".java"], wasm: "tree-sitter-java/tree-sitter-java.wasm" },
  c: { ext: [".c", ".h"], wasm: "tree-sitter-c/tree-sitter-c.wasm" },
  cpp: { ext: [".cc", ".cpp", ".cxx", ".hpp", ".hh"], wasm: "tree-sitter-cpp/tree-sitter-cpp.wasm" },
  c_sharp: { ext: [".cs"], wasm: "tree-sitter-c-sharp/tree-sitter-c_sharp.wasm" },
  ruby: { ext: [".rb"], wasm: "tree-sitter-ruby/tree-sitter-ruby.wasm" },
};

/** The language of the file at path P as [name, spec with DEFAULTS filled in], or null. */
export function languageOf(p) {
  for (const [name, spec] of Object.entries(LANGUAGES)) {
    if (spec.ext.some((e) => p.endsWith(e)) && !spec.skip?.test(p)) return [name, { ...DEFAULTS, ...spec, name }];
  }
  return null;
}
