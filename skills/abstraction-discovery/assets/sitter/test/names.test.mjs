// What a name refers to: which functions footprint and namesakes take a call or a reference to mean.
// Run from the tools' folder: node --test
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { projectNames } from "../names.mjs";
import { bodies, child, parse } from "../read.mjs";
import { folder, run } from "./helpers.mjs";

/**
 * What the function NAME refers to in the source files FILES, given as text by path: the keys, sorted, a call with
 * `()` after it. A name whose definition is not known is `?name`, and one reached through a value `.name`.
 */
async function refers(files, name) {
  const dir = folder(files), srcs = [];
  for (const f of Object.keys(files).filter((x) => /\.(rs|[mc]?[jt]s)$/.test(x))) srcs.push(await parse(join(dir, f), dir));
  const out = new Set(), names = projectNames(srcs), b = bodies(srcs).find((x) => x.name === name);
  names.refs(child(b.fn, "body"), (r) => out.add(`${r.key ?? (r.member ? "." : "?") + r.name}${r.call ? "()" : ""}`));
  return [...out].sort();
}

/** The report of namesakes on DIR: {called, uncalled}, its sets that some code calls and its sets that none does. */
function sets(dir, ...args) {
  const [called, rest] = run("namesakes", dir, ...args, "src").split("\nNEVER CALLED BY NAME");
  return { called, uncalled: rest.split("\nDOC COMMENTS")[0] };
}

test("namesakes: a plain call counts as a call, so called functions with unrelated bodies are in the first part", () => {
  const { called, uncalled } = sets(folder({
    "src/a.rs": "pub fn read_header(b: &[u8]) -> u8 { b[0] }\nfn main() { read_header(&[]); }\n",
    "src/b.rs": "pub fn read_header(r: Reader) -> Option<Header> { let h = r.next()?; if h.ok { Some(h.into()) } else { None } }\n",
  }));
  assert.match(called, /== read_header x2/);
  assert.doesNotMatch(uncalled, /read_header/);
});

const CRATES = {
  "store/Cargo.toml": '[package]\nname = "my-store"\n',
  "store/src/lib.rs": `mod disk;
pub mod wire;
pub use disk::open as open_disk;
pub use wire::*;
pub struct Row { pub id: u8 }
impl Row { pub fn new(id: u8) -> Self { Row { id } } }
macro_rules! name { ($n:ident) => { pub struct $n(String); } }
name!(Who);
`,
  "store/src/disk.rs": "pub fn open() {}\npub fn close() {}\n",
  "store/src/wire/mod.rs": "pub fn send() {}\npub fn close() {}\n",
};

test("rust: a call is followed through crates, modules, re-exports, globs, renames and a use inside the function", async () => {
  assert.deepEqual(await refers({ ...CRATES,
    "app/Cargo.toml": '[package]\nname = "app"\n',
    "app/src/main.rs": `use my_store::{open_disk, wire::{self, close as shut}, *};
mod part;
fn close() {}
fn main() {
    open_disk();
    shut();
    send();
    wire::close();
    close();
    part::run();
    { use crate::part::inner::close; close(); }
}
`,
    "app/src/part.rs": "pub fn run() { super::close(); }\npub mod inner { pub fn close() {} }\n",
  }, "main"), ["app/src/main.rs#close()", "app/src/part.rs#inner::close()", "app/src/part.rs#run()", "store/src/disk.rs#open()",
    "store/src/wire/mod.rs#close()", "store/src/wire/mod.rs#send()"]);
});

test("rust: a function of a type is followed to the type; Self, self and super are known, a value's type is not", async () => {
  assert.deepEqual(await refers({ ...CRATES, "store/src/shelf.rs": "", "store/src/disk.rs": `use crate::Row;
pub fn open() {}
struct Disk;
impl Disk {
    fn all(&self, x: Other) { Self::one(); self.two(); self.lines(); Row::new(1); x.two(); super::wire::send(); }
    fn one() {}
    fn two(&self) {}
}
` }, "Disk::all"), [".lines()", ".two()", "store/src/disk.rs#Disk::one()", "store/src/disk.rs#Disk::two()", "store/src/lib.rs#Row",
    "store/src/lib.rs#Row::new()", "store/src/wire/mod.rs#send()"]);
});

test("rust: the arguments of a macro are followed too, and a type that a macro makes is known by its path", async () => {
  assert.deepEqual(await refers({ ...CRATES, "app/Cargo.toml": '[package]\nname = "app"\n',
    "app/src/lib.rs": "use my_store::Who;\nfn f(x: u8) { assert_eq!(my_store::wire::send(x), Who::from(x).id, \"{}\", x); }\n" }, "f"),
  [".from()", ".id", "store/src/lib.rs#Who", "store/src/wire/mod.rs#send()"]);
});

