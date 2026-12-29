// Following a JavaScript or TypeScript name to its definition: the top-level names of each file, relative imports and
// `require` (renamed, default, a whole module), and what a file exports again from another.
//
// Not followed: the type of a value (`x.total()`), and an import that is not a relative path. Such an import may be a
// package or, through an alias of the build, a file of the project, so the definition is not known. Node's own modules
// and the global names are outside the code read, and are left out.
import { builtinModules } from "node:module";
import { dirname, join, normalize } from "node:path";

import { applied, child, localsAround, text } from "./read.mjs";

const OUTSIDE = { outside: true };
const BUILTIN = new Set(builtinModules);
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js"];
const FUNCTION = /^(arrow_function|function_expression|function|generator_function)$/;
const LEAF = /^(identifier|type_identifier|shorthand_property_identifier)$/;
const unquote = (x) => text(x).slice(1, -1);

export function jsNames(srcs) {
  const files = new Map(srcs.map((src) => [src.file, { src, own: new Map(), methods: new Map(), imports: new Map(), exports: new Map(),
    stars: [], module: false }]));

  /** The module that SPEC names in FILE: a file read, OUTSIDE for one of Node's own, or null. */
  const target = (spec, file) => {
    if (!spec.startsWith(".")) return spec.startsWith("node:") || BUILTIN.has(spec) ? OUTSIDE : null;
    const exact = normalize(join(dirname(file), spec)), base = exact.replace(/\.(m|c)?js$/, "");
    return files.has(exact) ? exact : EXTENSIONS.map((e) => base + e).find((f) => files.has(f)) ?? null;
  };

  /** The module of `require("./x")` or `await import("./x")`, as target gives it; undefined for any other expression. */
  const required = (x, file) => {
    while (x && /^(await_expression|parenthesized_expression)$/.test(x.kind)) x = x.c[0];
    const f = x?.kind === "call_expression" && child(x, "function"), arg = f && child(x, "arguments")?.c[0];
    return f && (f.t === "require" || f.kind === "import") && arg?.kind === "string" ? target(unquote(arg), file) : undefined;
  };

  for (const [file, m] of files) {
    const own = (name) => m.own.set(name, `${file}#${name}`);
    const bind = (pattern, value) => {
      let from = required(value, file), member = null;
      if (from === undefined && value?.kind === "member_expression") {
        from = required(child(value, "object"), file);
        member = child(value, "property").t;
      }
      const leaf = (x, name) => {
        if (from !== undefined) m.imports.set(x.t, name === null ? { from, space: true } : { from, name });
        else own(x.t);
      };
      const walk = (x, name) => {
        if (/^(shorthand_property_identifier_pattern|identifier)$/.test(x.kind)) leaf(x, x.kind === "identifier" ? name : x.t);
        else if (x.kind === "pair_pattern") walk(child(x, "value"), text(child(x, "key")));
        else if (/assignment_pattern$/.test(x.kind)) walk(child(x, "left"), name);
        else if (/_pattern$/.test(x.kind)) x.c.forEach((c) => walk(c, name));
      };
      walk(pattern, member);
    };
    const declare = (d) => {
      if (!d) return null;
      if (/^(lexical|variable)_declaration$/.test(d.kind)) {
        d.c.filter((v) => v.kind === "variable_declarator").forEach((v) => bind(child(v, "name"), child(v, "value")));
        return null;
      }
      const name = child(d, "name")?.t;
      if (!name || !/declaration$|^function_signature$/.test(d.kind)) return null;
      own(name);
      if (/class_declaration$/.test(d.kind)) {
        m.methods.set(m.own.get(name), new Set(child(d, "body").c.map((x) => (child(x, "name") ?? child(x, "property"))?.t).filter(Boolean)));
      }
      return name;
    };
    /** The value X exported as NAME, by `exports.name = x` or `module.exports = { name: x }`. */
    const give = (name, x) => {
      if (x.kind === "identifier" || x.kind === "shorthand_property_identifier") m.exports.set(name, { local: x.t });
      else if (FUNCTION.test(x.kind) || x.kind === "class") m.exports.set(name, { key: `${file}#${name}` });
    };
    for (const st of m.src.root.c) {
      if (st.kind === "import_statement") {
        m.module = true;
        const source = child(st, "source"), from = source && target(unquote(source), file), clause = st.c.find((c) => c.kind === "import_clause");
        for (const c of clause?.c ?? []) {
          if (c.kind === "identifier") m.imports.set(c.t, { from, name: "default" });
          else if (c.kind === "namespace_import") m.imports.set(c.c[0].t, { from, space: true });
          else for (const i of c.c) m.imports.set((child(i, "alias") ?? child(i, "name")).t, { from, name: text(child(i, "name")) });
        }
      } else if (st.kind === "export_statement") {
        m.module = true;
        const source = child(st, "source"), from = source && target(unquote(source), file), names = st.c.find((c) => c.kind === "export_clause");
        const isDefault = /\bdefault\b/.test(st.toks);
        const space = st.c.find((c) => c.kind === "namespace_export");
        for (const e of names?.c ?? []) {
          const name = child(e, "name") ? text(child(e, "name")) : "default", as = child(e, "alias") ? text(child(e, "alias")) : /\bas default\b/.test(e.toks) ? "default" : name;
          m.exports.set(as, source ? { from, name } : { local: name });
        }
        if (space) m.exports.set(text(space.c[0]), { from, space: true });
        else if (source && !names) m.stars.push(from);
        const name = declare(child(st, "declaration"));
        if (isDefault) {
          const value = child(st, "value");
          if (name) m.exports.set("default", { local: name });
          else if (value) give("default", value);
        }
      } else if (st.kind === "expression_statement" && st.c[0]?.kind === "assignment_expression") {
        const left = text(child(st.c[0], "left")), right = child(st.c[0], "right"), one = /^(?:module\.)?exports\.([\w$]+)$/.exec(left)?.[1];
        if (one) give(one, right);
        else if (left === "module.exports" && right.kind === "object") {
          for (const p of right.c) p.kind === "pair" ? give(text(child(p, "key")), child(p, "value")) : give(p.t ?? "", p);
        } else if (left === "module.exports") give("default", right);
        m.module ||= Boolean(one) || left === "module.exports";
      } else declare(st);
    }
    m.module ||= m.imports.size > 0;
  }

  /** What an import or an export entry E means: {key}, {space: file}, OUTSIDE, or null. */
  const follow = (e, seen) => {
    if (!e.from || e.from === OUTSIDE) return e.from;
    return e.space ? { space: e.from } : exported(e.from, e.name, seen);
  };
  /** What the module FILE exports as NAME. */
  const exported = (file, name, seen = new Set()) => {
    const at = `${file}#${name}`, m = files.get(file);
    if (seen.has(at)) return null;
    seen.add(at);
    const e = m.exports.get(name);
    if (e) return e.key ? e : e.local ? named(file, e.local, seen) : follow(e, seen);
    if (m.own.has(name)) return { key: m.own.get(name) };
    for (const f of m.stars) {
      const r = f && f !== OUTSIDE && exported(f, name, seen);
      if (r && r !== OUTSIDE) return r;
    }
    return null;
  };
  /** What NAME means at the top level of FILE. A name that a file which is no module lacks may be another script's. */
  const named = (file, name, seen) => {
    const m = files.get(file);
    if (m.imports.has(name)) return follow(m.imports.get(name), seen);
    return m.own.has(name) ? { key: m.own.get(name) } : m.module ? OUTSIDE : null;
  };

  const classOf = (n) => {
    for (let p = n.p; p; p = p.p) if (/^(abstract_)?class_declaration$/.test(p.kind)) return `${p.src.file}#${child(p, "name")?.t}`;
    return null;
  };
  const isMethod = (key, name) => files.get(key?.split("#")[0])?.methods.get(key)?.has(name);

  const refs = (start, emit) => {
    const file = start.src.file;
    let locals = localsAround(start);
    const give = (r, name, call, member = false) => {
      if (r === OUTSIDE) return;
      if (r?.space) r = call ? exported(r.space, "default") : OUTSIDE;
      if (r !== OUTSIDE) emit({ key: r?.key ?? null, name, call, member });
    };
    const visit = (n, cls) => {
      if (n.kind === "import_statement") return;
      if (n.kind === "export_statement" && child(n, "source")) {
        const from = target(unquote(child(n, "source")), file);
        for (const e of n.c.find((c) => c.kind === "export_clause")?.c ?? []) {
          const name = child(e, "name");
          if (name && from && from !== OUTSIDE) give(exported(from, text(name)), text(name), false);
        }
        return;
      }
      const call = n.field === "function" || n.field === "constructor" || (n.field === "name" && /^jsx_/.test(n.p.kind)) || applied(n);
      if (n.kind === "member_expression") {
        const object = child(n, "object"), name = child(n, "property").t;
        const r = object.kind === "identifier" && !locals.has(object.t) ? named(file, object.t) : null;
        if (r?.space) return give(exported(r.space, name), name, call);
        const owner = object.kind === "this" ? cls : r?.key, key = isMethod(owner, name) ? `${owner}.${name}` : null;
        emit({ key, name, call, member: true });
        return visit(object, cls);
      }
      if (LEAF.test(n.kind)) {
        const names = n.field === "name" && /declaration$|declarator$|signature$|^(class|type_parameter|function_expression|generator_function)$/.test(n.p.kind);
        if (!names && !locals.has(n.t)) give(named(file, n.t), n.t, call);
        return;
      }
      const outer = locals, here = /^(abstract_)?class_declaration$/.test(n.kind) ? `${file}#${child(n, "name")?.t}` : cls;
      if (n.fn && !outer.size) locals = localsAround(n);
      n.c.forEach((c) => visit(c, here));
      locals = outer;
    };
    visit(start, classOf(start));
  };

  /** The key of the function FN, and whether it is reached through an object. */
  const definition = (fn) => {
    const cls = /^(class_body|public_field_definition|field_definition)$/.test(fn.p.kind) && classOf(fn);
    const place = cls && fn.p.kind !== "class_body" ? fn.p : fn, name = (child(place, "name") ?? child(place, "property"))?.t;
    if (cls) return { key: isMethod(cls, name) ? `${cls}.${name}` : null, member: true };
    let top = fn;
    while (top.p && /^(parenthesized_expression|variable_declarator|lexical_declaration|variable_declaration|export_statement|assignment_expression|expression_statement)$/.test(top.p.kind)) top = top.p;
    if (top.p?.kind !== "program") return { key: null, member: true };
    const own = name ?? (fn.p.kind === "variable_declarator" ? child(fn.p, "name").t : text(child(fn.p, "left") ?? fn.p).split(".").pop());
    const m = files.get(fn.src.file);
    return { key: m.own.get(own) ?? m.exports.get(own)?.key ?? null, member: false };
  };
  const keysOf = () => [...files.values()].flatMap((m) => [...m.own]);
  // a function without a class can be called through an object: `const api = { fetchJson }; api.fetchJson()`
  return { refs, definition, keysOf, methodsAreApart: false };
}
