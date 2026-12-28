import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { TrezeCommerceStack } from "../lib/treze-stack";

const fixtures = mkdtempSync(path.resolve(".test-assets-"));
const lambdaAssetPath = path.join(fixtures, "lambda");
const siteAssetPath = path.join(fixtures, "public");
mkdirSync(lambdaAssetPath);
mkdirSync(siteAssetPath);

for (const handler of [
  "http",
  "publish-order-created",
  "process-order",
  "sync-knowledge",
]) {
  writeFileSync(
    path.join(lambdaAssetPath, `${handler}.js`),
    "export const handler = async () => {};\n",
  );
}
writeFileSync(path.join(lambdaAssetPath, "package.json"), '{"type":"module"}');
writeFileSync(
  path.join(siteAssetPath, "index.html"),
  "<!doctype html><title>assertion fixture</title>",
);
writeFileSync(
  path.join(siteAssetPath, "404.html"),
  "<!doctype html><title>404</title>",
);
after(() => rmSync(fixtures, { recursive: true, force: true }));

function synth(context: Record<string, unknown> = {}) {
  const app = new App({
    context,
    outdir: mkdtempSync(path.join(fixtures, "cdk.out-")),
  });
  const stack = new TrezeCommerceStack(app, "TrezeCommerceStack", {
    env: { account: "111111111111", region: "us-east-1" },
    lambdaAssetPath,
    siteAssetPath,
  });
  return Template.fromStack(stack);
}

function resource(
  template: Template,
  type: string,
  predicate: (props: any) => boolean = () => true,
): { id: string; Properties: any; [key: string]: any } {
  const entries = Object.entries(template.findResources(type)).filter(
    ([, value]) => predicate(value.Properties),
  );
  assert.equal(entries.length, 1, `Expected one ${type} matching predicate`);
  return {
    ...entries[0][1],
    id: entries[0][0],
    Properties: entries[0][1].Properties,
  };
}

test("o checkout aceita só a origem pública do CloudFront", () => {
  const template = synth();
  const commerce = resource(
    template,
    "AWS::Lambda::Function",
    (p) => p.Handler === "http.handler",
  );
  assert.deepEqual(
    commerce.Properties.Environment.Variables.ALLOWED_ORIGINS,
    template.toJSON().Outputs.StoreUrl.Value,
  );
  assert.equal(
    commerce.Properties.Environment.Variables.TRUST_VIEWER_HOST,
    undefined,
  );
  const distribution = resource(template, "AWS::CloudFront::Distribution");
  assert.deepEqual(template.toJSON().Outputs.StoreUrl.Value, {
    "Fn::Join": [
      "",
      ["https://", { "Fn::GetAtt": [distribution.id, "DomainName"] }],
    ],
  });
});

test("a vitrine sobe com o asset real, cache na borda, invalidação e saídas sem segredo", () => {
  const template = synth();
  const deployment = resource(template, "Custom::CDKBucketDeployment");
  assert.deepEqual(deployment.Properties.DistributionPaths, ["/*"]);
  assert.equal(deployment.Properties.WaitForDistributionInvalidation, true);
  assert.equal(
    deployment.Properties.Prune,
    false,
    "não apaga as imagens mantidas fora do deploy",
  );
  assert.match(
    deployment.Properties.SystemMetadata["cache-control"],
    /max-age=0,s-maxage=3600/,
  );
  assert.equal(
    deployment.Properties.SystemMetadata["cache-control"].includes("immutable"),
    false,
  );
  const distribution = resource(template, "AWS::CloudFront::Distribution");
  assert.deepEqual(deployment.Properties.DistributionId, {
    Ref: distribution.id,
  });
  const outputs = template.toJSON().Outputs;
  for (const name of [
    "StoreUrl",
    "ApiUrl",
    "DistributionId",
    "SiteBucketName",
    "CartsTableName",
    "OrdersTableName",
    "ReviewsTableName",
    "EventBusName",
    "OrderQueueUrl",
    "OrderQueueArn",
    "ProcessingDlqUrl",
    "DeliveryDlqUrl",
    "StreamFailureBucketName",
  ]) {
    assert.ok(outputs[name], `Missing output ${name}`);
  }
  assert.equal(
    /secret|password|cookie|token/i.test(JSON.stringify(outputs)),
    false,
  );
});

