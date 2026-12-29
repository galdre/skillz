// Finds one value tested in many places, in every language that langs.mjs reads, as design.discriminators does for
// Clojure: the shotgun-surgery smell, and a source of variation axes that anti-unification cannot see.
//
//   node discriminators.mjs [--tests] PATH...
//
// A discrimination is a test of a subject against a constant: an equality (`x.status == "open"`, with ==, !=, ===
// or !==), an arm of a switch or a match on the subject (`match order.status { Status::Open => ... }`), a pattern
// the subject is matched against (`if let Kind::Card = x.kind`), or membership in a list of constants
// (`["a", "b"].includes(x.kind)`, `x.kind in ("a", "b")`, Rust's `matches!(x.kind, Kind::A | Kind::B)`). A constant
// is a string, number or boolean literal, a symbol, a name in capitals (`MAX_SIZE`), or a path or name that starts
// with a capital (`Kind::Card`, `Kind.Card`, `Card`). The variants of optional and fallible values (`Some`, `None`,
// `Ok`, `Err`) are not constants, and a constant inside one is read through it (`Some(Kind::Card)`).
//
// The subject is normalized so that one thing reached two ways groups together: `order.status`, `line["status"]`
// and `self.status` are `.status`; `kind_of(x)` is `kind_of()`; `x.kind()` is `.kind()`. A reference, a dereference
// and a conversion (`&x`, `x.as_str()`, `x.clone()`) are read through. A bare name tested against the variants of a
// type is read as the type (`match op { PlanOp::Join => ... }` tests `PlanOp::*`, whatever the name): the name says
// nothing, the type says what is tested. Any other bare name is itself. A test of `self` or `this` is left out: it
// is the type's own dispatch. In Rust, JavaScript and TypeScript a type and a called function are followed to their
// definitions (names.mjs): two enums of one name are two subjects, each with its file, and a subject that is tested
// outside the file that defines it says so.
//
// Subjects are ranked by how many definitions test them; a definition is the outermost named function around the
// test, or the file's top-level code. A subject tested across unrelated parts of the code is split into families:
// values tested together in one definition belong to one family. A family whose definitions span several files is
// marked "across files", unless they are in one folder or a parent and child folder.
import { projectNames } from "./names.mjs";
import { bodies, child, isMain, parseAll, parseArgs, reportUnread, sourceFiles, text } from "./read.mjs";

const EQUALITY = new Set(["==", "!=", "===", "!=="]);
const WRAPPER = /^(parenthesized_expression|reference_expression|non_null_expression|as_expression|satisfies_expression|type_cast_expression|cast_expression|await_expression|try_expression|match_pattern|expression_statement|argument)$/;
const CONVERSION = new Set(["as_str", "as_ref", "as_deref", "clone", "to_string", "to_owned", "borrow", "toLowerCase", "toUpperCase",
  "lower", "upper", "trim", "strip", "to_s", "to_sym", "toString", "name", "getValue", "value"]);
const MEMBER = /^(member_expression|field_expression|field_access|attribute|selector_expression|member_access_expression|scoped_identifier|qualified_identifier|optional_chain)$/;
const PATH = /^(scoped_identifier|scoped_type_identifier|member_expression|field_expression|field_access|attribute|selector_expression|member_access_expression|qualified_identifier|qualified_name|scope_resolution)$/;
const SWITCH = /^(switch|match|case|expression_switch|when)(_statement|_expression)?$/;
const ARM = /^(match_arm|switch_case|case_clause|expression_case|switch_section|switch_block_statement_group|switch_rule|case_statement|when|switch_expression_arm|case_item)$/;
const ALTERNATIVES = /^(or_pattern|union_pattern|pattern_list|expression_list|case_pattern|constant_pattern|alternative_pattern|pattern|\w*label)$/;
const OPTIONAL = new Set(["Some", "None", "Ok", "Err", "Just", "Nothing", "Left", "Right"]);
const LIST = /^(array|array_expression|list|tuple|set|tuple_expression|array_literal|parenthesized_expression)$/;
const CONTAINS = new Set(["includes", "contains", "include?", "member?", "has"]);

