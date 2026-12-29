// The reader's rules where languages differ most: the places that bind a local, test code inside a source file,
// code inside a macro, and the forms of a test against a constant. Run from the tools' folder: node --test
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { bodies, parse } from "../read.mjs";
import { folder, run, section } from "./helpers.mjs";

async function locals(file, text) {
  const dir = folder({ [file]: text });
  return [...bodies([await parse(join(dir, file), dir)])[0].declared].sort().join(" ");
}

test("rust: parameters, let, if let, while let, for, match arms and closures bind locals; variants and shorthand fields do not", async () => {
  assert.equal(await locals("a.rs", `fn f(a: u32, (b, c): (u32, u32)) -> u32 {
    let d = 1;
    let (e, mut g) = (1, 2);
    if let Some(h) = x() {}
    for (i, j) in xs.iter().enumerate() {}
    match y { Kind::A(k) => k, Kind::B { m, n: p } => p, None => 0, q => q };
    let r = |s, t: u32| s + t;
    while let Some(u) = it.next() {}
    a
}
`), "a b c d e g h i j k p q r s t u");
});

test("python: parameters, assignments, for, with, comprehensions, the walrus, lambda and except bind locals; members do not", async () => {
  assert.equal(await locals("a.py", `def f(a, b=x1, *c, d: int = 2, **e):
    g = 1
    h, (i, j) = t1
    for k in xs: pass
    with open(p1) as m: pass
    n = [o for o in ys if (q := o)]
    r = lambda s: s
    try: pass
    except E as u: pass
    self.v = 1
    w1[0] = 2
`), "a b c d e g h i j k m n o q r s u");
});

test("go: the receiver, parameters, named results, :=, var, range, a type switch and a function literal bind locals", async () => {
  assert.equal(await locals("a.go", `package p

func (r *T) f(a int, b, c string) (d error) {
	e := 1
	var g, h int
	for i, j := range xs {
	}
	k, ok := m[a]
	switch v := x.(type) {
	}
	fn := func(p int) int { return p }
	return nil
}
`), "a b c d e fn g h i j k ok p r v");
});

test("typescript: parameters, patterns, declarations, loops, catch and inner functions bind locals; shorthand keys do not", async () => {
  assert.equal(await locals("a.ts", `function f(a: number, { b, c: d }: any, [e, g] = [], ...h: any[]) {
  const i = 1;
  let [j, { k: m }] = x;
  for (const n of xs) {}
  for (let o = 0; ; ) {}
  try {} catch (p) {}
  const q = (r: number) => r;
  function s() {}
  class T {}
}
`), "a d e g h i j m n o p q r s");
});

test("java: parameters, declarations, loops, resources, catch and lambda parameters bind locals", async () => {
  assert.equal(await locals("A.java", `class A {
  int f(int a, List<String> b) {
    int c = 1, d;
    for (int e = 0; ; ) {}
    for (String g : b) {}
    try (R h = open()) {} catch (E i) {}
    Function<Integer, Integer> j = k -> k;
    BiFunction m = (n, o) -> n;
    return c;
  }
}
`), "a b c d e g h i j k m n o");
});

test("c: parameters and declarations bind locals, through pointers and arrays", async () => {
  assert.equal(await locals("a.c", `int f(int a, char *b, int c[]) {
  int d = 1, *e, g[3];
  for (int h = 0; ; ) {}
  struct s i;
  return a;
}
`), "a b c d e g h i");
});

const RUST_TOTAL = (name, items, sum, item) => `pub fn ${name}(${items}: &[i64]) -> i64 {
    let mut ${sum} = 0;
    for ${item} in ${items} {
        ${sum} += price(*${item}) * 2;
        println!("{} {}", ${item}, ${sum});
    }
    ${sum} + price(0)
}
`;

test("rust: a local inside a macro's arguments is a local, so copies that print other names are exact copies", () => {
  const dir = folder({ "src/a.rs": RUST_TOTAL("total_a", "items", "s", "x"), "src/b.rs": RUST_TOTAL("total_b", "xs", "t", "y") });
  assert.match(section(run("antiunify", dir, "src"), "EXACT COPIES"), /== 2 copies, \d+ nodes, up to the names of locals\n/);
});

test("rust: test code inside a source file, and a test file, are read only with --tests", () => {
  const dir = folder({ "src/a.rs": `${RUST_TOTAL("total_a", "items", "s", "x")}
#[cfg(test)]
mod tests {
    ${RUST_TOTAL("total_b", "xs", "t", "y")}
}
`, "src/a_test.rs": RUST_TOTAL("total_c", "vs", "u", "z"), "tests/it.rs": RUST_TOTAL("total_d", "ws", "v", "w") });
  assert.match(run("antiunify", dir, "src", "tests"), /0 sets of exact copies/);
  assert.match(run("antiunify", dir, "--tests", "src", "tests"), /== 4 copies/);
  assert.match(run("antiunify", dir, "--only-tests", "src", "tests"), /== 2 copies/);
});