test("rust: a name of std is not the project's function of that name, and a type parameter's function is not known", async () => {
  assert.deepEqual(await refers({ "src/lib.rs": `use std::mem::take;
mod mine { pub fn take() {} pub struct Vec; impl Vec { pub fn new() {} } }
fn f<T: Make>() { take(); drop(1); Vec::new(); T::make(); }
fn drop() {}
` }, "f"), [".make()", "src/lib.rs#drop()"]);
});

const MODULES = {
  "lib/a.mjs": "export function get() {}\nexport default function first() {}\nexport const put = () => 1;\nfunction own() {}\nexport { own as mine };\n",
  "lib/b.mjs": "export { get as fetchIt } from './a.mjs';\nexport * from './c.mjs';\nexport function get() {}\n",
  "lib/c.mjs": "export function deep() {}\n",
};

test("javascript: a call is followed through relative imports, renames, defaults, whole modules and re-exports", async () => {
  assert.deepEqual(await refers({ ...MODULES, "app/m.mjs": `import first, { get, mine as x } from '../lib/a.mjs';
import * as B from '../lib/b.mjs';
import { deep, fetchIt } from '../lib/b.mjs';
import { put } from 'elsewhere';
function get2() {}
export function f({ get2: shadow }) { first(); get(); x(); B.get(); deep(); fetchIt; get2(); fetch(); shadow(); [1].map(own2); }
const own2 = (y) => y;
`, "app/other.mjs": "export function deep() {}\n" }, "f"), [".map()", "app/m.mjs#get2()", "app/m.mjs#own2()", "lib/a.mjs#first()", "lib/a.mjs#get",
    "lib/a.mjs#get()", "lib/a.mjs#own()", "lib/b.mjs#get()", "lib/c.mjs#deep()"]);
});

test("javascript: an import that is not a relative path is not known when two files define the name", async () => {
  assert.deepEqual(await refers({ ...MODULES, "app/m.mjs": "import { get } from '/lib/a.mjs';\nimport { join } from 'node:path';\nfunction f() { get(); join(); }\n",
    "app/join.mjs": "export function join() {}\n" }, "f"), ["?get()"]);
});

test("a bare name never means a method, even when a method is the only definition of that name", async () => {
  assert.deepEqual(await refers({ "a.mjs": "export class Mirror { fetch() {} }\n", "b.js": "function ask() { fetch('/x'); }\n" }, "ask"), ["?fetch()"]);
  assert.deepEqual(await refers({ "a.rs": "struct A;\nimpl A { fn fetch() {} }\n", "b.rs": "use gone::*;\nfn ask() { crate::fetch(); }\n" }, "ask"), ["?fetch()"]);
});

test("javascript: require is followed as an import, and exports as an export", async () => {
  assert.deepEqual(await refers({ "a.cjs": "function get() {}\nmodule.exports = { get, take: get };\nexports.late = function () {};\n",
    "b.cjs": "const { take: t, late } = require('./a.cjs');\nconst a = require('./a.cjs');\nfunction get() {}\nfunction f() { t(); a.get(); late(); get(); }\n" }, "f"),
  ["a.cjs#get()", "a.cjs#late()", "b.cjs#get()"]);
});

test("typescript: a type is followed through its import, and a method through this", async () => {
  assert.deepEqual(await refers({ "a.ts": "export interface Row { id: number }\nexport class Row2 {}\n",
    "b.ts": "import type { Row } from './a';\nimport { Row2 } from './a.js';\nclass K { go() { const r: Row = new Row2(); this.stop(); r.stop(); } stop() {} }\n" }, "K.go"),
  [".stop()", "a.ts#Row", "a.ts#Row2()", "b.ts#K.stop()"]);
});

test("namesakes: a call of one function is not a call of its namesakes in other files", () => {
  const { called, uncalled } = sets(folder({
    "src/a.rs": "pub fn read_header(b: &[u8]) -> u8 { b[0] }\n",
    "src/b.rs": "pub fn read_header(r: Reader) -> Option<Header> { let h = r.next()?; if h.ok { Some(h.into()) } else { None } }\n",
    "src/c.rs": "use other::read_header;\npub fn go(x: X) { read_header(); x.read_header(); }\n",
  }));
  assert.doesNotMatch(called, /read_header/);
  assert.match(uncalled, /== read_header x2/);
});

