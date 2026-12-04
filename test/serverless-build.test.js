import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
const exec = promisify(execFile);

test("build gera três entradas Lambda ESM e catálogo idêntico ao site sem pedir credenciais", async () => {
  await exec(process.execPath, ["scripts/build-lambda.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, AWS_EC2_METADATA_DISABLED: "true" },
  });
  const root = new URL("../dist/lambda/", import.meta.url);
  assert.equal(
    JSON.parse(await readFile(new URL("package.json", root))).type,
    "module",
  );
  assert.equal(
    await readFile(new URL("products.json", root), "utf8"),
    await readFile(new URL("../public/products.json", import.meta.url), "utf8"),
  );
  for (const entry of ["http", "publish-order-created", "process-order"]) {
    const module = await import(new URL(`${entry}.js`, root));
    assert.equal(typeof module.handler, "function");
  }
});