test("rust: methods are named by their type, and methods of a trait's impl are not namesakes", () => {
  const dir = folder({
    "src/a.rs": `/// Reads the frame header from the wire bytes.
pub fn read_header(b: &[u8]) -> u8 { b[0] }
struct A;
impl A { fn flush_pending(&self) -> u8 { 1 } }
impl Drop for A { fn drop(&mut self) {} }
fn main() { read_header(&[]); A.flush_pending(); }
`,
    "src/b.rs": `/// Reads the frame header from the wire bytes.
pub fn read_header(bytes: &[u8]) -> u8 { *bytes.first().unwrap() }
struct B;
impl B { fn flush_pending(&self) -> u8 { 2 } }
impl Drop for B { fn drop(&mut self) {} }
`,
  });
  const out = run("namesakes", dir, "src");
  assert.match(out, /== read_header x2 {3}\(2 definitions in 2 files\)\n {3}src\/a\.rs:2 read_header\n {3}src\/b\.rs:2 read_header/);
  assert.match(out, /== flush_pending x2 [^\n]*\n {3}src\/a\.rs:4 A::flush_pending\n {3}src\/b\.rs:4 B::flush_pending/);
  assert.doesNotMatch(out, /drop/);
});

test("rust discriminators: a match, an if let and matches! on one enum are one subject, whatever the name tested", () => {
  const dir = folder({
    "src/orders/view.rs": `pub fn label(status: Status) -> u8 {
    match status { Status::Open => 1, Status::Backordered | Status::Held(_) => 2, _ => 0 }
}
impl Status {
    pub fn code(&self) -> u8 { match self { Status::Open => 1, _ => 0 } }
}
`,
    "src/reports/late.rs": `pub fn late(o: &Order) -> bool {
    if let Some(Status::Backordered) = o.last() { return true; }
    matches!(o.status, Status::Backordered | Status::Held(_))
}
pub fn open(o: &Order) -> bool { matches!(&o.status, Status::Open) }
pub fn count(s: Status, x: Option<u8>) -> u8 {
    if s == Status::Open { 1 } else { match x { Some(n) => n, None => 0 } }
}
`,
  });
  const out = run("discriminators", dir, "src");
  assert.match(out, /^Status::\* +tested in 2 definition\(s\), 4 site\(s\), values Backordered Held Open$/m);
  assert.match(out, /^\.status +tested in 2 definition\(s\), 3 site\(s\), values Status::Backordered Status::Held Status::Open$/m);
  assert.match(out, /\[across files: src\/orders\/view\.rs, src\/reports\/late\.rs\]/);
  assert.doesNotMatch(out, /Status::code|Some|None/, "a match on self is the type's own dispatch; Some and None are not kinds");
});

test("python discriminators: an equality, membership in a tuple and a match statement", () => {
  const dir = folder({
    "src/orders/view.py": `def label(o):
    return "late" if o.status == "backordered" else "ok"

def icon(o):
    match o.status:
        case "open":
            return 1
        case "backordered" | "held":
            return 2
`,
    "src/reports/late.py": `def late(os):
    return [o for o in os if o["status"] in ("backordered", "open")]
`,
  });
  const out = run("discriminators", dir, "src");
  assert.match(out, /^\.status +tested in 3 definition\(s\), 6 site\(s\), values "backordered" "held" "open"$/m);
});

test("rust footprint: two functions on the same fields in different code", () => {
  const others = ["alpha", "beta", "gamma", "delta"].map((k) => `pub fn ${k}(x: &X) -> i64 { x.${k}.min(x.${k}_max) }\n`).join("");
  const dir = folder({ "src/other.rs": others,
    "src/a.rs": `pub fn short_lines(order: &Order) -> Vec<Sku> {
    let mut out = Vec::new();
    for line in &order.lines {
        if line.qty > line.on_hand - line.reserved_qty { out.push(line.sku); }
    }
    out
}
`,
    "src/b.rs": `pub fn missing(o: &Order) -> Vec<Sku> {
    o.lines.iter().filter(|l| l.on_hand - l.reserved_qty < l.qty).map(|l| l.sku).collect()
}
`,
  });
  const out = run("footprint", dir, "src");
  assert.match(out, /^0\.\d\d {2}src\/a\.rs:1 short_lines {2}~ {2}src\/b\.rs:1 missing {3}shared weight/m);
  assert.match(out, /\.reserved_qty/);
});
