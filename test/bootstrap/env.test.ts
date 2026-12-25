import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { loadDotEnv } from "../../src/bootstrap/env.js";

const roots: string[] = [];
afterEach(async () => {
  delete process.env.FACTORY_DOTENV_TEST;
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("loadDotEnv", () => {
  it("loads a dotenv file without overriding existing variables", async () => {
    const root = await mkdtemp(join(tmpdir(), "factory-dotenv-"));
    roots.push(root);
    const file = join(root, ".env");
    await writeFile(
      file,
      "FACTORY_DOTENV_TEST=loaded\nPATH=should-not-override\n",
    );
    const existingPath = process.env.PATH;

    expect(loadDotEnv(file)).toBe(true);
    expect(process.env.FACTORY_DOTENV_TEST).toBe("loaded");
    expect(process.env.PATH).toBe(existingPath);
  });

  it("returns false when the file is missing", () => {
    expect(loadDotEnv(join(tmpdir(), "factory-missing-dotenv"))).toBe(false);
  });
});
