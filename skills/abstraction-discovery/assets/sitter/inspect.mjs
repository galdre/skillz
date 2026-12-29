// Prints what the reader makes of source files: the check for a new language, or for a doubtful reading.
//
//   node inspect.mjs [--tree] [--names] [--tests] PATH...
//
// Each function body read is one line: its place, its name, its size in nodes, the names read as its locals, and the
// names in call position. With --tree, the body's syntax tree follows: each node's field and kind, a leaf's text, a
// local as $L(name), a node in call position marked `call`. With --names, the definitions that the body's names were
// followed to (names.mjs) come after it, as file#name; a name whose definition is not known is `?name`. A body that
// is missing, a local that is missing or is not one, or a callee that is not marked, is a rule of langs.mjs that
// this language's grammar breaks.
import { projectNames } from "./names.mjs";
import { bodies, child, isMain, parseAll, parseArgs, reportUnread, sourceFiles } from "./read.mjs";

function printTree(x, depth, field) {
  const what = x.local ? `$L(${x.name})` : x.c.length ? "" : JSON.stringify(x.t.length > 40 ? `${x.t.slice(0, 39)}…` : x.t);
  console.log(`${"  ".repeat(depth)}${field ? `${field}: ` : ""}${x.kind}${what ? ` ${what}` : ""}${x.op ? "   call" : ""}`);
  x.c.forEach((c) => printTree(c, depth + 1, c.field));
}

/** The names in call position in tree X, in order, each once. */
export function called(x, out = new Set()) {
  if (x.op) {
    let n = x;
    while (n.c.length) n = n.c[n.c.length - 1];
    out.add(n.local ? n.name : n.t);
  }
  x.c.forEach((c) => called(c, out));
  return out;
}

if (isMain(import.meta.url)) {
  const { paths, flags } = parseArgs(process.argv.slice(2), { flags: ["--tree", "--names", "--tests"] },
    "usage: node inspect.mjs [--tree] [--names] [--tests] PATH...");
  const { files, unread } = sourceFiles(paths, { tests: true });
  reportUnread(unread);
  const srcs = await parseAll(files), names = flags.has("--names") ? projectNames(srcs) : null;
  for (const b of bodies(srcs, { tests: true })) {
    if (b.test && !flags.has("--tests")) continue;
    console.log(`${b.file}:${b.line} ${b.name}  nodes=${b.tree.size}${b.nested ? " nested" : ""}${b.test ? " test" : ""}`
      + `  locals=[${[...b.declared].join(" ")}]  calls=[${[...called(b.tree)].join(" ")}]`);
    if (flags.has("--tree")) printTree(b.tree, 1, null);
    if (names) {
      const out = new Set();
      names.refs(child(b.fn, "body"), ({ key, name, member }) => (key !== null || !member) && out.add(key ?? `?${name}`));
      out.forEach((k) => console.log(`    ${k}`));
    }
  }
}