test("mantém sete alarmes padrão para os sinais essenciais e as duas DLQs", () => {
  const template = synth();
  const alarms = Object.values(
    template.findResources("AWS::CloudWatch::Alarm"),
  ).map((r: any) => r.Properties);
  template.resourceCountIs("AWS::CloudWatch::Alarm", 7);
  assert.equal(
    alarms.filter(
      (p: any) => p.Namespace === "AWS/Lambda" && p.MetricName === "Errors",
    ).length,
    0,
  );
  const edge = alarms.find(
    (p: any) => p.Namespace === "AWS/ApiGateway" && p.MetricName === "5xx",
  );
  assert.ok(
    edge,
    "Alarm on the HTTP status even if the Lambda returned normally",
  );
  assert.deepEqual(edge.Dimensions, [
    {
      Name: "ApiId",
      Value: { Ref: resource(template, "AWS::ApiGatewayV2::Api").id },
    },
  ]);
  assert.equal(
    alarms.filter((p: any) => p.MetricName === "Throttles").length,
    0,
  );
  assert.equal(
    alarms.filter((p: any) => p.MetricName === "IteratorAge").length,
    1,
  );
  assert.equal(
    alarms.filter((p: any) => p.MetricName === "DestinationDeliveryFailures")
      .length,
    1,
  );
  assert.equal(
    alarms.filter(
      (p: any) => p.MetricName === "ApproximateNumberOfMessagesVisible",
    ).length,
    2,
  );
  assert.equal(
    alarms.filter((p: any) => p.MetricName === "ApproximateAgeOfOldestMessage")
      .length,
    1,
  );
  assert.equal(
    alarms.filter((p: any) => p.MetricName === "FailedInvocations").length,
    0,
  );
  assert.equal(
    alarms.filter((p: any) => p.MetricName === "InvocationsFailedToBeSentToDlq")
      .length,
    1,
  );
  const eventDlq = alarms.find(
    (p: any) => p.MetricName === "InvocationsFailedToBeSentToDlq",
  );
  assert.equal(eventDlq.Namespace, "AWS/Events");
  assert.deepEqual(eventDlq.Dimensions.map((d: any) => d.Name).sort(), [
    "EventBusName",
    "RuleName",
  ]);
  for (const alarm of alarms) {
    assert.equal(alarm.TreatMissingData, "notBreaching");
    assert.deepEqual(alarm.AlarmActions, [
      { Ref: resource(template, "AWS::SNS::Topic").id },
    ]);
    assert.ok(alarm.Dimensions.length >= 1);
  }
  template.resourceCountIs("AWS::SNS::Subscription", 0);
  assert.ok(template.toJSON().Outputs.OperationsTopicArn);
  const business = Object.values(
    template.findResources("AWS::Lambda::Function"),
  ).filter((r: any) =>
    [
      "http.handler",
      "publish-order-created.handler",
      "process-order.handler",
    ].includes(r.Properties.Handler),
  );
  assert.equal(business.length, 3);
  for (const fn of business) {
    const logGroupId = fn.Properties.LoggingConfig.LogGroup.Ref;
    assert.equal(
      template.findResources("AWS::Logs::LogGroup")[logGroupId].Properties
        .RetentionInDays,
      7,
    );
  }
});

test("avisa quando um registro chega ao S3 de falhas do Stream", () => {
  const template = synth();
  const failures = resource(
    template,
    "AWS::S3::Bucket",
    (p) => p.LifecycleConfiguration?.Rules?.[0]?.ExpirationInDays === 30,
  );
  const topic = resource(template, "AWS::SNS::Topic");
  assert.equal(failures.Properties.NotificationConfiguration, undefined);
  const notification = resource(template, "Custom::S3BucketNotifications");
  const policy = resource(template, "AWS::SNS::TopicPolicy");
  assert.ok(notification.DependsOn.includes(policy.id));
  assert.deepEqual(notification.Properties.BucketName, { Ref: failures.id });
  assert.equal(notification.Properties.SkipDestinationValidation, false);
  assert.deepEqual(notification.Properties.NotificationConfiguration, {
    TopicConfigurations: [
      { Events: ["s3:ObjectCreated:*"], TopicArn: { Ref: topic.id } },
    ],
  });
  const statements = policy.Properties.PolicyDocument.Statement.filter(
    (s: any) => s.Principal?.Service === "s3.amazonaws.com",
  );
  assert.equal(statements.length, 1);
  assert.equal(statements[0].Action, "sns:Publish");
  assert.equal(
    statements[0].Condition?.StringEquals?.["aws:SourceAccount"],
    "111111111111",
  );
  assert.deepEqual(statements[0].Condition?.ArnEquals, {
    "aws:SourceArn": { "Fn::GetAtt": [failures.id, "Arn"] },
  });
});

