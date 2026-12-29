// The reader's rules on each language of langs.mjs: one small function written in each, read for its name, its
// locals and its callees, then copied with other local names and with another callee. Run from the tools' folder,
// after `npm install`: node --test
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { called } from "../inspect.mjs";
import { LANGUAGES } from "../langs.mjs";
import { bodies, parse } from "../read.mjs";
import { folder, run, section } from "./helpers.mjs";

// One function per language: it sums CALL of each of ITEMS into SUM through the loop variable ITEM. WRAP puts
// definitions in a file.
const TOTAL = {
  rust: { ext: "rs", fn: (name, items, sum, item, call) => `pub fn ${name}(${items}: &[i64]) -> i64 {
    let mut ${sum} = 0;
    for ${item} in ${items} {
        ${sum} += ${call}(*${item}) * 2;
    }
    ${sum} + ${call}(0)
}
` },
  python: { ext: "py", fn: (name, items, sum, item, call) => `def ${name}(${items}):
    ${sum} = 0
    for ${item} in ${items}:
        ${sum} += ${call}(${item}) * 2
    return ${sum} + ${call}(0)
` },
  go: { ext: "go", wrap: (s) => `package totals\n\n${s}`, fn: (name, items, sum, item, call) => `func ${name}(${items} []int) int {
	${sum} := 0
	for _, ${item} := range ${items} {
		${sum} += ${call}(${item}) * 2
	}
	return ${sum} + ${call}(0)
}
` },
  javascript: { ext: "js", fn: (name, items, sum, item, call) => `export function ${name}(${items}) {
  let ${sum} = 0;
  for (const ${item} of ${items}) {
    ${sum} += ${call}(${item}) * 2;
  }
  return ${sum} + ${call}(0);
}
` },
  typescript: { ext: "ts", fn: (name, items, sum, item, call) => `export function ${name}(${items}: number[]): number {
  let ${sum} = 0;
  for (const ${item} of ${items}) {
    ${sum} += ${call}(${item}) * 2;
  }
  return ${sum} + ${call}(0);
}
` },
  tsx: { ext: "tsx", fn: (name, items, sum, item, call) => `export const ${name} = (${items}: number[]): number => {
  let ${sum} = 0;
  for (const ${item} of ${items}) {
    ${sum} += ${call}(${item}) * 2;
  }
  return ${sum} + ${call}(0);
};
` },
  java: { ext: "java", wrap: (s) => `class Totals {\n${s}}\n`, qualified: "Totals.", fn: (name, items, sum, item, call) => `  static int ${name}(int[] ${items}) {
    int ${sum} = 0;
    for (int ${item} : ${items}) {
      ${sum} += ${call}(${item}) * 2;
    }
    return ${sum} + ${call}(0);
  }
` },
  c: { ext: "c", fn: (name, items, sum, item, call) => `int ${name}(const int *${items}, int n) {
  int ${sum} = 0;
  for (int ${item} = 0; ${item} < n; ${item}++) {
    ${sum} += ${call}(${items}[${item}]) * 2;
  }
  return ${sum} + ${call}(0);
}
`, extraLocals: ["n"] },
  cpp: { ext: "cpp", fn: (name, items, sum, item, call) => `int ${name}(const std::vector<int>& ${items}) {
  int ${sum} = 0;
  for (auto ${item} : ${items}) {
    ${sum} += ${call}(${item}) * 2;
  }
  return ${sum} + ${call}(0);
}
` },
  c_sharp: { ext: "cs", wrap: (s) => `class Totals {\n${s}}\n`, qualified: "Totals.", fn: (name, items, sum, item, call) => `  static int ${name}(int[] ${items}) {
    var ${sum} = 0;
    foreach (var ${item} in ${items}) {
      ${sum} += ${call}(${item}) * 2;
    }
    return ${sum} + ${call}(0);
  }
` },
  ruby: { ext: "rb", fn: (name, items, sum, item, call) => `def ${name}(${items})
  ${sum} = 0
  ${items}.each do |${item}|
    ${sum} += ${call}(${item}) * 2
  end
  ${sum} + ${call}(0)
end
`, extraCalls: ["each"] },
};

test("every language of langs.mjs has a function here", () => {
  assert.deepEqual(Object.keys(TOTAL).sort(), Object.keys(LANGUAGES).sort());
});

for (const [lang, { ext, fn, wrap = (s) => s, qualified = "", extraLocals = [], extraCalls = [] }] of Object.entries(TOTAL)) {
  test(`${lang}: a function is read with its name, its locals and its callees`, async () => {
    const dir = folder({ [`src/a.${ext}`]: wrap(fn("total_of", "items", "sum", "item", "price")) });
    const bs = bodies([await parse(join(dir, `src/a.${ext}`), dir)]);
    assert.deepEqual(bs.map((b) => b.name), [`${qualified}total_of`]);
    assert.deepEqual([...bs[0].declared].sort(), ["item", "items", "sum", ...extraLocals].sort());
    assert.deepEqual([...called(bs[0].tree)].sort(), ["price", ...extraCalls].sort());
  });

  test(`${lang}: copies that differ only in local names are exact copies`, () => {
    const dir = folder({ [`src/a.${ext}`]: wrap(fn("total_a", "items", "s", "x", "price")),
      [`src/b.${ext}`]: wrap(fn("total_b", "xs", "t", "y", "price")), [`src/c.${ext}`]: wrap(fn("total_c", "vs", "u", "z", "price")) });
    const out = run("antiunify", dir, "src");
    assert.match(section(out, "EXACT COPIES"), /== 3 copies, \d+ nodes, up to the names of locals\n/);
    assert.match(out, /1 sets of exact copies in 1 entries, 0 groups, 0 pairs/);
  });

  test(`${lang}: a copy that calls another function has one hole, in call position`, () => {
    const dir = folder({ [`src/a.${ext}`]: wrap(fn("total_a", "items", "s", "x", "price")),
      [`src/b.${ext}`]: wrap(fn("total_b", "xs", "t", "y", "weight")) });
    const out = run("antiunify", dir, "src", "--min", "10");
    assert.match(out, /\?1 = price \| weight {3}<- pass as a function\n/);
    assert.doesNotMatch(out, /\?2/);
    assert.match(out, /0 sets of exact copies in 0 entries, 1 groups, 0 pairs/);
  });
}
