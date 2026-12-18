import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, readFile } from "node:fs/promises";
const exec = promisify(execFile);

test("build gera quatro entradas Lambda ESM sem embutir o catálogo e sem pedir credenciais", async () => {
  await exec(process.execPath, ["scripts/build-lambda.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, AWS_EC2_METADATA_DISABLED: "true" },
  });
  const root = new URL("../dist/lambda/", import.meta.url);
  assert.equal(
    JSON.parse(await readFile(new URL("package.json", root))).type,
    "module",
  );
  await assert.rejects(access(new URL("products.json", root)), {
    code: "ENOENT",
  });
  const bundle = await readFile(new URL("http.js", root), "utf8");
  assert.doesNotMatch(bundle, /products\.json/);
  for (const entry of [
    "http",
    "publish-order-created",
    "process-order",
    "seed-catalog",
  ]) {
    const module = await import(new URL(`${entry}.js`, root));
    assert.equal(typeof module.handler, "function");
  }
});
