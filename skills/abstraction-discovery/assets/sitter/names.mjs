// What a name in the source refers to, for footprint and namesakes. In Rust, JavaScript and TypeScript a name is
// followed through modules and imports to the definition it means (names-rust.mjs, names-js.mjs). In every other
// language it stays a bare name.
//
// A definition's key is `file#name`, with the modules and the type around it: `src/a.rs#tests::Order::total`.
import { jsNames } from "./names-js.mjs";
import { rustNames } from "./names-rust.mjs";
import { child, isIdentifier, text } from "./read.mjs";

/** References by bare name, for a language whose imports are not followed; an alias also stands for the name it renames. */
function bareNames() {
  const aliases = new Map();
  const aliasesOf = (src) => {
    if (aliases.has(src)) return aliases.get(src);
    const out = new Map();
    const note = (x) => {
      const alias = child(x, "alias"), name = child(x, "name") ?? child(x, "path");
      if (alias && name) out.set(text(alias).replace(/^\W+/, ""), text(name).split(/[^\w$]+/).filter(Boolean).pop());
      x.c.forEach(note);
    };
    note(src.root);
    aliases.set(src, out);
    return out;
  };
  const refs = (n, emit) => {
    const known = aliasesOf(n.src);
    const add = (name, call) => new Set([name, known.get(name) ?? name]).forEach((m) => emit({ key: null, name: m, call, member: false }));
    const visit = (x) => {
      if (isIdentifier(x)) {
        const f = x.field, p = x.p;
        const callee = f === "function" || f === "constructor" || f === "macro"
          || ((f === "name" || f === "method") && p && /invocation|^call$|method_call/.test(p.kind))
          || ((f === "field" || f === "property" || f === "attribute" || f === "name") && p?.field === "function");
        if (callee || !(f === "name" || f === "declarator" || f === "pattern")) add(x.t, callee);
      } else if (!x.c.length && x.kind === "field_identifier") add(x.t, x.p?.field === "function");
      x.c.forEach(visit);
    };
    visit(n);
  };
  return { refs, definition: () => ({ key: null, member: false }), keysOf: () => [], methodsAreApart: false };
}

/**
 * The names of the parsed files SRCS:
 *
 * - resolves(src): true when names in the file SRC are followed to definitions.
 * - refs(n, emit): calls EMIT once for each reference at or under node N to something that the code read may define, as
 *   {key, name, call, member}. key is the definition's key, or null when it is not known which definition is meant:
 *   then name is all that is known. member is true for a name reached through a value (`x.total()`), whose type is
 *   not known. call is true for a call, and for a function passed to one that calls it (`xs.map(parse)`). Locals, and
 *   names that are known to come from outside the code read, are left out.
 * - definition(fn): {key, member} of the function FN. key is null for a function that no path or import can name.
 * - has(set, def): true when SET, `called` or `referred` of uses, holds DEF, {key, member, name, src}.
 * - uses(ns): {called, referred} over the nodes NS, each {keys, names, members}: sets of keys, of names whose
 *   definition is not known, and of member names.
 */
export function projectNames(srcs) {
  const of = (langs) => srcs.filter((s) => langs.includes(s.lang));
  const rust = rustNames(of(["rust"])), js = jsNames(of(["javascript", "typescript", "tsx"])), bare = bareNames();
  const by = { rust, javascript: js, typescript: js, tsx: js };
  const reader = (src) => by[src.lang] ?? bare;
  // a reference whose definition is not known means the only definition of that name, when there is only one
  const only = new Map();
  for (const r of [rust, js]) {
    for (const [name, key] of r.keysOf()) only.set(name, only.has(name) && only.get(name) !== key ? null : key);
  }
  const refs = (n, emit) => reader(n.src).refs(n, (r) => {
    emit(r.key === null && !r.member && reader(n.src) !== bare ? { ...r, key: only.get(r.name) ?? null } : r);
  });
  const uses = (ns) => {
    const sets = () => ({ keys: new Set(), names: new Set(), members: new Set() });
    const out = { called: sets(), referred: sets() };
    for (const n of ns) {
      refs(n, ({ key, name, call, member }) => {
        const s = call ? out.called : out.referred;
        if (key !== null) s.keys.add(key);
        else (member ? s.members : s.names).add(name);
      });
    }
    return out;
  };
  const has = (set, { key, member, name, src }) => (key !== null && set.keys.has(key)) || set.names.has(name)
    || (set.members.has(name) && (member || !reader(src).methodsAreApart));
  return { resolves: (src) => reader(src) !== bare, refs, definition: (fn) => reader(fn.src).definition(fn), uses, has };
}
