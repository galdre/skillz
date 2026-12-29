// Following a Rust name to its definition: the modules of each crate, their items, `use` (renamed, grouped, glob,
// re-exported, or inside a function), the crates of the code read by the names in their Cargo.toml, and `Self`.
// An item that a macro makes is known where a path names its module.
//
// Not followed: the type of a value (`x.total()`), and the version of a crate. A name that no module, import or crate
// of the code read explains comes from outside it (std, a dependency) and is left out.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, normalize, resolve } from "node:path";

import { applied, child, localsAround, text } from "./read.mjs";

/** The answer for a name that comes from outside the code read; null is the answer when that is not known. */
const OUTSIDE = { kind: "outside" };
const TYPE = /^(struct|enum|union|trait)_item$/;
const VALUE = /^(function|const|static|function_signature)_(item)$|^function_signature_item$/;
const DECLARES = /_item$|^(use|extern_crate)_declaration$|^macro_definition$/;
const PATH = /^scoped_(type_)?identifier$/;
const LEAF = /^(identifier|type_identifier)$/;
const ROOT_FILE = /(^|\/)(lib|main|build)\.rs$|(^|\/)(bin|tests|examples|benches)\/[^/]+(\/main)?\.rs$/;
const push = (map, k, v) => (map.get(k) ?? map.set(k, []).get(k)).push(v);

/** The segments of the path or type node X (`a::b::<T>::c` gives a, b, c; a leading `::` is a segment), or null. */
function segments(x) {
  if (!x) return null;
  if (!x.c.length) return [x.t];
  if (PATH.test(x.kind)) {
    const p = child(x, "path"), before = p ? segments(p) : ["::"];
    return before && [...before, child(x, "name").t];
  }
  if (x.kind === "generic_type" || x.kind === "reference_type") return segments(child(x, "type"));
  if (x.kind === "generic_type_with_turbofish") return segments(child(x, "type"));
  return null;
}

/** The imports of the `use` argument X under the segments BEFORE: [{as, segs}], as "*" for a glob. */
function imports(x, before = []) {
  switch (x.kind) {
    case "use_list": return x.c.flatMap((c) => imports(c, before));
    case "scoped_use_list": return imports(child(x, "list"), [...before, ...(child(x, "path") ? segments(child(x, "path")) : ["::"])]);
    case "use_wildcard": return [{ as: "*", segs: [...before, ...(x.c.length ? segments(x.c[0]) : [])] }];
    case "use_as_clause": return imports(child(x, "path"), before).map((i) => ({ ...i, as: child(x, "alias").t }));
    case "self": return before.length ? [{ as: before[before.length - 1], segs: before }] : [];
    default: {
      const segs = segments(x);
      return segs ? [{ as: segs[segs.length - 1], segs: [...before, ...segs] }] : [];
    }
  }
}

