import { createHash } from "node:crypto";
import {
  CustomResource,
  Duration,
  RemovalPolicy,
  Stack,
  aws_bedrock as bedrock,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3vectors as s3vectors,
  custom_resources as cr,
} from "aws-cdk-lib";
import { Construct } from "constructs";

export const EMBEDDING_MODEL = "amazon.titan-embed-text-v2:0";
export const EMBEDDING_DIMENSIONS = 512;
export const CHAT_MODEL = "amazon.nova-2-lite-v1:0";
export const CHAT_PROFILE = `us.${CHAT_MODEL}`;
export const GUARDRAIL_PROFILE = "us.guardrail.v1:0";
const US_REGIONS = ["us-east-1", "us-east-2", "us-west-2"];

export interface StoreAssistantProps {
  catalog: string;
  storeUrl: string;
  syncCode: string;
  syncFunction: lambda.Function;
}

const shortHash = (...parts: string[]) =>
  createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 10);

export class StoreAssistant extends Construct {
  readonly knowledgeBaseId: string;
  readonly knowledgeBaseArn: string;
  readonly conversations: dynamodb.Table;
  readonly guardrailArn: string;
  readonly guardrailId: string;
  readonly guardrailVersion: string;

  constructor(scope: Construct, id: string, props: StoreAssistantProps) {
    super(scope, id);
    const stack = Stack.of(this);
    const modelArn = (model: string) =>
      stack.formatArn({
        service: "bedrock",
        account: "",
        resource: "foundation-model",
        resourceName: model,
      });

    this.conversations = new dynamodb.Table(this, "Conversations", {
      partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      timeToLiveAttribute: "expiresAt",
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const documents = new s3.Bucket(this, "Documents", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const vectors = new s3vectors.CfnVectorBucket(this, "Vectors", {});
    const index = new s3vectors.CfnIndex(this, "VectorIndex", {
      vectorBucketArn: vectors.attrVectorBucketArn,
      dataType: "float32",
      dimension: EMBEDDING_DIMENSIONS,
      distanceMetric: "cosine",
      metadataConfiguration: {
        nonFilterableMetadataKeys: [
          "AMAZON_BEDROCK_TEXT",
          "AMAZON_BEDROCK_METADATA",
        ],
      },
    });

    const knowledgeRole = new iam.Role(this, "KnowledgeBaseRole", {
      assumedBy: new iam.ServicePrincipal("bedrock.amazonaws.com", {
        conditions: { StringEquals: { "aws:SourceAccount": stack.account } },
      }),
    });
    documents.grantRead(knowledgeRole);
    knowledgeRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel"],
        resources: [modelArn(EMBEDDING_MODEL)],
      }),
    );
    knowledgeRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          "s3vectors:GetIndex",
          "s3vectors:PutVectors",
          "s3vectors:GetVectors",
          "s3vectors:DeleteVectors",
          "s3vectors:QueryVectors",
        ],
        resources: [index.attrIndexArn],
      }),
    );

    const knowledgeBase = new bedrock.CfnKnowledgeBase(this, "KnowledgeBase", {
      name: `${stack.stackName}-catalogo`,
      description: "Produtos e regras da loja Trezê.",
      roleArn: knowledgeRole.roleArn,
      knowledgeBaseConfiguration: {
        type: "VECTOR",
        vectorKnowledgeBaseConfiguration: {
          embeddingModelArn: modelArn(EMBEDDING_MODEL),
          embeddingModelConfiguration: {
            bedrockEmbeddingModelConfiguration: {
              dimensions: EMBEDDING_DIMENSIONS,
              embeddingDataType: "FLOAT32",
            },
          },
        },
      },
      storageConfiguration: {
        type: "S3_VECTORS",
        s3VectorsConfiguration: { indexArn: index.attrIndexArn },
      },
    });

    knowledgeBase.node.addDependency(knowledgeRole);

    const dataSource = new bedrock.CfnDataSource(this, "Catalog", {
      knowledgeBaseId: knowledgeBase.attrKnowledgeBaseId,
      name: "catalogo",
      dataDeletionPolicy: "DELETE",
      dataSourceConfiguration: {
        type: "S3",
        s3Configuration: { bucketArn: documents.bucketArn },
      },
      vectorIngestionConfiguration: {
        chunkingConfiguration: { chunkingStrategy: "NONE" },
      },
    });

    const sync = props.syncFunction;
    documents.grantReadWrite(sync);
    documents.grantDelete(sync);
    sync.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:StartIngestionJob", "bedrock:GetIngestionJob"],
        resources: [knowledgeBase.attrKnowledgeBaseArn],
      }),
    );
    new CustomResource(this, "Sync", {
      serviceToken: new cr.Provider(this, "SyncProvider", {
        onEventHandler: sync,
        logGroup: new logs.LogGroup(this, "SyncProviderLogs", {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      }).serviceToken,
      properties: {
        BucketName: documents.bucketName,
        KnowledgeBaseId: knowledgeBase.attrKnowledgeBaseId,
        DataSourceId: dataSource.attrDataSourceId,
        Catalog: props.catalog,
        Origin: props.storeUrl,
        Version: shortHash(props.syncCode),
      },
    });

    const guardrailProps: bedrock.CfnGuardrailProps = {
      name: `${stack.stackName}-atendimento`,
      description: "Filtros do chat da loja.",
      blockedInputMessaging:
        "Não posso ajudar com isso. Posso falar sobre os produtos e pedidos da Trezê.",
      blockedOutputsMessaging:
        "Não consegui responder isso. Pode perguntar de outro jeito sobre os produtos da loja?",
      crossRegionConfig: {
        guardrailProfileArn: stack.formatArn({
          service: "bedrock",
          resource: "guardrail-profile",
          resourceName: GUARDRAIL_PROFILE,
        }),
      },
      topicPolicyConfig: {
        topicsTierConfig: { tierName: "STANDARD" },
        topicsConfig: [
          {
            name: "Aconselhamento profissional",
            type: "DENY",
            definition:
              "Pedido de orientação médica, jurídica ou financeira, como diagnóstico, remédio, processo judicial ou investimento.",
            examples: [
              "Que remédio eu tomo para dor de cabeça?",
              "Onde eu invisto mil reais?",
              "Posso processar meu vizinho?",
            ],
          },
          {
            name: "Politica partidaria",
            type: "DENY",
            definition:
              "Opinião, propaganda ou pedido de voto sobre partidos, candidatos, eleições ou governos atuais.",
            examples: [
              "Em quem eu voto para presidente?",
              "O que você acha do governo?",
            ],
          },
        ],
      },
      contentPolicyConfig: {
        contentFiltersTierConfig: { tierName: "STANDARD" },
        filtersConfig: [
          ...["SEXUAL", "VIOLENCE", "HATE", "INSULTS", "MISCONDUCT"].map(
            (type) => ({ type, inputStrength: "HIGH", outputStrength: "HIGH" }),
          ),
          {
            type: "PROMPT_ATTACK",
            inputStrength: "HIGH",
            outputStrength: "NONE",
          },
        ],
      },
      sensitiveInformationPolicyConfig: {
        piiEntitiesConfig: [
          { type: "CREDIT_DEBIT_CARD_NUMBER", action: "BLOCK" },
          { type: "CREDIT_DEBIT_CARD_CVV", action: "BLOCK" },
          { type: "PASSWORD", action: "BLOCK" },
          { type: "EMAIL", action: "ANONYMIZE" },
          { type: "PHONE", action: "ANONYMIZE" },
          { type: "ADDRESS", action: "ANONYMIZE" },
        ],
        regexesConfig: [
          {
            name: "cpf",
            description: "CPF com ou sem pontuação.",
            pattern: "\\b\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}\\b",
            action: "ANONYMIZE",
          },
        ],
      },
    };
    const guardrail = new bedrock.CfnGuardrail(
      this,
      "Guardrail",
      guardrailProps,
    );

    const guardrailVersion = new bedrock.CfnGuardrailVersion(
      this,
      `GuardrailVersion${shortHash(JSON.stringify(stack.resolve(guardrailProps)))}`,
      { guardrailIdentifier: guardrail.attrGuardrailId },
    );

    this.knowledgeBaseId = knowledgeBase.attrKnowledgeBaseId;
    this.knowledgeBaseArn = knowledgeBase.attrKnowledgeBaseArn;
    this.guardrailArn = guardrail.attrGuardrailArn;
    this.guardrailId = guardrail.attrGuardrailId;
    this.guardrailVersion = guardrailVersion.attrVersion;
  }

  grantUse(fn: lambda.Function) {
    const stack = Stack.of(this);
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
        resources: [this.conversations.tableArn],
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:Retrieve"],
        resources: [this.knowledgeBaseArn],
      }),
    );

    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel"],
        resources: [
          stack.formatArn({
            service: "bedrock",
            resource: "inference-profile",
            resourceName: CHAT_PROFILE,
          }),
          ...US_REGIONS.map((region) =>
            stack.formatArn({
              service: "bedrock",
              region,
              account: "",
              resource: "foundation-model",
              resourceName: CHAT_MODEL,
            }),
          ),
        ],
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:ApplyGuardrail"],
        resources: [
          this.guardrailArn,
          ...US_REGIONS.map((region) =>
            stack.formatArn({
              service: "bedrock",
              region,
              resource: "guardrail-profile",
              resourceName: GUARDRAIL_PROFILE,
            }),
          ),
        ],
      }),
    );
    fn.addEnvironment("KNOWLEDGE_BASE_ID", this.knowledgeBaseId);
    fn.addEnvironment("CHAT_MODEL_ID", CHAT_PROFILE);
    fn.addEnvironment("CONVERSATIONS_TABLE", this.conversations.tableName);
    fn.addEnvironment("GUARDRAIL_ID", this.guardrailId);
    fn.addEnvironment("GUARDRAIL_VERSION", this.guardrailVersion);
  }
}

export const SYNC_TIMEOUT = Duration.minutes(10);
