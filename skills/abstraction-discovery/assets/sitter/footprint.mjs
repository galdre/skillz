// Finds functions that probably do one job in different code, in every language that langs.mjs reads, as
// design.footprint does for Clojure: they use the same member names and refer to the same project definitions,
// though their syntax shares nothing that anti-unification could see.
//
//   node footprint.mjs [--top N] [--tests] PATH...
//
// The footprint of a body is a set of keys: the member names it reads, writes or calls (`x.price`, `x["price"]`, `{
// price: ... }`, `x.total()`), as .price; the short strings it uses as values ("backordered"); and the names it
// refers to that the code read defines (a function, a type, a constant). In Rust, JavaScript and TypeScript a name
// is followed through modules and imports, and its key is file#name; in every other language, and where names.mjs
// cannot tell which of several definitions is meant, its key is the bare name. Locals, and names that the code read
// does not define (the language's own, a library's), are left out, and so is the body's own name. A key is weighted
// by its rarity, log(N / df) over the bodies. Two bodies score the weighted Jaccard of their footprints; the search
// through an index of each body's rarest keys finds every pair that scores at least 0.3 and shares at least 3 keys.
//
// Pairs that antiunify.mjs reports (the same syntax) are left out. Pairs are ranked by the weight they share, and
// joined into families: functions connected through the top pairs are one entry. A pair where one refers to the
// other is marked: a caller and its callee share keys without doing one job.
import { existsSync } from "node:fs";

import { reported } from "./antiunify.mjs";
import { projectNames } from "./names.mjs";
import { bodies, child, isMain, parseAll, parseArgs, reportUnread, shapes, sourceFiles } from "./read.mjs";

const MEMBER_KIND = /^(property_identifier|field_identifier|shorthand_property_identifier(_pattern)?|shorthand_field_identifier)$/;
const NAMED = /_item$|declaration$|definition$|_spec$|^(class|module|method|singleton_method)$/;

/** The names the parsed files SRCS define outside function bodies: functions, methods, types, constants, modules. */
export function definedNames(srcs) {
  const out = new Set();
  const visit = (n) => {
    if (NAMED.test(n.kind)) {
      let name = child(n, "name") ?? child(n, "declarator");
      while (name && name.c.length) name = child(name, "name") ?? child(name, "declarator");
      if (name?.t && name.t.length > 1) out.add(name.t);
    }
    for (const c of n.c) if (!(n.fn && c.field === "body")) visit(c);
  };
  srcs.forEach((s) => visit(s.root));
  return out;
}