/** The name under which other crates see the library whose root file is PATH, from its Cargo.toml, or null. */
function crateName(path) {
  for (let d = dirname(path); ; d = join(d, "..")) {
    const manifest = join(d, "Cargo.toml");
    if (existsSync(manifest)) {
      const toml = readFileSync(manifest, "utf8");
      const table = (t) => toml.split(/^(?=\s*\[)/m).find((s) => s.trimStart().startsWith(`[${t}]`)) ?? "";
      const value = (t, k) => new RegExp(`^\\s*${k}\\s*=\\s*["']([^"']+)["']`, "m").exec(table(t))?.[1];
      if (normalize(join(d, value("lib", "path") ?? "src/lib.rs")) !== normalize(path)) return null;
      return (value("lib", "name") ?? value("package", "name"))?.replace(/-/g, "_") ?? null;
    }
    if (resolve(d) === resolve(d, "..")) return null;
  }
}

export function rustNames(srcs) {
  // A scope is a module, or a block that holds items or `use`: {src, path, items, uses, globs, up, mod, parent, makes}. up
  // is the scope around a block, mod the module a scope is in, parent the module above a module; makes says that a
  // macro stands among the items of a module, and can have made some.
  const scopes = new Map(), fileScope = new Map(), impls = [], declared = [], macros = new Map(), all = [];
  const newScope = (src, path, up, parent = null) => {
    const s = { src, path, items: new Map(), uses: new Map(), globs: [], up, mod: null, parent, makes: false };
    s.mod = up ? up.mod : s;
    return s;
  };
  const keyOf = (s, name) => `${s.src.file}#${s.path}${name}`;
  const define = (s, name, entry) => {
    push(s.items, name, entry);
    if (entry.kind === "type" || entry.kind === "value") all.push([name, entry.key]);
  };

  const declare = (c, s, before) => {
    const name = child(c, "name")?.t;
    if ((c.kind === "expression_statement" ? c.c[0] : c)?.kind === "macro_invocation") s.makes = true;
    if (c.kind === "mod_item") {
      const body = child(c, "body"), entry = { kind: "mod", scope: null };
      if (body) {
        entry.scope = newScope(c.src, `${s.path}${name}::`, null, s.mod);
        scopes.set(body, entry.scope);
        fill(body, entry.scope);
      } else declared.push({ entry, s, name, at: /^#\[\s*path\s*=\s*"([^"]+)"/.exec(before.map(text).find((t) => /^#\[\s*path\b/.test(t)) ?? "")?.[1] });
      define(s, name, entry);
    } else if (TYPE.test(c.kind)) define(s, name, { kind: "type", key: keyOf(s, name) });
    else if (c.kind === "type_item") define(s, name, { kind: "type", key: keyOf(s, name), alias: segments(child(c, "type")), scope: s });
    else if (VALUE.test(c.kind)) define(s, name, { kind: "value", key: keyOf(s, name) });
    else if (c.kind === "macro_definition") push(macros, name, `${keyOf(s, name)}!`);
    else if (c.kind === "foreign_mod_item") child(c, "body")?.c.forEach((d) => declare(d, s, []));
    else if (c.kind === "extern_crate_declaration") push(s.uses, child(c, "alias")?.t ?? name, ["::", name]);
    else if (c.kind === "use_declaration") {
      for (const i of imports(child(c, "argument"))) i.as === "*" ? s.globs.push(i.segs) : push(s.uses, i.as, i.segs);
    }
  };
  const inside = (n, s) => {
    if (n.kind === "impl_item" || n.kind === "trait_item") impls.push({ node: n, s });
    for (const c of n.c) {
      if (c.kind === "block" && c.c.some((d) => DECLARES.test(d.kind))) {
        const b = newScope(n.src, s.path, s);
        scopes.set(c, b);
        fill(c, b);
      } else inside(c, s);
    }
  };
  const fill = (n, s) => n.c.forEach((c, i) => {
    let j = i;
    while (j > 0 && n.c[j - 1].kind === "attribute_item") j--;
    declare(c, s, n.c.slice(j, i));
    if (c.kind !== "mod_item") inside(c, s);
  });
  for (const src of srcs) {
    const s = newScope(src, "", null);
    scopes.set(src.root, s);
    fileScope.set(normalize(src.path), s);
    fill(src.root, s);
  }

  // `mod x;` is x.rs or x/mod.rs, beside a crate's root and a mod.rs, and in the folder named for any other file
  for (const { entry, s, name, at } of declared) {
    const path = s.src.path, dir = dirname(path), inner = s.path.split("::").filter(Boolean);
    const own = /^(lib|main|mod)\.rs$/.test(basename(path)) ? [dir] : [join(dir, basename(path, ".rs")), dir];
    const places = at ? [join(dir, ...inner, at)] : own.flatMap((d) => [join(d, ...inner, `${name}.rs`), join(d, ...inner, name, "mod.rs")]);
    const found = places.map((p) => fileScope.get(normalize(p))).find((f) => f && f !== s.mod && !f.parent);
    entry.scope = found ?? places.map((p) => fileScope.get(normalize(p))).find((f) => f && f !== s.mod) ?? null;
    if (found) found.parent = s.mod;
  }
  const rootOf = (s) => {
    const seen = new Set();
    while (s.parent && !seen.has(s)) (seen.add(s), s = s.parent);
    return s;
  };
  const crates = new Map();
  for (const src of srcs) {
    const s = fileScope.get(normalize(src.path)), name = s.parent ? null : crateName(src.path);
    // two crates of one name: which one is meant is not known
    if (name) crates.set(name, { kind: "mod", scope: crates.has(name) ? null : s });
  }

  // SPACE looks for what can stand before `::`; otherwise a function, a type or a constant goes before a module
  const pick = (es, space) => (space ? es.find((e) => e.kind !== "value") : es.find((e) => e.kind !== "mod") ?? es[0]) ?? null;
  const busy = new Set(), ids = new Map(), memo = new Map();
  const idOf = (s) => ids.get(s) ?? ids.set(s, ids.size).get(s);

  /** What NAME means among the items and imports of scope S alone. */
  const within = (s, name, space) => {
    const own = pick(s.items.get(name) ?? [], space);
    if (own) return own;
    const at = `${idOf(s)} ${name} ${space}`;
    if (busy.has(at)) return OUTSIDE;
    busy.add(at);
    try {
      let known = true;
      for (const segs of s.uses.get(name) ?? []) {
        const r = follow(segs, s, space);
        if (r && r !== OUTSIDE) return r;
        known = known && r === OUTSIDE;
      }
      if (s.uses.has(name)) return known ? OUTSIDE : null;
      for (const segs of s.globs) {
        const g = follow(segs, s, true);
        const r = g?.kind === "mod" && g.scope ? within(g.scope, name, space) : g?.kind === "mod" ? null : g && OUTSIDE;
        if (r && r !== OUTSIDE) return r;
        known = known && r === OUTSIDE;
      }
      return known ? OUTSIDE : null;
    } finally {
      busy.delete(at);
    }
  };

  /** What NAME alone means in scope S. */
  const lookup = (s, name, space) => {
    const at = `${idOf(s)} ${name} ${space}`;
    if (!busy.size && memo.has(at)) return memo.get(at);
    let known = true, out = null;
    for (let x = s; x && !out; x = x.up) {
      const r = within(x, name, space);
      if (r && r !== OUTSIDE) out = r;
      known = known && r === OUTSIDE;
    }
    out ??= (space && crates.get(name)) || (known ? OUTSIDE : null);
    if (!busy.size) memo.set(at, out);
    return out;
  };

  /**
   * What the path SEGS means in scope S, inside the type of key SELF: an entry, {kind: "member", owner, name, key} for
   * `Type::name` (key null when the type has no function of that name), OUTSIDE, or null.
   */
  const follow = (segs, s, space = false, self = null) => {
    let [first, ...rest] = segs, cur;
    const mod = (m) => (m ? { kind: "mod", scope: m } : null);
    if (first === "::") {
      cur = crates.get(rest[0]) ?? OUTSIDE;
      rest = rest.slice(1);
    } else if (first === "crate" || first === "$crate") {
      const r = rootOf(s.mod);
      cur = ROOT_FILE.test(r.src.path) ? mod(r) : null;
    } else if (first === "self") cur = mod(s.mod);
    else if (first === "super") cur = mod(s.mod.parent);
    else if (first === "Self") cur = self && { kind: "type", key: self };
    else cur = lookup(s, first, rest.length > 0 || space);
    for (let i = 0; i < rest.length; i++) {
      for (let n = 0; cur?.alias && n < 5; n++) cur = follow(cur.alias, cur.scope, true);
      if (!cur || cur === OUTSIDE) return cur;
      if (cur.kind === "mod") {
        if (!cur.scope) return null;
        const at = cur.scope, name = rest[i];
        cur = name === "super" ? mod(at.parent) : within(at, name, space || i < rest.length - 1);
        // the path says that the module has it, so a macro there made it
        if (cur === OUTSIDE && at.makes && !at.uses.has(name)) cur = { kind: /^[A-Z][a-z]/.test(name) ? "type" : "value", key: keyOf(at, name) };
      } else if (cur.kind === "type" && i === rest.length - 1) {
        return { kind: "member", owner: cur.key, name: rest[i], key: methods.get(cur.key)?.has(rest[i]) ? `${cur.key}::${rest[i]}` : null };
      } else return null;
    }
    return cur;
  };

  // The functions of each type, over all its impls, and of each trait
  const methods = new Map(), owners = new Map();
  for (const { node, s } of impls) {
    const type = child(node, "type");
    let r = node.kind === "trait_item" ? { key: keyOf(s, child(node, "name").t) } : null;
    if (!r) {
      const segs = segments(type);
      r = segs && follow(segs, s, true);
      for (let n = 0; r?.alias && n < 5; n++) r = follow(r.alias, r.scope, true);
    }
    const key = r?.key ?? keyOf(s, text(type).replace(/\s+/g, " "));
    owners.set(node, key);
    if (!methods.has(key)) methods.set(key, new Set());
    for (const m of child(node, "body")?.c ?? []) if (VALUE.test(m.kind)) methods.get(key).add(child(m, "name").t);
  }
  const ownerOf = (n) => {
    for (let p = n.p; p; p = p.p) if (owners.has(p)) return owners.get(p);
    return null;
  };
  const scopeOf = (n) => {
    for (let p = n; p; p = p.p) if (scopes.has(p)) return scopes.get(p);
    return null;
  };
  const isTypeParameter = (n, name) => {
    for (let p = n; p; p = p.p) {
      if (child(p, "type_parameters")?.c.some((t) => (child(t, "name") ?? t).t === name)) return true;
    }
    return false;
  };

  const refs = (start, emit) => {
    let locals = localsAround(start);
    const path = (n, segs, s, self, call) => {
      if (segs.length === 1 && !call && locals.has(segs[0])) return;
      const name = segs[segs.length - 1];
      let r = follow(segs, s, false, self);
      if (r === OUTSIDE && segs.length > 1 && isTypeParameter(n, segs[0])) r = null;
      if (segs.length === 1 && locals.has(name) && r?.kind !== "value") return;
      if (r === null) emit({ key: null, name, call, member: /^[A-Z]/.test(segs[segs.length - 2] ?? "") });
      else if (r.kind === "member") {
        if (segs[0] !== "Self") emit({ key: r.owner, name: r.owner.split(/[#:]/).pop(), call: false, member: false });
        // a variant, or a function that a trait or a derive gives to the type
        if (r.key || call) emit({ key: r.key, name, call, member: true });
      } else if (r.key) emit({ key: r.key, name, call, member: false });
    };
    const macro = (name) => {
      const ks = macros.get(name) ?? [];
      if (ks.length) emit({ key: ks.length === 1 ? ks[0] : null, name: `${name}!`, call: true, member: false });
    };
    // a macro's arguments are tokens: a path is its names with `::` between them, a call a name before `(`
    const tokens = (n, s, self) => {
      const src = n.src.text, name = (x) => x && !x.c.length && /^(identifier|type_identifier|self|super|crate|metavariable)$/.test(x.kind);
      for (let i = 0; i < n.c.length; i++) {
        const x = n.c[i];
        if (!name(x)) {
          visit(x, s, self);
          continue;
        }
        const before = src.slice(n.s, x.s).trimEnd(), segs = [x.t];
        let last = x;
        while (name(n.c[i + 1]) && src.slice(last.e, n.c[i + 1].s).trim() === "::") {
          last = n.c[++i];
          segs.push(last.t);
        }
        const after = src.slice(last.e, n.e).trimStart(), call = after.startsWith("(");
        if (before.endsWith(".") && !before.endsWith("..")) emit({ key: null, name: last.t, call, member: true });
        else if (/^!\s*[([{]/.test(after)) macro(last.t);
        else if (!(segs.length === 1 && /^(:(?!:)|=(?!=))/.test(after)) && !/^(\$(?!crate$)|self$)/.test(segs[0])) path(x, segs, s, self, call);
      }
    };
    const visit = (n, s, self) => {
      s = scopes.get(n) ?? s;
      self = owners.get(n) ?? self;
      if (n.kind === "attribute_item" || n.kind === "inner_attribute_item" || n.kind === "visibility_modifier") return;
      if (n.kind === "use_declaration") {
        if (n.c[0].kind === "visibility_modifier") for (const i of imports(child(n, "argument"))) if (i.as !== "*") path(n, i.segs, s, self, false);
        return;
      }
      if (n.kind === "token_tree") return tokens(n, s, self);
      if (n.kind === "macro_invocation") {
        macro(segments(child(n, "macro"))?.pop());
        return n.c.filter((c) => c.field !== "macro").forEach((c) => visit(c, s, self));
      }
      const call = n.field === "function" || applied(n);
      if (PATH.test(n.kind)) {
        const segs = segments(n);
        if (segs) path(n, segs, s, self, call);
        else emit({ key: null, name: child(n, "name").t, call, member: true });
        // the types given to a generic type inside the path: `Vec::<Order>::new`
        const given = (x) => x.c.forEach((c) => (c.kind === "type_arguments" || c.kind === "bracketed_type" ? visit(c, s, self) : given(c)));
        return given(n);
      }
      if (n.kind === "field_identifier" && n.field === "field" && n.p.kind === "field_expression") {
        const own = n.p.c[0].kind === "self" && methods.get(self)?.has(n.t) ? `${self}::${n.t}` : null;
        return emit({ key: own, name: n.t, call: n.p.field === "function", member: true });
      }
      if (LEAF.test(n.kind)) {
        const names = n.field === "name" && /_item$|^(macro_definition|type_parameter|const_parameter|enum_variant|type_binding)$/.test(n.p.kind);
        if (!names && !/^(label|lifetime|bounded_type)$/.test(n.p.kind) && n.t !== "Self") path(n, [n.t], s, self, call);
        return;
      }
      const outer = locals;
      if (n.fn && !outer.size) locals = localsAround(n);
      n.c.forEach((c) => visit(c, s, self));
      locals = outer;
    };
    visit(start, scopeOf(start), ownerOf(start));
  };

  /** The key of the function FN, and whether it belongs to a type. */
  const definition = (fn) => {
    const name = child(fn, "name")?.t ?? (fn.p && child(fn.p, "name")?.t);
    if (!name) return { key: null, member: false };
    const p = fn.p?.p, owner = p && owners.get(p);
    return owner ? { key: `${owner}::${name}`, member: true } : { key: keyOf(scopeOf(fn.p), name), member: false };
  };
  // `x.total()` never calls a function that belongs to no type
  return { refs, definition, keysOf: () => all, methodsAreApart: true };
}
