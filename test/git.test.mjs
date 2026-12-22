import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changedFiles, git } from "../src/crew/git.mjs";

test("changedFiles keeps the full path of an unstaged edit listed first", () => {
  const cwd = mkdtempSync(join(tmpdir(), "crew-git-"));
  for (const args of [["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]]) git(args, { cwd });
  writeFileSync(join(cwd, "a.mjs"), "export const a = 1;\n");
  git(["add", "a.mjs"], { cwd });
  git(["commit", "-q", "-m", "init"], { cwd });
  writeFileSync(join(cwd, "a.mjs"), "export const a = 2;\n");
  assert.deepEqual(changedFiles({ cwd }), ["a.mjs"]);
});