/** The footprint of body B: a Set of keys. DEFINED holds the names the code read defines, NAMES is their projectNames. */
export function footprint(b, defined, names) {
  const out = new Set(), spec = b.src.spec, resolves = names.resolves(b.src);
  // the arguments of a Rust macro are tokens: a member is a name after a dot
  const member = (x) => MEMBER_KIND.test(x.kind) || (x.id && (x.field === "field" || x.field === "property" || x.field === "attribute"))
    || (resolves && x.kind === "identifier" && /[^.]\.$/.test(x.src.text.slice(x.s - 2, x.s)));
  const visit = (x) => {
    if (!x.c.length) {
      if (member(x)) out.add(`.${x.t}`);
      else if (spec.string.test(x.kind)) {
        const s = x.t.replace(/^[bru]*["'`]|["'`]$/g, "");
        if (/^[A-Za-z][\w-]{1,30}$/.test(s)) out.add(JSON.stringify(s));
      } else if (!resolves && !x.local && x.t !== "$self" && /identifier$|^constant$/.test(x.kind) && defined.has(x.t)) out.add(x.t);
    }
    x.c.forEach(visit);
  };
  visit(b.tree);
  if (resolves) names.refs(child(b.fn, "body"), ({ key, name, member: m }) => {
    // `self.total()` is in already, as .total
    if (m && out.has(`.${name}`)) return;
    if (key !== null || (!m && defined.has(name))) out.add(key ?? name);
  });
  return out;
}

/** The outermost bodies of the parsed files SRCS, each with keys (its footprint) and own (the key it defines). */
export function footprints(srcs, { tests = false } = {}) {
  const defined = definedNames(srcs), names = projectNames(srcs);
  return bodies(srcs, { tests }).filter((b) => !b.nested).map((b) => {
    const keys = footprint(b, defined, names);
    const own = names.resolves(b.src) ? names.definition(b.fn).key : b.self && defined.has(b.self) ? b.self : null;
    keys.delete(own);
    return { ...b, keys, own };
  });
}

const defOf = (b) => `${b.file}:${b.line}#${b.name}`;

/** Pairs of FPS scoring at least MIN_SCORE and sharing at least MIN_SHARED keys, ranked by the weight they share. */
export function pairs(fps, { minScore = 0.3, minShared = 3, skip = () => false } = {}) {
  fps = fps.filter((f) => f.keys.size >= minShared);
  const df = new Map();
  for (const f of fps) for (const k of f.keys) df.set(k, (df.get(k) ?? 0) + 1);
  const w = (k) => Math.log(fps.length / df.get(k));
  const sorted = fps.map((f) => [...f.keys].sort((a, b) => w(b) - w(a) || a.localeCompare(b)));
  const total = sorted.map((ks) => ks.reduce((s, k) => s + w(k), 0));
  const index = new Map();
  sorted.forEach((ks, i) => ks.forEach((k) => (index.get(k) ?? index.set(k, []).get(k)).push(i)));
  const best = new Map();
  fps.forEach((a, i) => {
    const ks = sorted[i], need = (1 - minScore) * total[i];
    let acc = 0, prefix = 0;
    while (prefix < ks.length && acc <= need) acc += w(ks[prefix++]);
    for (const j of new Set(ks.slice(0, prefix).flatMap((k) => index.get(k)))) {
      if (j <= i) continue;
      const b = fps[j];
      if (defOf(a) === defOf(b)) continue;
      const shared = ks.filter((k) => b.keys.has(k)), sw = shared.reduce((s, k) => s + w(k), 0);
      const score = sw / (total[i] + total[j] - sw);
      if (score < minScore || shared.length < minShared || skip(a, b)) continue;
      const key = [defOf(a), defOf(b)].sort().join("\u0000");
      if (!best.has(key) || best.get(key).weight < sw) best.set(key, { a, b, score, weight: sw, shared });
    }
  });
  return [...best.values()].sort((x, y) => y.weight - x.weight);
}

/** The first N entries of the ranked pairs PS, pairs joined into families of connected functions. */
export function families(ps, n) {
  const parent = new Map(), order = [];
  const root = (x) => {
    while (parent.get(x) !== x) x = parent.get(x);
    return x;
  };
  for (const p of ps) {
    const a = defOf(p.a), b = defOf(p.b);
    const nFams = new Set([...parent.keys()].map(root)).size;
    if (!parent.has(a) && !parent.has(b) && nFams >= n) break;
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = root(a), rb = root(b);
    if (ra !== rb) parent.set(ra, rb);
    order.push(p);
  }
  const fams = new Map();
  for (const p of order) {
    const r = root(defOf(p.a));
    if (!fams.has(r)) fams.set(r, []);
    fams.get(r).push(p);
  }
  return [...fams.values()].map((pairs) => ({ pairs, members: [...new Map(pairs.flatMap((p) => [p.a, p.b]).map((m) => [defOf(m), m])).values()]
    .sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line) }));
}

const where = (b) => `${b.file}:${b.line} ${b.name}`;
const USAGE = "usage: node footprint.mjs [--top N] [--tests] PATH...";

if (isMain(import.meta.url)) {
  const { paths, flags, values } = parseArgs(process.argv.slice(2), { flags: ["--tests"], valued: ["--top"] }, USAGE);
  const top = Number(values["--top"] ?? 30), tests = flags.has("--tests");
  const { files, unread } = sourceFiles(paths.filter((p) => existsSync(p)), { tests });
  reportUnread(unread);
  const fps = footprints(await parseAll(files), { tests });
  console.error(`comparing ${fps.length} bodies`);
  const shapeSets = new Map(), shapesOf = (u) => shapeSets.get(u) ?? shapeSets.set(u, shapes(u.tree)).get(u);
  let leftOut = 0;
  const ps = pairs(fps, { skip: (a, b) => (reported(a, b, {}, shapesOf) ? (leftOut++, true) : false) });
  const calls = (a, b) => (b.own && a.keys.has(b.own)) || (a.own && b.keys.has(a.own));
  const fams = families(ps, top);
  for (const { members, pairs: fp } of fams) {
    if (fp.length === 1) {
      const { a, b, score, weight, shared } = fp[0];
      console.log(`${score.toFixed(2)}  ${where(a)}  ~  ${where(b)}   shared weight ${weight.toFixed(1)}${calls(a, b) ? "  [one calls the other]" : ""}`);
      console.log(`    ${shared.slice(0, 12).join(" ")}${shared.length > 12 ? ` ... (${shared.length})` : ""}`);
    } else {
      const files = new Set(members.map((m) => m.file)), freq = new Map();
      for (const p of fp) for (const k of p.shared) freq.set(k, (freq.get(k) ?? 0) + 1);
      console.log(`== family of ${members.length} definitions, ${fp.length} pairs, in ${files.size} file${files.size === 1 ? "" : "s"}; best ${fp[0].score.toFixed(2)}`);
      members.forEach((m) => console.log(`   ${where(m)}`));
      console.log(`    shared most: ${[...freq].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k]) => k).join(" ")}`);
      const cs = fp.filter((p) => calls(p.a, p.b)).length;
      if (cs) console.log(`    ${cs} of its pairs are a caller and its callee`);
    }
    console.log();
  }
  console.log(`${ps.length} pairs; ${fams.reduce((s, f) => s + f.pairs.length, 0)} shown in ${fams.length} entries; ${leftOut} left out as step-1 pairs`);
}
