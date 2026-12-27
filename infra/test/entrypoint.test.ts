import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import vm from "node:vm";
const exec = promisify(execFile);

test("o ponto de entrada real gera pacotes e assets sem inventar conta AWS", async () => {
  const outdir = await mkdtemp(path.resolve(".test-assets-entry-"));
  try {
    await exec(process.execPath, ["build/bin/treze.js"], {
      env: {
        ...process.env,
        CDK_OUTDIR: outdir,
        AWS_EC2_METADATA_DISABLED: "true",
      },
    });
    const manifest = JSON.parse(
      await readFile(path.join(outdir, "manifest.json"), "utf8"),
    );
    assert.ok(manifest.artifacts.TrezeCommerceStack);
    const template = JSON.parse(
      await readFile(
        path.join(outdir, "TrezeCommerceStack.template.json"),
        "utf8",
      ),
    );
    assert.ok(template.Outputs.StoreUrl);
    const resources = Object.values(template.Resources) as Array<{
      Type: string;
      Properties: Record<string, unknown>;
    }>;
    assert.ok(
      resources.some((r) => r.Type === "AWS::CloudFront::Distribution"),
    );
    assert.deepEqual(
      resources
        .filter((r) => r.Type === "AWS::ApiGatewayV2::Route")
        .map((r) => r.Properties.RouteKey)
        .sort(),
      [
        "ANY /api",
        "ANY /api/{proxy+}",
        "GET /api/search",
        "POST /api/chat",
        "POST /api/orders/lookup",
      ],
    );
    const assets = JSON.parse(
      await readFile(
        path.join(outdir, "TrezeCommerceStack.assets.json"),
        "utf8",
      ),
    );
    const siteAssets: string[] = [];
    for (const { source } of Object.values(assets.files) as Array<{
      source: { path: string };
    }>) {
      const candidate = path.resolve(outdir, source.path);
      const doc = await readFile(
        path.join(candidate, "documentacao.html"),
        "utf8",
      ).catch((error) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR")
          return undefined;
        throw error;
      });
      if (doc === undefined) continue;
      assert.match(doc, /src="\/assets\/images\/arquitetura-aws\.svg"/);
      siteAssets.push(candidate);
    }
    assert.equal(siteAssets.length, 1, "exactly one documented site asset");
    const [siteAsset] = siteAssets;
    const edge = resources.find((r) => r.Type === "AWS::CloudFront::Function");
    assert.ok(edge);
    const code = edge.Properties.FunctionCode as string;
    assert.ok(Buffer.byteLength(code) <= 10 * 1024);
    const handler = vm.runInNewContext(`${code}\nhandler`);
    const request = (uri: string, method = "GET") => {
      const incoming = { uri, method };
      return [handler({ request: incoming }), incoming];
    };
    for (const file of [
      "/",
      ...(await readdir(siteAsset, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map(
          (entry) =>
            `/${path.relative(siteAsset, path.join(entry.parentPath, entry.name)).split(path.sep).map(encodeURIComponent).join("/")}`,
        ),
    ]) {
      const [response, incoming] = request(file);
      assert.equal(response, incoming, file);
    }
    for (const uri of [
      "/nao-existe",
      "/video/exemplo.mp4",
      "/como-fiz/",
      "/%ZZ",
    ]) {
      const [get] = request(uri);
      assert.equal(get.statusCode, 404);
      assert.equal(get.headers["cache-control"].value, "no-store");
      assert.equal(
        get.body.data,
        await readFile(path.join(siteAsset, "404.html"), "utf8"),
      );
      const [head] = request(uri, "HEAD");
      assert.equal(head.statusCode, 404);
      assert.equal(head.body, undefined);
    }
    const deployment = resources.find(
      (r) => r.Type === "Custom::CDKBucketDeployment",
    );
    assert.ok(deployment);
    assert.deepEqual(deployment.Properties.SourceObjectKeys, [
      `${path.basename(siteAsset).replace(/^asset\./, "")}.zip`,
    ]);
    const diagram = await readFile(
      "../public/assets/images/arquitetura-aws.svg",
    );
    assert.match(diagram.toString("utf8"), /CloudFront/);
    assert.deepEqual(
      await readFile(path.join(siteAsset, "assets/images/arquitetura-aws.svg")),
      diagram,
    );
    await assert.rejects(access(path.join(siteAsset, "como-fiz")), {
      code: "ENOENT",
    });
    await assert.rejects(access(path.join(siteAsset, "video")), {
      code: "ENOENT",
    });
    assert.equal(
      Object.values(template.Resources).filter(
        (r: any) =>
          r.Type === "AWS::Lambda::Function" &&
          [
            "http.handler",
            "publish-order-created.handler",
            "process-order.handler",
          ].includes(r.Properties.Handler),
      ).length,
      3,
    );
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
});