test("o EventBridge entrega numa fila padrão com DLQs separadas para entrega e processamento", () => {
  const template = synth();
  template.resourceCountIs("AWS::SQS::Queue", 3);
  const queue = resource(
    template,
    "AWS::SQS::Queue",
    (p) => p.MessageRetentionPeriod === 345600,
  );
  assert.equal(queue.Properties.VisibilityTimeout, 60);
  assert.notEqual(queue.Properties.FifoQueue, true);
  assert.equal(queue.Properties.SqsManagedSseEnabled, true);
  assert.equal(queue.Properties.RedrivePolicy.maxReceiveCount, 5);
  const dlqs = Object.entries(template.findResources("AWS::SQS::Queue")).filter(
    ([, r]) => r.Properties.MessageRetentionPeriod === 1209600,
  );
  assert.equal(dlqs.length, 2);
  const rule = resource(template, "AWS::Events::Rule");
  assert.deepEqual(rule.Properties.EventPattern, {
    source: ["treze.orders"],
    "detail-type": ["OrderCreated"],
  });
  const target = rule.Properties.Targets[0];
  assert.deepEqual(target.Arn, { "Fn::GetAtt": [queue.id, "Arn"] });
  assert.equal(target.RetryPolicy.MaximumRetryAttempts, 10);
  assert.equal(target.RetryPolicy.MaximumEventAgeInSeconds, 3600);
  assert.notDeepEqual(
    target.DeadLetterConfig.Arn,
    queue.Properties.RedrivePolicy.deadLetterTargetArn,
  );
  assert.ok(
    dlqs.some(([id]) => target.DeadLetterConfig.Arn["Fn::GetAtt"][0] === id),
  );
  const queuePolicies = Object.values(
    template.findResources("AWS::SQS::QueuePolicy"),
  ).flatMap((r: any) => r.Properties.PolicyDocument.Statement);
  const deliveries = queuePolicies.filter(
    (s: any) => s.Principal?.Service === "events.amazonaws.com",
  );
  assert.equal(deliveries.length, 2);
  for (const statement of deliveries) {
    assert.equal(statement.Action, "sqs:SendMessage");
    assert.ok(JSON.stringify(statement.Condition).includes(rule.id));
    const sourceAccount =
      statement.Condition?.StringEquals?.["aws:SourceAccount"];
    assert.equal(
      sourceAccount,
      "111111111111",
      "EventBridge deliveries must be scoped to the stack account",
    );
  }
  const worker = resource(
    template,
    "AWS::Lambda::Function",
    (p) => p.Handler === "process-order.handler",
  );
  assert.equal(worker.Properties.Runtime, "nodejs22.x");
  assert.equal(worker.Properties.Timeout, 10);
  assert.deepEqual(Object.keys(worker.Properties.Environment.Variables), [
    "ORDERS_TABLE",
  ]);
  const mapping = resource(
    template,
    "AWS::Lambda::EventSourceMapping",
    (p) => p.EventSourceArn?.["Fn::GetAtt"]?.[0] === queue.id,
  );
  assert.equal(mapping.Properties.BatchSize, 10);
  assert.equal(mapping.Properties.MaximumBatchingWindowInSeconds ?? 0, 0);
  assert.deepEqual(mapping.Properties.FunctionResponseTypes, [
    "ReportBatchItemFailures",
  ]);
  assert.deepEqual(mapping.Properties.FunctionName, { Ref: worker.id });
  const roleId = worker.Properties.Role["Fn::GetAtt"][0];
  const policy = resource(template, "AWS::IAM::Policy", (p) =>
    p.Roles?.some((r: any) => r.Ref === roleId),
  );
  const statements = policy.Properties.PolicyDocument.Statement;
  const actions = statements.flatMap((s: any) => [s.Action].flat());
  assert.deepEqual(
    actions.filter((a: string) => a.startsWith("dynamodb:")).sort(),
    ["dynamodb:GetItem", "dynamodb:UpdateItem"],
  );
  assert.equal(actions.includes("events:PutEvents"), false);
  assert.equal(actions.includes("sqs:SendMessage"), false);
  for (const statement of statements) assert.notEqual(statement.Resource, "*");
  for (const statement of statements.filter((s: any) =>
    [s.Action].flat().some((a: string) => a.startsWith("sqs:")),
  )) {
    assert.ok(JSON.stringify(statement.Resource).includes(queue.id));
  }
});

