import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { startLocalServer } from "../src/serverless/local-server.js";

const root = new URL("../", import.meta.url);

test("a entrega não inclui workflow, servidor legado nem dependências de framework HTTP", async () => {
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  for (const name of ["express", "helmet", "compression"]) {
    assert.equal(pkg.dependencies?.[name], undefined);
    assert.equal(pkg.devDependencies?.[name], undefined);
  }
  for (const name of [
    ".github/workflows/validate.yml",
    "src/app.js",
    "src/server.js",
  ]) {
    await assert.rejects(access(new URL(name, root)), { code: "ENOENT" });
  }
});

test("a prévia respeita as páginas estáticas da loja, sem aliases de Express", async (t) => {
  const app = await startLocalServer({ port: 0, autoProcess: false });
  t.after(() => app.close());
  for (const path of ["/", "/documentacao.html", "/pedido.html?id=demo"]) {
    const result = await fetch(`${app.url}${path}`);
    assert.equal(result.status, 200, path);
    assert.match(result.headers.get("content-type"), /^text\/html/);
    await result.arrayBuffer();
  }
  const missing = await fetch(`${app.url}/pedido`);
  assert.equal(missing.ok, false);
  await missing.arrayBuffer();
  const head = await fetch(`${app.url}/products.json`, { method: "HEAD" });
  assert.match(head.headers.get("content-type"), /^application\/json/);
  assert.equal(await head.text(), "");
});
