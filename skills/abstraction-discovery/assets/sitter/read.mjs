// Reading source code for the abstraction-discovery tools through tree-sitter: the files under some paths, each
// file's syntax tree, the function bodies in it with their local names marked, and the small shapes that the
// anti-unifier indexes. One reader serves every language in langs.mjs; it knows a grammar only by its node kinds and
// field names.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Language, Parser } from "web-tree-sitter";

import { isTestFile, languageOf } from "./langs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** True when the module at URL is the script node runs. */
export const isMain = (url) => Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));

/**
 * ARGS parsed: {paths, flags: Set, values: {name: string}}. VALUED names the options that take a value; FLAGS the
 * ones that do not. Exits with USAGE on an unknown option.
 */
export function parseArgs(args, { flags = [], valued = [] }, usage) {
  const out = { paths: [], flags: new Set(), values: {} };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (flags.includes(a)) out.flags.add(a);
    else if (valued.includes(a) && i + 1 < args.length) out.values[a] = args[++i];
    else if (a.startsWith("--")) {
      console.error(usage);
      process.exit(2);
    } else out.paths.push(a);
  }
  if (!out.paths.length) out.paths.push("src");
  return out;
}

// ---------------------------------------------------------------------------
// Files

const SKIPPED_FOLDERS = new Set(["node_modules", "target", "vendor", "dist", "build", "out", "__pycache__"]);