test("o publicador lê só pedidos novos, tenta um número limitado de vezes e guarda falhas no S3 privado", () => {
  const template = synth();
  const publisher = resource(
    template,
    "AWS::Lambda::Function",
    (p) => p.Handler === "publish-order-created.handler",
  );
  const bus = resource(template, "AWS::Events::EventBus");
  assert.equal(publisher.Properties.Runtime, "nodejs22.x");
  assert.deepEqual(publisher.Properties.Environment.Variables, {
    EVENT_BUS_NAME: { Ref: bus.id },
  });
  assert.ok(
    bus.Properties.Name.includes("TrezeCommerceStack"),
    "Bus names must be stack-scoped",
  );
  assert.ok(bus.Properties.Name.startsWith("treze-commerce-"));
  const mapping = resource(
    template,
    "AWS::Lambda::EventSourceMapping",
    (p) => p.StartingPosition === "TRIM_HORIZON",
  );
  assert.deepEqual(mapping.Properties.FunctionName, { Ref: publisher.id });
  assert.deepEqual(mapping.Properties.FunctionResponseTypes, [
    "ReportBatchItemFailures",
  ]);
  assert.equal(mapping.Properties.MaximumRetryAttempts, 5);
  assert.equal(mapping.Properties.MaximumRecordAgeInSeconds, 3600);
  assert.equal(mapping.Properties.BisectBatchOnFunctionError, true);
  assert.deepEqual(
    mapping.Properties.FilterCriteria.Filters.map((f: any) =>
      JSON.parse(f.Pattern),
    ),
    [
      {
        eventName: ["INSERT"],
        dynamodb: { NewImage: { entityType: { S: ["Order"] } } },
      },
    ],
  );
  const destinationId =
    mapping.Properties.DestinationConfig.OnFailure.Destination["Fn::GetAtt"][0];
  const bucket = template.findResources("AWS::S3::Bucket")[destinationId];
  assert.ok(bucket);
  assert.equal(bucket.DeletionPolicy, "Retain");
  assert.equal(
    bucket.Properties.PublicAccessBlockConfiguration.BlockPublicPolicy,
    true,
  );
  assert.equal(
    bucket.Properties.LifecycleConfiguration.Rules[0].ExpirationInDays,
    30,
  );
  const roleId = publisher.Properties.Role["Fn::GetAtt"][0];
  const policy = resource(template, "AWS::IAM::Policy", (p) =>
    p.Roles?.some((r: any) => r.Ref === roleId),
  );
  const statements = policy.Properties.PolicyDocument.Statement.filter(
    (s: any) => s.Effect === "Allow",
  );
  const putEvents = statements.find((s: any) =>
    [s.Action].flat().includes("events:PutEvents"),
  );
  assert.deepEqual([putEvents.Resource].flat(), [
    { "Fn::GetAtt": [bus.id, "Arn"] },
  ]);
  const s3Statements = statements.filter((s: any) =>
    [s.Action].flat().some((a: string) => a.startsWith("s3:")),
  );
  assert.deepEqual(s3Statements.flatMap((s: any) => [s.Action].flat()).sort(), [
    "s3:ListBucket",
    "s3:PutObject",
  ]);
  assert.deepEqual(
    s3Statements.find((s: any) => s.Action === "s3:PutObject").Resource,
    { "Fn::Join": ["", [{ "Fn::GetAtt": [destinationId, "Arn"] }, "/*"]] },
  );
  assert.ok((mapping.DependsOn ?? []).includes(policy.id));
  for (const statement of s3Statements) {
    assert.deepEqual(statement.Condition, {
      StringEquals: { "s3:ResourceAccount": "111111111111" },
    });
    assert.ok(JSON.stringify(statement.Resource).includes(destinationId));
  }
  assert.equal(
    statements.some((s: any) => [s.Action].flat().includes("dynamodb:PutItem")),
    false,
  );
});

test("o CloudFront serve os arquivos privados e repassa a API sem cache", () => {
  const template = synth();
  const distribution = resource(template, "AWS::CloudFront::Distribution");
  const config = distribution.Properties.DistributionConfig;
  const bucket = resource(
    template,
    "AWS::S3::Bucket",

    (p) => !p.LifecycleConfiguration && Boolean(p.OwnershipControls),
  );
  const oac = resource(template, "AWS::CloudFront::OriginAccessControl");
  const staticOrigin = config.Origins.find(
    (p: any) => p.Id === config.DefaultCacheBehavior.TargetOriginId,
  );
  assert.equal(config.DefaultRootObject, "index.html");
  assert.equal(bucket.Properties.WebsiteConfiguration, undefined);
  assert.ok(
    Object.values(bucket.Properties.PublicAccessBlockConfiguration).every(
      Boolean,
    ),
  );
  assert.deepEqual(staticOrigin.DomainName, {
    "Fn::GetAtt": [bucket.id, "RegionalDomainName"],
  });
  assert.deepEqual(staticOrigin.OriginAccessControlId, {
    "Fn::GetAtt": [oac.id, "Id"],
  });
  assert.equal(
    oac.Properties.OriginAccessControlConfig.SigningBehavior,
    "always",
  );
  template.hasResourceProperties("AWS::S3::BucketPolicy", {
    Bucket: { Ref: bucket.id },
    PolicyDocument: {
      Statement: Match.arrayWith([
        Match.objectLike({
          Action: "s3:GetObject",
          Principal: { Service: "cloudfront.amazonaws.com" },
          Condition: {
            StringEquals: {
              "AWS:SourceArn": {
                "Fn::Join": ["", Match.arrayWith([{ Ref: distribution.id }])],
              },
            },
          },
        }),
      ]),
    },
  });
  assert.deepEqual(config.DefaultCacheBehavior.AllowedMethods, ["GET", "HEAD"]);
  const edge = resource(template, "AWS::CloudFront::Function");
  assert.deepEqual(config.DefaultCacheBehavior.FunctionAssociations, [
    {
      EventType: "viewer-request",
      FunctionARN: { "Fn::GetAtt": [edge.id, "FunctionARN"] },
    },
  ]);
  assert.ok(
    config.CustomErrorResponses.every(
      (response: any) =>
        response.ErrorCachingMinTTL === 0 &&
        !response.ResponseCode &&
        !response.ResponsePagePath,
    ),
  );
  assert.deepEqual(
    config.CacheBehaviors.map((behavior: any) => behavior.PathPattern).sort(),
    ["/api", "/api/*"],
  );
  for (const api of config.CacheBehaviors) {
    assert.equal(api.FunctionAssociations, undefined);
    assert.equal(api.ViewerProtocolPolicy, "https-only");
    assert.equal(api.CachePolicyId, "4135ea2d-6df8-44a3-9df3-4b5a84be39ad");
    assert.equal(
      api.OriginRequestPolicyId,
      "b689b0a8-53d0-40ab-baf2-68738e2966ac",
    );
    assert.deepEqual([...api.AllowedMethods].sort(), [
      "DELETE",
      "GET",
      "HEAD",
      "OPTIONS",
      "PATCH",
      "POST",
      "PUT",
    ]);
    const apiOrigin = config.Origins.find(
      (p: any) => p.Id === api.TargetOriginId,
    );
    assert.equal(
      apiOrigin.CustomOriginConfig.OriginProtocolPolicy,
      "https-only",
    );
    assert.ok(
      JSON.stringify(apiOrigin.DomainName).includes(
        resource(template, "AWS::ApiGatewayV2::Api").id,
      ),
    );
  }
  template.resourceCountIs("AWS::ApiGatewayV2::Route", 5);
});