test("namesakes: a function that calls its namesake in another file is marked, and one that calls another's is not", () => {
  const { called } = sets(folder({
    "src/lib.rs": "mod a;\nmod b;\nmod c;\nfn main() { b::fetch_row(); c::fetch_rows(); }\n",
    "src/a.rs": "pub fn fetch_row(id: u8) -> Row { Row { id } }\n",
    "src/b.rs": "pub fn fetch_row() -> Row { crate::a::fetch_row(1) }\n",
    "src/c.rs": "use other::fetch_row;\npub fn fetch_rows() -> Vec<Row> { vec![fetch_row(1)] }\n",
  }));
  assert.match(called, /src\/b\.rs:1 fetch_row {2}\[calls src\/a\.rs:1 fetch_row\]\n/);
  assert.match(called, /src\/c\.rs:2 fetch_rows\n/);
});

test("footprint: two functions that share only the names of different functions are not a pair", () => {
  const parts = (m) => `use crate::${m}::{load_rate, round_up, tax_of};\n`;
  const defs = "pub fn load_rate() {}\npub fn round_up() {}\npub fn tax_of() {}\n";
  const others = ["p", "q", "r", "s"].map((k) => `pub fn ${k}(x: X) { x.${k}(); x.${k}1(); x.${k}2(); }\n`).join("");
  const files = (second) => ({ "src/lib.rs": "mod one;\nmod two;\nmod a;\nmod b;\nmod o;\n", "src/one.rs": defs, "src/two.rs": defs, "src/o.rs": others,
    "src/a.rs": `${parts("one")}pub fn bill(x: u8) { tax_of(round_up(load_rate(x))); }\n`,
    "src/b.rs": `${parts(second)}pub fn quote(x: u8) { let r = load_rate(x); if r > 1 { round_up(r); } tax_of(r); }\n` });
  assert.match(run("footprint", folder(files("one")), "src"), /src\/a\.rs:2 bill {2}~ {2}src\/b\.rs:2 quote/);
  assert.doesNotMatch(run("footprint", folder(files("two")), "src"), /bill/);
});

test("inspect --names lists the definitions that a body's names were followed to", () => {
  const dir = folder({ "a.mjs": "export function get() {}\n", "b.mjs": "import { get as g } from './a.mjs';\nfunction f(x) { return g(x.id); }\n" });
  assert.match(run("inspect", dir, "--names", "."), /b\.mjs:2 f [^\n]*\n {4}a\.mjs#get\n/);
  assert.doesNotMatch(run("inspect", dir, "."), /#get/);
});

test("discriminators: two enums of one name are two subjects, each with its file, in a match, an if let and matches!", () => {
  const out = run("discriminators", folder({
    "src/lib.rs": "mod orders;\nmod parcels;\nmod late;\n",
    "src/orders.rs": "pub enum Status { Open, Held }\n",
    "src/parcels.rs": "pub enum Status { Lost, Held }\npub fn gone(status: Status) -> bool { match status { Status::Lost => true, _ => false } }\n",
    "src/late.rs": `use crate::{orders::Status, parcels};
pub fn a(s: Status) -> u8 { match s { Status::Open => 1, Status::Held => 2 } }
pub fn b(s: Status) -> u8 { if let Status::Open = s { 1 } else { 2 } }
pub fn c(s: parcels::Status) -> bool { matches!(s, parcels::Status::Lost) }
`,
  }), "src");
  assert.match(out, /^Status::\* +tested in 2 definition\(s\), 3 site\(s\), values Held Open\n {2}\[defined in src\/orders\.rs, tested outside it in 2 definition\(s\)\]\n/m);
  assert.doesNotMatch(out, /^Status::\* .*(Open.*Lost|Lost.*Open)/m);
});

test("discriminators: a function whose result others test is shown with the file that defines it", () => {
  const out = run("discriminators", folder({
    "src/order.mjs": "export const stateOf = (o) => o.s;\nexport const isOpen = (o) => stateOf(o) === 'open';\n",
    "src/ship.mjs": "import { stateOf as st } from './order.mjs';\nimport { stateOf } from './order.mjs';\nexport const f = (o) => stateOf(o) === 'open';\nexport const g = (o) => stateOf(o) !== 'held';\n",
    "src/user.mjs": "const stateOf = (u) => u.t;\nexport const h = (u) => stateOf(u) === 'away' || stateOf(u) === 'here' || stateOf(u) === 'gone';\n",
  }), "src");
  assert.match(out, /^stateOf\(\) +tested in 3 definition\(s\), 3 site\(s\), values 'held' 'open'\n {2}\[defined in src\/order\.mjs, tested outside it in 2 definition\(s\)\]/m);
  assert.match(out, /^stateOf\(\) +tested in 1 definition\(s\), 3 site\(s\), values 'away' 'gone' 'here'\n {2}\[defined in src\/user\.mjs, tested outside it in 0 /m);
});
