import path from "node:path";
import {
  ArnFormat,
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  StackProps,
  aws_apigatewayv2 as apigateway,
  aws_budgets as budgets,
  aws_apigatewayv2_integrations as integrations,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as alarmActions,
  aws_dynamodb as dynamodb,
  aws_events as events,
  aws_events_targets as targets,
  aws_sqs as sqs,
  aws_sns as sns,
  aws_sns_subscriptions as subscriptions,
  aws_lambda_event_sources as sources,
  aws_s3 as s3,
  aws_s3_deployment as deployment,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  custom_resources as cr,
  CustomResource,
} from "aws-cdk-lib";
import { readFileSync } from "node:fs";
import { Construct } from "constructs";
import { StreamFailureDestination } from "./stream-failure-destination";
import { staticNotFound, siteExcludes } from "./static-not-found";
import { StoreAssistant, SYNC_TIMEOUT } from "./store-assistant";

export interface TrezeCommerceStackProps extends StackProps {
  lambdaAssetPath?: string;
  catalogPath?: string;
  siteAssetPath?: string;
  assistant?: boolean;
}

export class TrezeCommerceStack extends Stack {
  constructor(scope: Construct, id: string, props: TrezeCommerceStackProps) {
    super(scope, id, props);
    const carts = new dynamodb.Table(this, "Carts", {
      partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      timeToLiveAttribute: "expiresAt",
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
        recoveryPeriodInDays: 35,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const orders = new dynamodb.Table(this, "Orders", {
      partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
        recoveryPeriodInDays: 35,
      },
      stream: dynamodb.StreamViewType.NEW_IMAGE,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const orderOwnerIndex = "ByOwnerCreatedAt";
    orders.addGlobalSecondaryIndex({
      indexName: orderOwnerIndex,
      partitionKey: { name: "ownerId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "createdAt", type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: ["status", "itemCount", "totalCents"],
    });
    const orderNumberIndex = "ByOrderNumber";
    orders.addGlobalSecondaryIndex({
      indexName: orderNumberIndex,
      partitionKey: {
        name: "orderNumber",
        type: dynamodb.AttributeType.STRING,
      },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
    });
    const reviews = new dynamodb.Table(this, "Reviews", {
      partitionKey: { name: "productId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "reviewKey", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
        recoveryPeriodInDays: 35,
      },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const products = new dynamodb.Table(this, "Products", {
      partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
        recoveryPeriodInDays: 35,
      },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const lambdaDir = path.resolve(props.lambdaAssetPath ?? "../dist/lambda");
    const code = lambda.Code.fromAsset(lambdaDir);
    const api = new apigateway.HttpApi(this, "HttpApi", {
      createDefaultStage: true,
    });
    const site = new s3.Bucket(this, "Site", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const staticCache = new cloudfront.CachePolicy(this, "StaticCache", {
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.hours(1),
      maxTtl: Duration.hours(1),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });
    const staticHeaders = new cloudfront.ResponseHeadersPolicy(
      this,
      "StaticHeaders",
      {
        securityHeadersBehavior: {
          contentTypeOptions: { override: true },
          frameOptions: {
            frameOption: cloudfront.HeadersFrameOption.SAMEORIGIN,
            override: true,
          },
          referrerPolicy: {
            referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER,
            override: true,
          },
          strictTransportSecurity: {
            accessControlMaxAge: Duration.days(365),
            override: true,
          },
          contentSecurityPolicy: {
            contentSecurityPolicy: `default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self' https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; upgrade-insecure-requests`,
            override: true,
          },
        },
      },
    );
    const siteDir = path.resolve(props.siteAssetPath ?? "../public");
    const notFound = new cloudfront.Function(this, "StaticNotFound", {
      code: cloudfront.FunctionCode.fromInline(staticNotFound(siteDir)),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
    });
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: new origins.HttpOrigin(Fn.parseDomainName(api.apiEndpoint), {
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      }),
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy:
        cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
    };
    const distribution = new cloudfront.Distribution(
      this,
      "StoreDistribution",
      {
        defaultRootObject: "index.html",
        priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
        defaultBehavior: {
          origin: origins.S3BucketOrigin.withOriginAccessControl(site),
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          viewerProtocolPolicy:
            cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: staticCache,
          responseHeadersPolicy: staticHeaders,
          functionAssociations: [
            {
              function: notFound,
              eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            },
          ],
        },
        additionalBehaviors: {
          "/api": apiBehavior,
          "/api/*": apiBehavior,
        },
        errorResponses: [403, 404, 405, 414, 500, 501, 502, 503, 504].map(
          (httpStatus) => ({
            httpStatus,
            ttl: Duration.seconds(0),
          }),
        ),
      },
    );
    const storeUrl = `https://${distribution.distributionDomainName}`;
    const commerce = this.businessFunction(
      "Commerce",
      "http.handler",
      code,
      {
        CARTS_TABLE: carts.tableName,
        ORDERS_TABLE: orders.tableName,
        NODE_ENV: "production",
        REVIEWS_TABLE: reviews.tableName,
        PRODUCTS_TABLE: products.tableName,
        CATALOG_CACHE_TTL_SECONDS: "60",
        ALLOWED_ORIGINS: storeUrl,
      },

      Duration.seconds(29),
    );
    commerce.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:Scan"],
        resources: [products.tableArn],
      }),
    );
    const catalog = JSON.stringify(
      JSON.parse(
        readFileSync(
          path.resolve(props.catalogPath ?? "../public/products.json"),
          "utf8",
        ),
      ),
    );
    const seeder = this.businessFunction(
      "CatalogSeeder",
      "seed-catalog.handler",
      code,
      { NODE_ENV: "production" },
      Duration.minutes(2),
    );
    seeder.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:Scan", "dynamodb:BatchWriteItem"],
        resources: [products.tableArn],
      }),
    );
    const catalogSeed = new CustomResource(this, "CatalogSeed", {
      serviceToken: new cr.Provider(this, "CatalogSeedProvider", {
        onEventHandler: seeder,
        logGroup: new logs.LogGroup(this, "CatalogSeedProviderLogs", {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      }).serviceToken,
      properties: { TableName: products.tableName, Catalog: catalog },
    });

    commerce.node.addDependency(catalogSeed);
    if (props.assistant ?? true) {
      const assistant = new StoreAssistant(this, "Assistant", {
        catalog,
        storeUrl,
        syncCode: readFileSync(
          path.join(lambdaDir, "sync-knowledge.js"),
          "utf8",
        ),
        syncFunction: this.businessFunction(
          "KnowledgeSync",
          "sync-knowledge.handler",
          code,
          { NODE_ENV: "production" },
          SYNC_TIMEOUT,
        ),
      });
      assistant.grantUse(commerce);
      new CfnOutput(this, "KnowledgeBaseId", {
        value: assistant.knowledgeBaseId,
      });
      new CfnOutput(this, "GuardrailId", { value: assistant.guardrailId });
    }
    commerce.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
        ],
        resources: [carts.tableArn],
      }),
    );