test("a HTTP API atende as rotas no stage padrão e só tem acesso por item", () => {
  const template = synth();
  template.hasResourceProperties("AWS::ApiGatewayV2::Route", {
    RouteKey: "ANY /api/{proxy+}",
  });
  template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
    StageName: "$default",
    AutoDeploy: true,
    DefaultRouteSettings: { ThrottlingBurstLimit: 50, ThrottlingRateLimit: 25 },
    RouteSettings: {
      "POST /api/orders/lookup": {
        ThrottlingBurstLimit: 5,
        ThrottlingRateLimit: 2,
      },
      "GET /api/search": { ThrottlingBurstLimit: 10, ThrottlingRateLimit: 5 },
      "POST /api/chat": { ThrottlingBurstLimit: 4, ThrottlingRateLimit: 1 },
    },
  });
  template.hasResourceProperties("AWS::ApiGatewayV2::Integration", {
    IntegrationType: "AWS_PROXY",
    PayloadFormatVersion: "2.0",
  });
  const api = resource(
    template,
    "AWS::Lambda::Function",
    (p) => p.Handler === "http.handler",
  );
  assert.equal(api.Properties.Runtime, "nodejs22.x");
  assert.deepEqual(Object.keys(api.Properties.Environment.Variables).sort(), [
    "ALLOWED_ORIGINS",
    "CARTS_TABLE",
    "CATALOG_CACHE_TTL_SECONDS",
    "CHAT_MODEL_ID",
    "CONVERSATIONS_TABLE",
    "GUARDRAIL_ID",
    "GUARDRAIL_VERSION",
    "KNOWLEDGE_BASE_ID",
    "NODE_ENV",
    "ORDERS_TABLE",
    "PRODUCTS_TABLE",
    "REVIEWS_TABLE",
  ]);
  assert.equal(api.Properties.Environment.Variables.NODE_ENV, "production");
  const roleId = api.Properties.Role["Fn::GetAtt"][0];
  const role = template.findResources("AWS::IAM::Role")[roleId];
  assert.equal(role.Properties.ManagedPolicyArns, undefined);
  const policy = resource(template, "AWS::IAM::Policy", (p) =>
    p.Roles?.some((r: any) => r.Ref === roleId),
  );
  const statements = policy.Properties.PolicyDocument.Statement.filter(
    (s: any) => s.Effect === "Allow",
  );

  for (const s of statements) assert.notEqual(s.Resource, "*");
  const actions = statements
    .flatMap((s: any) => [s.Action].flat())
    .filter((a: string) => a.startsWith("dynamodb:"))
    .sort();
  assert.deepEqual(actions, [
    "dynamodb:GetItem",
    "dynamodb:GetItem",
    "dynamodb:GetItem",
    "dynamodb:GetItem",
    "dynamodb:PutItem",
    "dynamodb:PutItem",
    "dynamodb:PutItem",
    "dynamodb:PutItem",
    "dynamodb:Query",
    "dynamodb:Query",
    "dynamodb:Scan",
    "dynamodb:UpdateItem",
    "dynamodb:UpdateItem",
  ]);
  const scans = statements.filter((s: any) =>
    [s.Action].flat().includes("dynamodb:Scan"),
  );
  assert.equal(scans.length, 1);
  assert.deepEqual([scans[0].Action].flat(), ["dynamodb:Scan"]);
  assert.ok(JSON.stringify(scans[0].Resource).includes("Products"));
  assert.ok(!JSON.stringify(scans[0].Resource).includes("/index/"));
  const queries = statements.filter((s: any) =>
    [s.Action].flat().includes("dynamodb:Query"),
  );
  assert.ok(
    queries.some(
      (s: any) =>
        JSON.stringify(s.Resource).includes("/index/ByOwnerCreatedAt") &&
        JSON.stringify(s.Resource).includes("/index/ByOrderNumber"),
    ),
  );
  assert.ok(
    queries.some((s: any) => JSON.stringify(s.Resource).includes("Reviews")),
  );
  template.hasResourceProperties("AWS::Logs::LogGroup", { RetentionInDays: 7 });
});