function tracked(paths) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths],
      { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

function walked(paths) {
  const walk = (p, top) => {
    const stat = statSync(p, { throwIfNoEntry: top });
    if (stat?.isDirectory()) {
      if (!top && (SKIPPED_FOLDERS.has(basename(p)) || basename(p).startsWith("."))) return [];
      return readdirSync(p).sort().flatMap((f) => walk(join(p, f), false));
    }
    return [p];
  };
  return paths.flatMap((p) => walk(p, true));
}

/**
 * The files under PATHS that some language of langs.mjs reads, sorted: those git tracks or would track, or, outside a
 * repository, every file not under a folder of dependencies or build output. Test files only with TESTS, or only
 * them with ONLY_TESTS. A path of such a name found under PATHS that is not a file, such as a symbolic link to
 * nothing (an editor's lock file), is left out and named on stderr. A path of PATHS itself that does not exist is an
 * error. Returns {files, unread}: unread counts, by extension, the files that look like source but that no language
 * reads.
 */
export function sourceFiles(paths, { tests = false, onlyTests = false } = {}) {
  for (const p of paths) statSync(p);
  const all = [...new Set(tracked(paths) ?? walked(paths))].sort();
  const files = [], unread = new Map();
  for (const p of all) {
    if (!languageOf(p)) {
      const ext = /\.(kt|swift|clj[cs]?|ex|exs|hs|ml|zig|lua|scala|php|dart|m|mm|erl|fs)$/.exec(p)?.[0];
      if (ext) unread.set(ext, (unread.get(ext) ?? 0) + 1);
      continue;
    }
    const test = isTestFile(p);
    if (!(onlyTests ? test : tests || !test)) continue;
    if (statSync(p, { throwIfNoEntry: false })?.isFile()) files.push(p);
    else console.error(`skipped ${p}: it is not a file (a link to nothing?)`);
  }
  return { files, unread };
}

/** Says on stderr which files of UNREAD (from sourceFiles) were left out for want of a grammar. */
export function reportUnread(unread) {
  for (const [ext, n] of unread) console.error(`left out ${n} ${ext} file${n === 1 ? "" : "s"}: no grammar for them in langs.mjs`);
}

// ---------------------------------------------------------------------------
// Trees

let ready = null;
const loaded = new Map();

async function parserFor(spec) {
  ready ??= Parser.init();
  await ready;
  if (!loaded.has(spec.name)) {
    const language = await Language.load(resolve(HERE, "node_modules", spec.wasm)).catch((e) => {
      throw new Error(`no grammar for ${spec.name} at node_modules/${spec.wasm}: run \`npm install\` in ${HERE} (${e.message ?? e})`);
    });
    const parser = new Parser();
    parser.setLanguage(language);
    loaded.set(spec.name, parser);
  }
  return loaded.get(spec.name);
}

const DELIMITERS = new Set(["(", ")", "[", "]", "{", "}", ",", ";"]);
const heads = new Map();
/** One number per distinct head of a node: its kind, the fields of its children, and its own tokens. */
const headId = (s) => heads.get(s) ?? heads.set(s, heads.size).get(s);

/**
 * The syntax tree of the file at PATH: {file, path, text, lang, spec, root, errors}. A node is {kind, k, t, c, size,
 * s, e, field, p, toks, fn, src}: c holds its named children without comments, k numbers its head (kind, children's
 * fields, and its own tokens other than brackets and separators, so `a + b` and `a - b` differ), t is the source
 * text of a node without children, s and e are its span in the text, field its field in the parent p, fn says that
 * it is a function. The comments are in src.comments as [s, e] spans.
 */
export async function parse(path, cwd = process.cwd(), text = readFileSync(path, "utf8")) {
  const [lang, spec] = languageOf(path);
  const parser = await parserFor(spec);
  const tree = parser.parse(text);
  const src = { file: relative(cwd, path), path, text, lang, spec, comments: [], errors: tree.rootNode.hasError };
  const cursor = tree.walk();
  const build = (p, field) => {
    const kind = cursor.nodeType, node = { kind, k: 0, t: null, c: [], size: 1, s: cursor.startIndex, e: cursor.endIndex,
      field, p, toks: "", fn: false, src };
    let fields = "", hasBody = false, hasParameters = false;
    if (cursor.gotoFirstChild()) {
      do {
        if (!cursor.nodeIsNamed) {
          if (!DELIMITERS.has(cursor.nodeType)) node.toks += `${cursor.nodeType} `;
        } else if (spec.comment.test(cursor.nodeType)) src.comments.push([cursor.startIndex, cursor.endIndex]);
        else {
          const f = cursor.currentFieldName ?? null, child = build(node, f);
          node.c.push(child);
          node.size += child.size;
          fields += `${f ?? ""},`;
          if (f === "body") hasBody = true;
          if (f === "parameters" || f === "parameter") hasParameters = true;
        }
      } while (cursor.gotoNextSibling());
      cursor.gotoParent();
    }
    if (!node.c.length) node.t = text.slice(node.s, node.e);
    node.k = headId(`${lang === "tsx" || lang === "javascript" ? "typescript" : lang}|${kind}|${fields}|${node.toks}`);
    node.fn = spec.functions ? spec.functions.has(kind) : hasBody && (hasParameters || spec.functionKind.test(kind));
    return node;
  };
  src.root = build(null, null);
  tree.delete();
  return src;
}

export const text = (x) => x.src.text.slice(x.s, x.e);
export const line = (x) => {
  let n = 1;
  for (let i = x.src.text.indexOf("\n"); i !== -1 && i < x.s; i = x.src.text.indexOf("\n", i + 1)) n++;
  return n;
};
export const child = (x, field) => x.c.find((c) => c.field === field) ?? null;

// ---------------------------------------------------------------------------
// Names

const PLACE = /^(scoped_(type_)?identifier|qualified_\w+|member_expression|field_expression|field_access|attribute|selector_expression|subscript\w*|index_expression|element_access\w*|call\w*|\w+_invocation)$/;
const NOT_BOUND = new Set(["type", "return_type", "default", "default_value", "bounds", "trait", "condition", "arguments",
  "type_arguments", "type_parameters", "right", "size"]);
const KEYED = /pair_pattern|field_pattern|keyword_pattern/;
const DECLARES = /declarator|declaration|definition|_spec$|_item$|binding|parameter|named_expression|enhanced_for|for_?each|catch|resource/;
const ASSIGNS = /^assignment$|short_var_declaration|range_clause|^for_statement$|for_in_clause|for_in_statement|for_?each|receive_statement|^for$/;

export const isIdentifier = (x) => !x.c.length && x.src.spec.identifier.test(x.kind);

/**
 * True when leaf X refers to a variable or declares one: an identifier that is not the name of a member (`x.name`),
 * of a path's last part (`a::name`), of a called method, of a keyword argument, of a macro or of a label, and not a
 * shorthand field (`{ price }` names a key as well as a variable: renaming it changes the key).
 */
export function isReference(x) {
  if (!isIdentifier(x)) return false;
  const f = x.field, p = x.p;
  if (!p) return true;
  if (f === "attribute" || f === "field" || f === "property" || f === "method" || f === "macro" || f === "label"
    || f === "path" || f === "scope") return false;
  if (f === "name" && /invocation|keyword_argument|named_argument|^call$|scoped|qualified|namespace|label/.test(p.kind)) return false;
  return !/shorthand/.test(p.kind);
}

/** The names bound in the binding place X (a pattern, a parameter list, the left of a declaring assignment), into OUT. */
function bound(x, out) {
  if (!x.c.length) {
    if (isReference(x) && x.t !== "_" && !(x.src.spec.capitalIsConstant && /^[A-Z]/.test(x.t))) out.add(x.t);
    return;
  }
  if (PLACE.test(x.kind)) return;
  for (const c of x.c) {
    if (NOT_BOUND.has(c.field) || (c.field === "value" && !KEYED.test(x.kind))) continue;
    bound(c, out);
  }
}

/**
 * The names declared inside the function FN: its parameters, the variables of its patterns and declarations, the
 * names a declaring assignment binds (Python, Go's `:=`), and the functions defined inside it. A binding place is
 * known by its field: `parameters`, `pattern`, `declarator`, the `name` of a declaration, the `left` of a declaring
 * assignment. The function's own name is not one of them.
 */
export function declaredNames(fn) {
  const out = new Set();
  const visit = (n) => {
    for (const c of n.c) {
      const f = c.field;
      if (f === "parameters" || f === "parameter" || f === "pattern" || f === "alias" || f === "receiver"
        || f === "declarator" || (f === "name" && n !== fn && DECLARES.test(n.kind))
        || (f === "left" && ASSIGNS.test(n.kind))) bound(c, out);
      visit(c);
    }
  };
  visit(fn);
  return out;
}

/** Functions that call the functions given to them: a function passed to one of these is used as if called by name. */
const APPLYING = new Set(["map", "flatMap", "filter", "forEach", "reduce", "reduceRight", "some", "every", "find", "findIndex",
  "findLast", "findLastIndex", "sort", "toSorted", "then", "catch", "finally", "from", "replace", "replaceAll", "setTimeout",
  "setInterval", "queueMicrotask", "call", "apply", "bind",
  "map_err", "map_or", "map_or_else", "and_then", "or_else", "unwrap_or_else", "ok_or_else", "get_or_insert_with", "or_insert_with",
  "is_some_and", "is_none_or", "filter_map", "flat_map", "for_each", "fold", "try_fold", "any", "all", "position", "find_map",
  "take_while", "skip_while", "map_while", "partition", "sort_by", "sort_by_key", "max_by_key", "min_by_key", "retain", "then_some",
  "successors", "from_fn", "spawn"]);

/** True when node X is an argument of a call to a function of APPLYING. */
export function applied(x) {
  const call = x.p?.field === "arguments" ? x.p.p : null;
  let f = call && child(call, "function");
  if (f?.kind === "generic_function") f = child(f, "function");
  const last = f && (f.c.length ? f.c[f.c.length - 1] : f);
  return Boolean(last) && APPLYING.has(last.t);
}

/** The local names around node N: those its outermost function declares, with the variables of `{ price }` patterns. */
export function localsAround(n) {
  let fn = null;
  for (let p = n; p; p = p.p) if (p.fn) fn = p;
  if (!fn) return new Set();
  const out = declaredNames(fn);
  const visit = (x) => {
    if (x.kind === "shorthand_property_identifier_pattern" || (x.kind === "shorthand_field_identifier" && x.p.kind === "field_pattern")) out.add(x.t);
    x.c.forEach(visit);
  };
  visit(fn);
  return out;
}

/** True when node X is the function in a call: the callee, or the name of a method called on an object. */
export function isOperator(x) {
  const f = x.field, p = x.p;
  if (!p) return false;
  if (f === "function" || f === "constructor" || f === "macro") return true;
  if ((f === "name" || f === "method") && /invocation|^call$|method_call/.test(p.kind)) return true;
  return (f === "field" || f === "property" || f === "attribute" || f === "name") && p.field === "function";
}

function leafName(x) {
  let n = x;
  while (n && n.c.length) n = child(n, "name") ?? child(n, "declarator") ?? child(n, "field") ?? child(n, "property") ?? null;
  return n?.t ?? null;
}

const clip = (s, n) => s.replace(/\s+/g, " ").slice(0, n);

/** The name of the node around FN that qualifies its name, with the separator: `Type.`, or "". */
function qualifier(fn) {
  const spec = fn.src.spec;
  for (let p = fn.p; p; p = p.p) {
    if (p.fn) return "";
    if (!spec.container.test(p.kind)) continue;
    const named = child(p, "name") ?? child(p, "type");
    if (named) return `${clip(text(named), 40).replace(/<.*$/, "")}${spec.separator}`;
  }
  return "";
}

/** The name the function FN is defined under, or null for an anonymous function bound to no name. */
export function definedName(fn) {
  const own = child(fn, "name") ?? child(fn, "declarator");
  if (own) return qualifier(fn) + (leafName(own) ?? clip(text(own), 40));
  let n = fn, p = fn.p;
  while (p && /parenthesized|as_expression|satisfies|await|type_assertion/.test(p.kind)) [n, p] = [p, p.p];
  if (!p || (n.field !== "value" && n.field !== "right")) return null;
  const to = child(p, "name") ?? child(p, "pattern") ?? child(p, "left") ?? child(p, "key");
  return to && to.size <= 4 ? qualifier(fn) + clip(text(to), 40) : null;
}

/** A name for an anonymous function passed to a call: the callee and its first string argument, test("parses"). */
function callbackName(fn) {
  const args = fn.p, call = args?.p;
  const callee = call && (child(call, "function") ?? child(call, "name") ?? child(call, "method") ?? child(call, "macro"));
  if (!callee || args.field !== "arguments") return "(anonymous)";
  const first = args.c.find((a) => fn.src.spec.string.test(a.kind));
  return `${clip(text(callee), 40).replace(/\s/g, "")}(${first ? clip(text(first), 50) : ""})`;
}

// ---------------------------------------------------------------------------
// Units

/**
 * The tree of node X for comparison: {k, t, c, size, s, e, kind, field, src, local, name, id, op}. A reference to a name in
 * LOCALS has the text "$L", is marked local and keeps its name: anti-unification matches local names one to one, so
 * that copies differing only in local names are equal. SELF, when given, is the function's own name, read as $self.
 * id marks an identifier, op a node in call position. Every subtree of a tree is a tree.
 */
export function toTree(x, locals, self = null) {
  const c = x.c.map((y) => toTree(y, locals, self));
  let t = x.t, local = false, name = null;
  const id = isIdentifier(x);
  if (id && isReference(x)) {
    if (t === self) t = "$self";
    else if (locals.has(t)) [name, t, local] = [t, "$L", true];
  }
  return { k: x.k, t, c, size: x.size, s: x.s, e: x.e, kind: x.kind, field: x.field, src: x.src, local, name, id, op: isOperator(x) };
}

/**
 * Every function body in the parsed files SRCS: named functions and methods, functions bound to a name, and an
 * anonymous function passed to a call when no named body holds it (named by its call). Each is {file, line, name,
 * fn, src, tree, declared, self, nested, outer, test}: tree is the tree of the body alone, with the function's local
 * names (parameters included) marked; nested is true for a body inside another body, outer is the nearest body
 * around it; test says that the body is test code inside a source file. Test code is left out unless TESTS.
 */
export function bodies(srcs, { tests = false } = {}) {
  const out = [];
  for (const src of srcs) {
    const visit = (n, outer, inNamed, inTest) => {
      let here = outer, named = inNamed;
      if (n.fn) {
        const body = child(n, "body"), name = definedName(n);
        if (body && (name !== null || !inNamed)) {
          const declared = declaredNames(n), self = name?.split(/[.:]/).pop() ?? null;
          declared.delete(self);
          here = { file: src.file, line: line(n), name: name ?? callbackName(n), fn: n, src, tree: toTree(body, declared, self),
            declared, self, nested: Boolean(outer), outer, test: inTest };
          if (tests || !inTest) out.push(here);
        }
        named = named || name !== null;
      }
      n.c.forEach((c, i) => visit(c, here, named, inTest || src.spec.testNode(c, attributes(n, i))));
    };
    visit(src.root, null, false, false);
  }
  return out;
}

/** The attribute and annotation siblings just before child I of node N, each with its text. */
function attributes(n, i) {
  const out = [];
  for (let j = i - 1; j >= 0 && /attribute|annotation|decorator/.test(n.c[j].kind); j--) out.push({ kind: n.c[j].kind, text: text(n.c[j]) });
  return out;
}

/** The parsed files at PATHS, in order. Says on stderr how many did not parse cleanly. */
export async function parseAll(paths) {
  const srcs = [];
  for (const p of paths) srcs.push(await parse(p));
  const bad = srcs.filter((s) => s.errors);
  if (bad.length) console.error(`${bad.length} of ${srcs.length} files have syntax the grammar could not read; they are read around it: ${bad.slice(0, 5).map((s) => s.file).join(", ")}${bad.length > 5 ? ", ..." : ""}`);
  return srcs;
}

// ---------------------------------------------------------------------------
// Shapes

/** What tree node X is for the index, with local names blanked: a call's callee, a literal's type, a name, a head. */
function label(x) {
  const spec = x.src.spec;
  if (!x.c.length) {
    if (x.local) return "_";
    if (spec.string.test(x.kind)) return ":str";
    if (spec.number.test(x.kind)) return ":num";
    return x.t.length <= 24 ? `${x.id ? "id" : x.kind} ${x.t}` : x.kind;
  }
  const f = x.c.find((c) => c.op);
  if (f) {
    if (!f.c.length) return `call ${f.local ? "_" : f.t}`;
    const last = f.c[f.c.length - 1];
    return last.op && !last.c.length ? `call .${last.t}` : "call";
  }
  return x.k;
}

/**
 * The small shapes of tree X, as a set of strings: each parent with a child's position and label, once as is, once
 * with the parent blanked (a different function in that place) and once with the child blanked (a hole there). The
 * nth copy of a shape is "shape #n", so the set counts repeats.
 */
export function shapes(x) {
  const counts = new Map();
  const add = (s) => counts.set(s, (counts.get(s) ?? 0) + 1);
  const walk = (y) => {
    const p = label(y);
    y.c.forEach((c, i) => {
      const j = Math.min(i, 4), cl = label(c);
      add(`${p}|${j}|${cl}`);
      add(`*|${j}|${cl}`);
      add(`${p}|${j}|*`);
      if (c.c.length) walk(c);
    });
  };
  walk(x);
  const out = new Set();
  for (const [s, n] of counts) for (let i = 0; i < n; i++) out.add(`${s} #${i}`);
  return out;
}