const clip = (s) => s.replace(/\s+/g, " ").slice(0, 60);

function strip(x) {
  while (x.c.length === 1 && (WRAPPER.test(x.kind) || (/^unary/.test(x.kind) && /^[*&]/.test(x.toks)))) x = x.c[0];
  return x;
}

/** The member name of the access X (`a.name`, `a::name`, `a["name"]`), or null. */
function memberName(x) {
  if (MEMBER.test(x.kind)) {
    const n = child(x, "field") ?? child(x, "property") ?? child(x, "attribute") ?? child(x, "name");
    return n && !n.c.length ? n.t : null;
  }
  if (/^(subscript|index|element_access)/.test(x.kind) && x.c.length === 2) {
    const s = x.c[1];
    if (x.src.spec.string.test(s.kind) && s.size <= 4) return text(s).replace(/^[bru]*["'`]|["'`]$/g, "");
  }
  return null;
}

/** The constant X stands for, as text, or null. PATTERN is true where a name that starts with a capital is a variant. */
function constant(x, pattern = false) {
  x = strip(x);
  const spec = x.src.spec, t = clip(text(x));
  if (spec.string.test(x.kind) && x.size <= 4 && !/\$\{|#\{|\{[^}]/.test(t)) return t;
  if (spec.number.test(x.kind) && !x.c.length) return t;
  if (/^unary/.test(x.kind) && x.c.length === 1 && /^-/.test(x.toks) && spec.number.test(x.c[0].kind)) return `-${x.c[0].t}`;
  if (/^(true|false|boolean\w*)$/i.test(x.kind)) return t;
  if (/symbol|^atom$|^keyword$/.test(x.kind) && x.size <= 2) return t;
  if (!x.c.length && (x.kind === "identifier" || x.kind === "constant" || x.kind === "type_identifier")) {
    if (OPTIONAL.has(t)) return null;
    return /^[A-Z][A-Z0-9_]+$/.test(t) || (/^[A-Z]/.test(t) && (pattern || x.kind === "constant")) ? t : null;
  }
  if (PATH.test(x.kind) && /^[A-Z]\w*(::|\.)[\w:.]+$|^\w+(::|\.)[A-Z][A-Z0-9_]+$/.test(t)) return t;
  if (pattern) {
    // `Kind::Card { .. }` and `Kind::Card(n)`: the variant is the constant
    const ty = child(x, "type") ?? (/(struct|tuple_struct|constructor|record|class)_pattern|^call$|object_creation/.test(x.kind) ? x.c[0] : null);
    if (ty && /pattern|^call$/.test(x.kind) && /^[A-Z]|(::|\.)[A-Z]/.test(text(ty)) && !OPTIONAL.has(text(ty))) return clip(text(ty));
  }
  return null;
}

/** The constants of the label X of an arm: one, or each alternative of an or-pattern or a list of cases. */
function labelConstants(x) {
  x = strip(x);
  const own = constant(x, true);
  if (own !== null) return [own];
  // `Some(Kind::Card)`: the constant inside
  if (x.c.length === 2 && x.c[0].field === "type" && OPTIONAL.has(text(x.c[0]))) return labelConstants(x.c[1]);
  return ALTERNATIVES.test(x.kind) ? x.c.flatMap(labelConstants) : [];
}

/** [subject key, local?] of the tested expression X. */
function subjectKey(x) {
  x = strip(x);
  const m = memberName(x);
  if (m !== null) return [`.${m}`, false];
  if (/^(call|call_expression|method_invocation|invocation_expression|method_call_expression)$/.test(x.kind)) {
    const f = child(x, "function") ?? child(x, "name") ?? child(x, "method"), args = child(x, "arguments");
    const receiver = child(x, "object") ?? child(x, "receiver") ?? (f && f.c.length ? f.c[0] : null);
    const n = f && (f.c.length ? memberName(f) : f.t), argc = args ? args.c.length : 0;
    if (n && receiver && argc === 0 && CONVERSION.has(n)) return subjectKey(receiver);
    if (n && receiver && argc === 0) return [`.${n}()`, false];
    if (n && !receiver && argc <= 1) return [`${n}()`, false];
  }
  if (!x.c.length && /identifier$|^self$|^this$/.test(x.kind)) return [x.t, true];
  return [clip(text(x)), false];
}

/** [subject key, local?] of a tested expression given as the text S, for tests inside a macro. */
function textSubject(s) {
  s = s.trim().replace(/^[&*\s]+|^mut\s+/g, "");
  let m;
  while ((m = /^(.*)\.(\w+)\(\)$/.exec(s)) && CONVERSION.has(m[2])) s = m[1];
  if ((m = /\.(\w+)\(\)$/.exec(s))) return [`.${m[1]}()`, false];
  if ((m = /\.(\w+)$/.exec(s))) return [`.${m[1]}`, false];
  return /^\w+$/.test(s) ? [s, true] : [clip(s), false];
}

/** The constants in the text S of a pattern: `Kind::A | Kind::B(_)` gives both paths. */
function textConstants(s) {
  return s.split(/\s+if\s+/)[0].split("|").map((a) => /^\s*&?\s*(?:Some|Ok|Err)?\s*\(?\s*([A-Z]\w*(?:::\w+)*)/.exec(a)?.[1])
    .filter((v) => v && !OPTIONAL.has(v));
}

const isTypeTest = (x) => /^(typeof|type_of)/.test(strip(x).toks) || /^typeof\b/.test(text(strip(x)));

/** The index of the first comma of S outside brackets, or -1. */
function topLevelComma(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if ("([{".includes(s[i])) depth++;
    else if (")]}".includes(s[i])) depth--;
    else if (s[i] === "," && depth === 0) return i;
  }
  return -1;
}

/** The key of the definition named NAME among those that the code at node X refers to, or null. */
function definitionOf(names, x, name) {
  if (!names.resolves(x.src)) return null;
  let out = null;
  names.refs(x, (r) => { if (r.key !== null && r.name === name) out ??= r.key; });
  return out;
}

/**
 * Every discrimination in the parsed file SRC: [{node, subject, value, local, of}], of the key of the definition of
 * the type or the function that is the subject, or null. NAMES are the projectNames of the code read.
 */
function testsIn(src, names) {
  const out = [];
  // AT holds the constant, TESTED the subject, where they are nodes of their own
  const push = (node, [subject, local], value, at, tested) => {
    if (local && /^(self|this)$/.test(subject)) return;
    const variant = local && /^(.*[A-Za-z_>])(::|\.)(\w+)$/.exec(value);
    if (variant) out.push({ node, subject: `${variant[1]}${variant[2]}*`, value: variant[3], local: false,
      of: definitionOf(names, at, variant[1].split(/::|\./).pop()) });
    else out.push({ node, subject, value, local, of: tested && /^\w+\(\)$/.test(subject) ? definitionOf(names, tested, subject.slice(0, -2)) : null });
  };
  const add = (node, subj, value, at) => push(node, subjectKey(subj), value, at, subj);
  const arms = (n, subject, top) => {
    for (const c of n.c) {
      if (c === subject || (SWITCH.test(c.kind) && c !== top)) continue;
      if (ARM.test(c.kind)) {
        // the label of an arm is its pattern; without one, its value (`case "a":`), then whatever comes first
        const fields = ["pattern", "value", "label"].map((f) => c.c.filter((l) => l.field === f)).find((ls) => ls.length);
        const labels = fields ?? c.c.filter((l) => ALTERNATIVES.test(l.kind));
        for (const l of labels.length ? labels : c.c.slice(0, 1)) for (const v of labelConstants(l)) add(c, subject, v, l);
      }
      arms(c, subject, top);
    }
  };
  const visit = (n) => {
    const op = n.toks.trim();
    if (n.c.length === 2 && EQUALITY.has(op)) {
      const [l, r] = n.c, cl = constant(l), cr = constant(r);
      if (!isTypeTest(l) && !isTypeTest(r)) {
        if (cr !== null && cl === null) add(n, l, cr, r);
        else if (cl !== null && cr === null) add(n, r, cl, l);
      }
    } else if (n.c.length === 2 && (op === "in" || op === "not in") && LIST.test(strip(n.c[1]).kind)) {
      for (const el of strip(n.c[1]).c) {
        const c = constant(el);
        if (c !== null) add(n, n.c[0], c, el);
      }
    } else if (SWITCH.test(n.kind)) {
      const subject = child(n, "value") ?? child(n, "condition") ?? child(n, "subject") ?? child(n, "operand");
      if (subject && !isTypeTest(subject)) arms(n, subject, n);
    } else if (child(n, "pattern") && child(n, "value") && /condition|if_let|let_chain/.test(n.kind)) {
      for (const v of labelConstants(child(n, "pattern"))) add(n, child(n, "value"), v, child(n, "pattern"));
    } else if (n.kind === "macro_invocation" && /^matches$/.test(child(n, "macro")?.t ?? "")) {
      // Rust: matches!(subject, pattern); a macro's arguments are tokens, so they are read as text
      const inner = text(n.c[n.c.length - 1]).slice(1, -1), comma = topLevelComma(inner);
      if (comma > 0) for (const v of textConstants(inner.slice(comma + 1))) push(n, textSubject(inner.slice(0, comma)), v, n.c[n.c.length - 1], null);
    } else if (/^(call|call_expression|method_invocation|invocation_expression)$/.test(n.kind)) {
      const f = child(n, "function") ?? child(n, "name") ?? child(n, "method"), args = child(n, "arguments");
      const name = f && (f.c.length ? memberName(f) : f.t), receiver = child(n, "object") ?? child(n, "receiver") ?? (f?.c.length ? f.c[0] : null);
      if (name && CONTAINS.has(name) && receiver && args?.c.length === 1 && LIST.test(strip(receiver).kind)) {
        for (const el of strip(receiver).c) {
          const c = constant(el);
          if (c !== null) add(n, args.c[0], c, el);
        }
      }
    }
    n.c.forEach(visit);
  };
  visit(src.root);
  return out;
}

/** Every discrimination in the parsed files SRCS, one per site: {file, def, subject, value, local, of} (see testsIn). */
export function discriminations(srcs, { tests = false } = {}) {
  const sites = [], names = projectNames(srcs);
  for (const src of srcs) {
    const outer = bodies([src], { tests: true }).filter((b) => !b.nested);
    for (const t of testsIn(src, names)) {
      const b = outer.find((x) => x.fn.s <= t.node.s && t.node.e <= x.fn.e);
      if (b?.test && !tests) continue;
      sites.push({ file: src.file, def: b ? b.name : "(top level)", subject: t.subject, value: t.value, local: t.local, of: t.of });
    }
  }
  return sites;
}

const qualified = (s) => `${s.file}#${s.def}`;
const intersect = (a, b) => new Set([...a].filter((x) => b.has(x)));
const folders = (f) => f.split("/").slice(0, -1);

/** True when files A and B are in one folder, or in a folder and its parent. */
function near(a, b) {
  const [upper, lower] = [folders(a), folders(b)].sort((x, y) => x.length - y.length);
  return lower.length - upper.length <= 1 && upper.every((s, i) => s === lower[i]);
}

/** The families of FAMS that definition G joins: those holding most of its values, as design.discriminators decides. */
function joined(g, fams) {
  const cands = fams.filter((f) => 2 * intersect(g.values, f.values).size > g.values.size);
  if (cands.length < 2) return cands;
  const own = (f) => {
    const others = new Set(cands.filter((x) => x !== f).flatMap((x) => [...x.values]));
    return [...intersect(g.values, f.values)].filter((v) => !others.has(v));
  };
  const distinct = cands.filter((f) => own(f).length);
  if (distinct.length) return distinct;
  return cands.filter((f) => [...f.files].some((x) => near([...g.files][0], x)));
}

/** The sites SS of one subject split into families: [{values, definitions, files, tested: Map(def -> values)}]. */
export function families(ss) {
  const byDef = new Map();
  for (const s of ss) {
    if (!byDef.has(qualified(s))) byDef.set(qualified(s), []);
    byDef.get(qualified(s)).push(s);
  }
  const seeds = [...byDef].sort((x, y) => y[1].length - x[1].length).map(([d, s]) => {
    const vs = new Set(s.map((x) => x.value));
    return { values: vs, definitions: new Set([d]), files: new Set([s[0].file]), tested: new Map([[d, vs]]) };
  });
  let fams = [];
  for (const g of seeds) {
    const into = new Set(joined(g, fams));
    const merged = [g, ...into].reduce((a, b) => ({
      values: new Set([...a.values, ...b.values]), definitions: new Set([...a.definitions, ...b.definitions]),
      files: new Set([...a.files, ...b.files]), tested: new Map([...a.tested, ...b.tested]) }));
    fams = [...fams.filter((f) => !into.has(f)), merged];
  }
  return fams.sort((x, y) => y.definitions.size - x.definitions.size);
}

const numbers = (vs) => [...vs].every((v) => /^-?[0-9]/.test(v));
const sorted = (vs) => [...vs].sort();

function acrossFiles(f) {
  const fs = [...f.files];
  return fs.length > 1 && !fs.every((a) => fs.every((b) => near(a, b)));
}

const USAGE = "usage: node discriminators.mjs [--tests] PATH...";

if (isMain(import.meta.url)) {
  const { paths, flags } = parseArgs(process.argv.slice(2), { flags: ["--tests"] }, USAGE);
  const tests = flags.has("--tests"), { files, unread } = sourceFiles(paths, { tests });
  reportUnread(unread);
  const sites = discriminations(await parseAll(files), { tests });
  const bySubject = new Map(), meanings = new Map();
  for (const s of sites) {
    const k = `${s.subject}\u0000${s.of ?? ""}`;
    if (!bySubject.has(k)) bySubject.set(k, []);
    bySubject.get(k).push(s);
    if (!meanings.has(s.subject)) meanings.set(s.subject, new Set());
    meanings.get(s.subject).add(s.of);
  }
  const rows = [...bySubject.values()].map((ss) => ({ subject: ss[0].subject, of: ss[0].of, ss, definitions: sorted(new Set(ss.map(qualified))),
    values: sorted(new Set(ss.map((s) => s.value))) }))
    .sort((x, y) => y.definitions.length - x.definitions.length || y.ss.length - x.ss.length);
  for (const { subject, of, ss, definitions, values: vs } of rows) {
    if (definitions.length < 2 && ss.length < 3) continue;
    console.log(`${subject.padEnd(24)} tested in ${definitions.length} definition(s), ${ss.length} site(s), values ${vs.join(" ")}`);
    const home = of?.split("#")[0], outside = new Set(ss.filter((s) => s.file !== home).map(qualified)).size;
    if (home && (outside || meanings.get(subject).size > 1)) {
      console.log(`  [defined in ${home}, tested outside it in ${outside} definition(s)]`);
    }
    const fams = families(ss);
    if (fams.length === 1) {
      if (acrossFiles(fams[0]) && !numbers(fams[0].values)) console.log(`  [across files: ${sorted(fams[0].files).join(", ")}]`);
      definitions.forEach((d) => console.log(`     ${d}`));
    } else {
      console.log(`  ${fams.length} families of values (one idiom repeated):`);
      for (const f of fams) {
        const note = numbers(f.values) ? "   [numbers: bounds or counts, rarely kinds]"
          : acrossFiles(f) ? `   [across files: ${sorted(f.files).join(", ")}]` : "";
        console.log(`    family ${sorted(f.values).join(" ")}${note}`);
        for (const d of sorted(f.definitions)) {
          const tv = f.tested.get(d);
          console.log(`       ${d}${tv.size === f.values.size ? "" : `  ${sorted(tv).join(" ")}`}`);
        }
      }
    }
  }
}