test("carrinhos expiram e pedidos mantêm o stream de inserção, com cobrança sob demanda", () => {
  const template = synth();
  template.resourceCountIs("AWS::DynamoDB::Table", 5);
  template.hasResourceProperties("AWS::DynamoDB::Table", {
    KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
    BillingMode: "PAY_PER_REQUEST",
    TimeToLiveSpecification: { AttributeName: "expiresAt", Enabled: true },
  });
  template.hasResource("AWS::DynamoDB::Table", {
    DeletionPolicy: "Retain",
    UpdateReplacePolicy: "Retain",
    Properties: {
      KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
      BillingMode: "PAY_PER_REQUEST",
      StreamSpecification: { StreamViewType: "NEW_IMAGE" },
      GlobalSecondaryIndexes: [
        {
          IndexName: "ByOwnerCreatedAt",
          KeySchema: [
            { AttributeName: "ownerId", KeyType: "HASH" },
            { AttributeName: "createdAt", KeyType: "RANGE" },
          ],
          Projection: {
            ProjectionType: "INCLUDE",
            NonKeyAttributes: ["status", "itemCount", "totalCents"],
          },
        },
        {
          IndexName: "ByOrderNumber",
          KeySchema: [{ AttributeName: "orderNumber", KeyType: "HASH" }],
          Projection: { ProjectionType: "KEYS_ONLY" },
        },
      ],
    },
  });
});

test("avaliações usam chave composta de produto e avaliação, sem stream", () => {
  const template = synth();
  template.hasResource("AWS::DynamoDB::Table", {
    DeletionPolicy: "Retain",
    Properties: {
      BillingMode: "PAY_PER_REQUEST",
      StreamSpecification: Match.absent(),
      KeySchema: [
        { AttributeName: "productId", KeyType: "HASH" },
        { AttributeName: "reviewKey", KeyType: "RANGE" },
      ],
    },
  });
});

test("as tabelas da loja têm recuperação point-in-time para desfazer gravação errada", () => {
  const template = synth();
  const tables = Object.entries(template.findResources("AWS::DynamoDB::Table"))
    .filter(([id]) => !id.includes("Conversations"))
    .map(([, table]) => table);
  assert.equal(tables.length, 4);
  for (const table of tables as any[]) {
    const pitr = table.Properties.PointInTimeRecoverySpecification;
    assert.equal(
      pitr?.PointInTimeRecoveryEnabled,
      true,
      "DynamoDB needs PITR to restore a corrupted or deleted order",
    );
    assert.equal(
      pitr.RecoveryPeriodInDays,
      35,
      "a janela de recuperação precisa ser explícita",
    );
  }
});

test("o e-mail de alerta liga a inscrição no tópico e o orçamento mensal", () => {
  const semEmail = synth();
  semEmail.resourceCountIs("AWS::SNS::Subscription", 0);
  semEmail.resourceCountIs("AWS::Budgets::Budget", 0);

  const comEmail = synth({ alertEmail: "operacao@example.test" });
  comEmail.hasResourceProperties("AWS::SNS::Subscription", {
    Protocol: "email",
    Endpoint: "operacao@example.test",
  });
  comEmail.hasResourceProperties("AWS::Budgets::Budget", {
    Budget: Match.objectLike({
      BudgetLimit: { Amount: 10, Unit: "USD" },
      TimeUnit: "MONTHLY",
    }),
  });

  const invalido = synth({ alertEmail: "sem-arroba" });
  invalido.resourceCountIs("AWS::SNS::Subscription", 0);
});

