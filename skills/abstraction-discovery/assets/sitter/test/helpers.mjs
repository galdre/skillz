// What the tests share: a folder of files in the system's temporary folder, a run of a tool there, a section of a report.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

export function folder(files) {
  const dir = mkdtempSync(join(tmpdir(), "sitter-"));
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

export function run(tool, dir, ...args) {
  const r = spawnSync("node", [join(HERE, "..", `${tool}.mjs`), ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

export const section = (out, title) => out.split(/\n(?=[A-Z][A-Z ]+[(:,])/).find((s) => s.startsWith(title)) ?? "";
