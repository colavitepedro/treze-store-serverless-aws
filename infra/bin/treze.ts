import path from "node:path";
import { App } from "aws-cdk-lib";
import { TrezeCommerceStack } from "../lib/treze-stack";

const app = new App();
const account =
  app.node.tryGetContext("account") ?? process.env.CDK_DEFAULT_ACCOUNT;
const region =
  app.node.tryGetContext("region") ??
  process.env.CDK_DEFAULT_REGION ??
  "us-east-1";
if (account !== undefined && !/^\d{12}$/.test(String(account))) {
  throw new Error("A conta AWS deve ter exatamente 12 dígitos.");
}

new TrezeCommerceStack(app, "TrezeCommerceStack", {
  env: {
    ...(account ? { account: String(account) } : {}),
    region: String(region),
  },
  lambdaAssetPath: path.resolve(__dirname, "../../../dist/lambda"),
  siteAssetPath: path.resolve(__dirname, "../../../public"),
  // Sem Bedrock na conta: npm run deploy -- -c assistant=false
  assistant: app.node.tryGetContext("assistant") !== "false",
});
app.synth();