    commerce.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
        resources: [orders.tableArn],
      }),
    );
    commerce.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:Query"],
        resources: [
          `${orders.tableArn}/index/${orderOwnerIndex}`,
          `${orders.tableArn}/index/${orderNumberIndex}`,
        ],
      }),
    );
    commerce.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "dynamodb:Query",
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
        ],
        resources: [reviews.tableArn],
      }),
    );
    const integration = new integrations.HttpLambdaIntegration(
      "CommerceIntegration",
      commerce,
    );
    api.addRoutes({
      path: "/api/{proxy+}",
      methods: [apigateway.HttpMethod.ANY],
      integration,
    });
    api.addRoutes({
      path: "/api",
      methods: [apigateway.HttpMethod.ANY],
      integration,
    });
    const lookupPath = "/api/orders/lookup";
    const [lookupRoute] = api.addRoutes({
      path: lookupPath,
      methods: [apigateway.HttpMethod.POST],
      integration,
    });

    const [searchRoute] = api.addRoutes({
      path: "/api/search",
      methods: [apigateway.HttpMethod.GET],
      integration,
    });
    const [chatRoute] = api.addRoutes({
      path: "/api/chat",
      methods: [apigateway.HttpMethod.POST],
      integration,
    });
    const stage = api.defaultStage!.node.defaultChild as apigateway.CfnStage;
    stage.defaultRouteSettings = {
      throttlingBurstLimit: 50,
      throttlingRateLimit: 25,
    };

    for (const route of [lookupRoute, searchRoute, chatRoute])
      stage.addResourceDependency(
        route.node.defaultChild as apigateway.CfnRoute,
      );
    stage.routeSettings = {
      [`POST ${lookupPath}`]: {
        ThrottlingBurstLimit: 5,
        ThrottlingRateLimit: 2,
      },
      "GET /api/search": {
        ThrottlingBurstLimit: 10,
        ThrottlingRateLimit: 5,
      },
      "POST /api/chat": {
        ThrottlingBurstLimit: 4,
        ThrottlingRateLimit: 1,
      },
    };

    const operations = new sns.Topic(this, "OperationsAlerts", {
      enforceSSL: true,
    });
    const alertEmail = this.node.tryGetContext("alertEmail");
    if (
      typeof alertEmail === "string" &&
      /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alertEmail)
    ) {
      operations.addSubscription(
        new subscriptions.EmailSubscription(alertEmail),
      );
      const limit = Number(this.node.tryGetContext("budgetUsd") ?? 10);
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: limit, unit: "USD" },
        },
        notificationsWithSubscribers: [50, 100].map((threshold) => ({
          notification: {
            notificationType: "ACTUAL",
            comparisonOperator: "GREATER_THAN",
            threshold,
            thresholdType: "PERCENTAGE",
          },
          subscribers: [{ subscriptionType: "EMAIL", address: alertEmail }],
        })),
      });
    }
    operations.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("cloudwatch.amazonaws.com")],
        actions: ["sns:Publish"],
        resources: [operations.topicArn],
        conditions: {
          ArnLike: {
            "aws:SourceArn": this.formatArn({
              service: "cloudwatch",
              resource: "alarm",
              resourceName: `${this.stackName}-*`,
              arnFormat: ArnFormat.COLON_RESOURCE_NAME,
            }),
          },
          StringEquals: { "aws:SourceAccount": this.account },
        },
      }),
    );

    const bus = new events.EventBus(this, "CommerceBus", {
      eventBusName: `treze-commerce-${this.stackName}`,
    });
    const failures = new s3.Bucket(this, "StreamFailures", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ expiration: Duration.days(30) }],
      notificationsSkipDestinationValidation: false,
    });
    const s3PublishGrant = operations.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("s3.amazonaws.com")],
        actions: ["sns:Publish"],
        resources: [operations.topicArn],
        conditions: {
          ArnEquals: { "aws:SourceArn": failures.bucketArn },
          StringEquals: { "aws:SourceAccount": this.account },
        },
      }),
    );
    const topicPolicy = s3PublishGrant.policyDependable;
    if (!topicPolicy)
      throw new Error("Missing SNS policy for S3 notifications");
    failures.addEventNotification(s3.EventType.OBJECT_CREATED, {
      bind: () => ({
        type: s3.BucketNotificationDestinationType.TOPIC,
        arn: operations.topicArn,
        dependencies: [topicPolicy],
      }),
    });
    const publisher = this.businessFunction(
      "PublishOrderCreated",
      "publish-order-created.handler",
      code,
      {
        EVENT_BUS_NAME: bus.eventBusName,
      },
      Duration.seconds(30),
    );
    bus.grantPutEventsTo(publisher);
    publisher.addEventSource(
      new sources.DynamoEventSource(orders, {
        startingPosition: lambda.StartingPosition.TRIM_HORIZON,
        batchSize: 10,
        maxBatchingWindow: Duration.seconds(0),
        reportBatchItemFailures: true,
        bisectBatchOnError: true,
        retryAttempts: 5,
        maxRecordAge: Duration.hours(1),
        filters: [
          lambda.FilterCriteria.filter({
            eventName: ["INSERT"],
            dynamodb: { NewImage: { entityType: { S: ["Order"] } } },
          }),
        ],
        onFailure: new StreamFailureDestination(failures),
      }),
    );

    const processingDlq = new sqs.Queue(this, "ProcessingDlq", {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const deliveryDlq = new sqs.Queue(this, "DeliveryDlq", {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const queue = new sqs.Queue(this, "OrderProcessingQueue", {
      retentionPeriod: Duration.days(4),
      visibilityTimeout: Duration.seconds(60),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: processingDlq, maxReceiveCount: 5 },
    });
    const rule = new events.Rule(this, "OrderCreatedRule", {
      eventBus: bus,
      eventPattern: { source: ["treze.orders"], detailType: ["OrderCreated"] },
    });

    for (const destination of [queue, deliveryDlq]) {
      destination.addToResourcePolicy(
        new iam.PolicyStatement({
          principals: [new iam.ServicePrincipal("events.amazonaws.com")],
          actions: ["sqs:SendMessage"],
          resources: [destination.queueArn],
          conditions: {
            ArnEquals: { "aws:SourceArn": rule.ruleArn },
            StringEquals: { "aws:SourceAccount": this.account },
          },
        }),
      );
    }
    rule.addTarget({
      bind: () => ({
        arn: queue.queueArn,
        deadLetterConfig: { arn: deliveryDlq.queueArn },
        retryPolicy: {
          maximumRetryAttempts: 10,
          maximumEventAgeInSeconds: 3600,
        },
      }),
    });
    const worker = this.businessFunction(
      "ProcessOrder",
      "process-order.handler",
      code,
      {
        ORDERS_TABLE: orders.tableName,
      },
      Duration.seconds(10),
    );
    worker.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
        resources: [orders.tableArn],
      }),
    );
    worker.addEventSource(
      new sources.SqsEventSource(queue, {
        batchSize: 10,
        maxBatchingWindow: Duration.seconds(0),
        reportBatchItemFailures: true,
      }),
    );

    const alarm = (
      id: string,
      metric: cloudwatch.IMetric,
      threshold: number,
      description: string,
    ) => {
      const metricAlarm = new cloudwatch.Alarm(this, id, {
        alarmName: `${this.stackName}-${id}`,
        metric,
        threshold,
        evaluationPeriods: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        alarmDescription: description,
      });
      metricAlarm.addAlarmAction(new alarmActions.SnsAction(operations));
    };
    alarm(
      "GatewayServerErrors",
      api.metricServerError({ period: Duration.minutes(1), statistic: "Sum" }),
      1,
      "The HTTP API returned a server error on a storefront or commerce request.",
    );
    alarm(
      "PublisherIteratorAge",
      publisher.metric("IteratorAge", {
        statistic: "Maximum",
        period: Duration.minutes(1),
      }),
      60000,
      "Stream record age reached 60 seconds (metric milliseconds).",
    );
    alarm(
      "StreamFailureDelivery",
      publisher.metric("DestinationDeliveryFailures", {
        statistic: "Sum",
        period: Duration.minutes(1),
      }),
      1,
      "Stream failure could not reach recovery S3.",
    );
    alarm(
      "ProcessingDlqMessages",
      processingDlq.metricApproximateNumberOfMessagesVisible({
        statistic: "Maximum",
        period: Duration.minutes(1),
      }),
      1,
      "Inspect worker DLQ before redrive.",
    );
    alarm(
      "DeliveryDlqMessages",
      deliveryDlq.metricApproximateNumberOfMessagesVisible({
        statistic: "Maximum",
        period: Duration.minutes(1),
      }),
      1,
      "Inspect EventBridge delivery DLQ.",
    );
    alarm(
      "OldestOrderMessage",
      queue.metricApproximateAgeOfOldestMessage({
        statistic: "Maximum",
        period: Duration.minutes(1),
      }),
      300,
      "Processing backlog exceeds five minutes.",
    );
    alarm(
      "EventBridgeInvocationsFailedToBeSentToDlq",
      new cloudwatch.Metric({
        namespace: "AWS/Events",
        metricName: "InvocationsFailedToBeSentToDlq",
        dimensionsMap: {
          RuleName: rule.ruleName,
          EventBusName: bus.eventBusName,
        },
        statistic: "Sum",
        period: Duration.minutes(1),
      }),
      1,
      "EventBridge failed to send to its DLQ.",
    );

    new deployment.BucketDeployment(this, "DeploySite", {
      sources: [deployment.Source.asset(siteDir, { exclude: siteExcludes })],
      destinationBucket: site,
      distribution,
      distributionPaths: ["/*"],
      waitForDistributionInvalidation: true,
      cacheControl: [
        deployment.CacheControl.fromString(
          "public,max-age=0,s-maxage=3600,must-revalidate",
        ),
      ],
      prune: false,
      retainOnDelete: true,
      logGroup: new logs.LogGroup(this, "SiteDeploymentLogs", {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    const outputs: Record<string, string> = {
      StoreUrl: storeUrl,
      ApiUrl: `${storeUrl}/api`,
      DistributionId: distribution.distributionId,
      SiteBucketName: site.bucketName,
      CartsTableName: carts.tableName,
      OrdersTableName: orders.tableName,
      ReviewsTableName: reviews.tableName,
      EventBusName: bus.eventBusName,
      OrderQueueUrl: queue.queueUrl,
      OrderQueueArn: queue.queueArn,
      ProcessingDlqUrl: processingDlq.queueUrl,
      DeliveryDlqUrl: deliveryDlq.queueUrl,
      StreamFailureBucketName: failures.bucketName,
      OperationsTopicArn: operations.topicArn,
    };
    for (const [name, value] of Object.entries(outputs))
      new CfnOutput(this, name, { value });
  }

  private businessFunction(
    id: string,
    handler: string,
    code: lambda.Code,
    environment: Record<string, string>,
    timeout: Duration,
  ): lambda.Function {
    const role = new iam.Role(this, `${id}Role`, {
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
    });
    const logGroup = new logs.LogGroup(this, `${id}Logs`, {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    logGroup.grantWrite(role);
    return new lambda.Function(this, id, {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler,
      code,
      environment,
      timeout,
      role,
      logGroup,
      memorySize: 256,
    });
  }
}