test("o catálogo fica numa tabela Products retida, semeada antes da API e fora do pacote", () => {
  const template = synth();
  const products = Object.entries(
    template.findResources("AWS::DynamoDB::Table"),
  ).find(([id]) => id.startsWith("Products"));
  assert.ok(products, "tabela Products ausente");
  const [productsId, table] = products as [string, any];
  assert.equal(table.DeletionPolicy, "Retain");
  assert.equal(table.UpdateReplacePolicy, "Retain");
  assert.deepEqual(table.Properties.KeySchema, [
    { AttributeName: "id", KeyType: "HASH" },
  ]);
  assert.equal(table.Properties.StreamSpecification, undefined);

  const seeds = template.findResources("AWS::CloudFormation::CustomResource");
  const [seedId, seed] = Object.entries(seeds).find(([id]) =>
    id.startsWith("CatalogSeed"),
  ) as [string, any];
  assert.deepEqual(seed.Properties.TableName, { Ref: productsId });
  const catalog = JSON.parse(seed.Properties.Catalog);
  assert.ok(catalog.length >= 6);
  assert.ok(catalog.every((p: any) => typeof p.id === "string"));

  const api = Object.entries(
    template.findResources("AWS::Lambda::Function"),
  ).find(([, f]: any) => f.Properties.Handler === "http.handler") as [
    string,
    any,
  ];
  assert.deepEqual(api[1].Properties.Environment.Variables.PRODUCTS_TABLE, {
    Ref: productsId,
  });
  assert.ok(
    [api[1].DependsOn].flat().includes(seedId),
    "a API precisa esperar o seed do catálogo",
  );

  const seeder = Object.entries(
    template.findResources("AWS::Lambda::Function"),
  ).find(([, f]: any) => f.Properties.Handler === "seed-catalog.handler") as [
    string,
    any,
  ];
  const roleId = seeder[1].Properties.Role["Fn::GetAtt"][0];
  const policy = Object.values(template.findResources("AWS::IAM::Policy")).find(
    (p: any) => p.Properties.Roles?.some((r: any) => r.Ref === roleId),
  ) as any;
  const actions = policy.Properties.PolicyDocument.Statement.flatMap((s: any) =>
    [s.Action].flat(),
  )
    .filter((a: string) => a.startsWith("dynamodb:"))
    .sort();
  assert.deepEqual(actions, ["dynamodb:BatchWriteItem", "dynamodb:Scan"]);
});

test("mantém a opção mais barata de borda e de processador", () => {
  const template = synth();
  const [distribution] = Object.values(
    template.findResources("AWS::CloudFront::Distribution"),
  );
  assert.equal(
    distribution.Properties.DistributionConfig.PriceClass,
    "PriceClass_100",
  );
  const functions = Object.values(
    template.findResources("AWS::Lambda::Function"),
  ).filter((fn) => fn.Properties.Runtime === "nodejs22.x");
  assert.ok(functions.length >= 4);
  for (const fn of functions)
    assert.deepEqual(fn.Properties.Architectures, ["arm64"]);
});

test("assistente usa S3 Vectors, Titan V2 e guardrail, sem Bedrock Agents", () => {
  const template = synth();
  template.resourceCountIs("AWS::S3Vectors::VectorBucket", 1);
  template.hasResourceProperties("AWS::S3Vectors::Index", {
    DataType: "float32",
    Dimension: 512,
    DistanceMetric: "cosine",
  });
  const kb = resource(template, "AWS::Bedrock::KnowledgeBase");
  const vector =
    kb.Properties.KnowledgeBaseConfiguration.VectorKnowledgeBaseConfiguration;
  assert.match(
    JSON.stringify(vector.EmbeddingModelArn),
    /amazon\.titan-embed-text-v2:0/,
  );
  assert.equal(kb.Properties.StorageConfiguration.Type, "S3_VECTORS");

  template.resourceCountIs("AWS::OpenSearchServerless::Collection", 0);
  template.resourceCountIs("AWS::Bedrock::Agent", 0);
  template.hasResourceProperties("AWS::Bedrock::DataSource", {
    VectorIngestionConfiguration: {
      ChunkingConfiguration: { ChunkingStrategy: "NONE" },
    },
  });

  const guardrail = resource(template, "AWS::Bedrock::Guardrail");
  const filters = guardrail.Properties.ContentPolicyConfig.FiltersConfig.map(
    (f: any) => f.Type,
  );
  assert.ok(filters.includes("PROMPT_ATTACK"));
  const { ContentPolicyConfig, TopicPolicyConfig, CrossRegionConfig } =
    guardrail.Properties;
  assert.equal(
    ContentPolicyConfig.ContentFiltersTierConfig.TierName,
    "STANDARD",
  );
  assert.equal(TopicPolicyConfig.TopicsTierConfig.TierName, "STANDARD");
  assert.ok(
    TopicPolicyConfig.TopicsConfig.every(
      (t: any) =>
        t.Type === "DENY" &&
        t.Definition.length <= 200 &&
        /^[0-9a-zA-Z-_ !?.]+$/.test(t.Name),
    ),
  );
  assert.match(
    JSON.stringify(CrossRegionConfig.GuardrailProfileArn),
    /guardrail-profile\/us\.guardrail\.v1:0/,
  );
  template.hasResource("AWS::DynamoDB::Table", {
    DeletionPolicy: "Delete",
    Properties: {
      KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
      TimeToLiveSpecification: { AttributeName: "expiresAt", Enabled: true },
    },
  });
  const pii = guardrail.Properties.SensitiveInformationPolicyConfig;
  assert.ok(
    pii.PiiEntitiesConfig.some(
      (e: any) => e.Type === "CREDIT_DEBIT_CARD_NUMBER" && e.Action === "BLOCK",
    ),
  );
  assert.equal(pii.RegexesConfig[0].Name, "cpf");
  template.resourceCountIs("AWS::Bedrock::GuardrailVersion", 1);

  const sync = resource(template, "AWS::CloudFormation::CustomResource", (p) =>
    Boolean(p.DataSourceId),
  );
  const seed = resource(template, "AWS::CloudFormation::CustomResource", (p) =>
    Boolean(p.TableName),
  );
  assert.equal(sync.Properties.Catalog, seed.Properties.Catalog);
  assert.match(sync.Properties.Version, /^[0-9a-f]{10}$/);
  assert.match(pii.RegexesConfig[0].Pattern, /^\\b.*\\b$/);
});

