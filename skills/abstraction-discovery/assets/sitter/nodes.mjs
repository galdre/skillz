// Syntax nodes per source file, counted as antiunify.mjs counts them: to report the size of a change in nodes, which
// lines are too coarse for.
//
//   node nodes.mjs [--base REV] PATH...
//
// Without --base: each file's nodes, then the totals for source files and for test files. With --base REV: each
// file whose count differs between REV and the working tree, with both counts and the difference, then the totals.
// A file that one side lacks counts 0 there. A node is a named node of the grammar; comments are not counted.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { isTestFile, languageOf } from "./langs.mjs";
import { isMain, parse, parseArgs, sourceFiles } from "./read.mjs";

/** The nodes of the syntax tree of TEXT (by default the text of the file at PATH), the file's own node not counted. */
export const countNodes = async (path, text) => (await parse(path, process.cwd(), text)).root.size - 1;

function filesAt(rev, paths) {
  const out = execFileSync("git", ["ls-tree", "-r", "--name-only", rev, "--", ...paths], { encoding: "utf8", maxBuffer: 1 << 28 });
  return out.split("\n").filter((p) => p && languageOf(p));
}

const show = (rev, path) => execFileSync("git", ["show", `${rev}:./${path}`], { encoding: "utf8", maxBuffer: 1 << 28 });

const USAGE = "usage: node nodes.mjs [--base REV] PATH...";

if (isMain(import.meta.url)) {
  const { paths, values } = parseArgs(process.argv.slice(2), { valued: ["--base"] }, USAGE);
  const base = values["--base"];
  const now = sourceFiles(paths.filter((p) => existsSync(p)), { tests: true }).files;
  const atBase = new Set(base ? filesAt(base, paths) : []);
  const files = [...new Set([...now, ...atBase])].sort();
  const totals = { source: [0, 0], test: [0, 0] };
  const pad = (v, w = 8) => String(v).padStart(w);
  const signed = (d) => (d > 0 ? "+" : "") + d;
  for (const f of files) {
    const after = existsSync(f) ? await countNodes(f) : 0;
    const before = base ? (atBase.has(f) ? await countNodes(f, show(base, f)) : 0) : after;
    const t = totals[isTestFile(f) ? "test" : "source"];
    t[0] += before;
    t[1] += after;
    if (!base) console.log(`${pad(after)}  ${f}`);
    else if (before !== after) console.log(`${pad(before)} ${pad(after)} ${pad(signed(after - before))}  ${f}`);
  }
  for (const [kind, [before, after]] of Object.entries(totals)) {
    if (!base) console.log(`${pad(after)}  total, ${kind} files`);
    else console.log(`${pad(before)} ${pad(after)} ${pad(signed(after - before))}  total, ${kind} files`);
  }
}