test("API chama o Bedrock só com as permissões do chat e da busca", () => {
  const template = synth();
  const api = resource(
    template,
    "AWS::Lambda::Function",
    (p) => p.Handler === "http.handler",
  );
  assert.equal(api.Properties.Timeout, 29);
  assert.equal(
    api.Properties.Environment.Variables.CHAT_MODEL_ID,
    "us.amazon.nova-2-lite-v1:0",
  );
  const roleId = api.Properties.Role["Fn::GetAtt"][0];
  const policy = resource(template, "AWS::IAM::Policy", (p) =>
    p.Roles?.some((r: any) => r.Ref === roleId),
  );
  const bedrockStatements = policy.Properties.PolicyDocument.Statement.filter(
    (s: any) => [s.Action].flat().some((a: string) => a.startsWith("bedrock:")),
  );
  assert.deepEqual(
    bedrockStatements.map((s: any) => s.Action),
    ["bedrock:Retrieve", "bedrock:InvokeModel", "bedrock:ApplyGuardrail"],
  );

  for (const s of bedrockStatements) assert.notEqual(s.Resource, "*");
  const invoke = JSON.stringify(bedrockStatements[1].Resource);
  assert.match(invoke, /inference-profile\/us\.amazon\.nova-2-lite-v1:0/);
  for (const region of ["us-east-1", "us-east-2", "us-west-2"])
    assert.ok(
      invoke.includes(
        `bedrock:${region}::foundation-model/amazon.nova-2-lite-v1:0`,
      ),
      region,
    );
});

test("sem assistente a stack não cria nada do Bedrock", () => {
  const app = new App({
    outdir: mkdtempSync(path.join(fixtures, "cdk.out-")),
  });
  const stack = new TrezeCommerceStack(app, "TrezeCommerceStack", {
    env: { account: "111111111111", region: "us-east-1" },
    lambdaAssetPath,
    siteAssetPath,
    assistant: false,
  });
  const template = Template.fromStack(stack);
  for (const type of [
    "AWS::Bedrock::KnowledgeBase",
    "AWS::Bedrock::Guardrail",
    "AWS::S3Vectors::VectorBucket",
  ])
    template.resourceCountIs(type, 0);
  const api = resource(
    template,
    "AWS::Lambda::Function",
    (p) => p.Handler === "http.handler",
  );
  assert.equal(
    api.Properties.Environment.Variables.KNOWLEDGE_BASE_ID,
    undefined,
  );
});

test("a versão do guardrail não muda entre execuções do CDK", () => {
  const script = `
    const { App, Lazy } = require("aws-cdk-lib");
    const [stackPath, lambdaAssetPath, siteAssetPath, outdir, tokens] =
      process.argv.slice(1);
    for (let i = 0; i < Number(tokens); i += 1)
      Lazy.string({ produce: () => "" });
    const { TrezeCommerceStack } = require(stackPath);
    const app = new App({ outdir });
    new TrezeCommerceStack(app, "TrezeCommerceStack", {
      env: { account: "111111111111", region: "us-east-1" },
      lambdaAssetPath,
      siteAssetPath,
    });
    const { Resources } = app.synth().getStackByName("TrezeCommerceStack").template;
    console.log(
      Object.keys(Resources).find(
        (id) => Resources[id].Type === "AWS::Bedrock::GuardrailVersion",
      ),
    );
  `;
  const versionId = (tokens: number) =>
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "-e",
        script,
        path.resolve(__dirname, "../lib/treze-stack"),
        lambdaAssetPath,
        siteAssetPath,
        mkdtempSync(path.join(fixtures, "cdk.out-")),
        String(tokens),
      ],
      { encoding: "utf8" },
    ).trim();
  const first = versionId(0);
  assert.match(first, /GuardrailVersion/);
  assert.equal(versionId(50), first);
});
