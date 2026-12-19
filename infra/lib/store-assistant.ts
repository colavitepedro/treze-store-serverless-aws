import { createHash } from "node:crypto";
import {
  CustomResource,
  Duration,
  RemovalPolicy,
  Stack,
  aws_bedrock as bedrock,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3vectors as s3vectors,
  custom_resources as cr,
} from "aws-cdk-lib";
import { Construct } from "constructs";

// Modelos usados. Os dois estão entre os mais baratos do Bedrock e dão conta
// do trabalho: Titan V2 para os vetores e Nova Lite para responder no chat.
export const EMBEDDING_MODEL = "amazon.titan-embed-text-v2:0";
export const EMBEDDING_DIMENSIONS = 512;
export const CHAT_MODEL = "amazon.nova-lite-v1:0";

export interface StoreAssistantProps {
  /** Catálogo em JSON, o mesmo que vai para a tabela Products. */
  catalog: string;
  /** Endereço da loja, usado nos links dos documentos. */
  storeUrl: string;
  /** Lambda que grava os documentos e pede a ingestão. */
  syncFunction: lambda.Function;
}

const shortHash = (...parts: string[]) =>
  createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 10);

/**
 * Base de conhecimento e guardrail da loja.
 *
 * Fluxo: o catálogo vira documentos num bucket S3, o Bedrock gera os vetores
 * com o Titan e guarda no S3 Vectors. A busca da loja consulta essa base com
 * o Retrieve. O chat usa o RetrieveAndGenerate, que busca na mesma base,
 * responde com o Nova Lite e passa pelo guardrail.
 *
 * O chat não usa o Bedrock Agents (Agents Classic, fechado para contas novas
 * desde 30/07/2026); a loja não precisa de ferramentas além da busca na base.
 */
export class StoreAssistant extends Construct {
  readonly knowledgeBaseId: string;
  readonly knowledgeBaseArn: string;
  readonly chatModelArn: string;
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
      // O texto do trecho fica guardado, mas não entra no filtro. Sem isso o
      // limite de metadados filtráveis do S3 Vectors estoura.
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
    // A base só pode nascer depois que o papel já tem as permissões.
    knowledgeBase.node.addDependency(knowledgeRole);

    const dataSource = new bedrock.CfnDataSource(this, "Catalog", {
      knowledgeBaseId: knowledgeBase.attrKnowledgeBaseId,
      name: "catalogo",
      dataDeletionPolicy: "DELETE",
      dataSourceConfiguration: {
        type: "S3",
        s3Configuration: { bucketArn: documents.bucketArn },
      },
      // Cada documento é curto: um produto inteiro vira um trecho só.
      vectorIngestionConfiguration: {
        chunkingConfiguration: { chunkingStrategy: "NONE" },
      },
    });

    // Grava os documentos e pede a ingestão a cada mudança no catálogo.
    const sync = props.syncFunction;
    documents.grantReadWrite(sync);
    documents.grantDelete(sync);
    sync.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:StartIngestionJob"],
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
      },
    });

    const guardrailProps: bedrock.CfnGuardrailProps = {
      name: `${stack.stackName}-atendimento`,
      description: "Filtros do chat da loja.",
      blockedInputMessaging:
        "Não posso ajudar com isso. Posso falar sobre os produtos e pedidos da Trezê.",
      blockedOutputsMessaging:
        "Não consegui responder isso. Pode perguntar de outro jeito sobre os produtos da loja?",
      contentPolicyConfig: {
        filtersConfig: [
          ...["SEXUAL", "VIOLENCE", "HATE", "INSULTS", "MISCONDUCT"].map(
            (type) => ({ type, inputStrength: "HIGH", outputStrength: "HIGH" }),
          ),
          // Tentativa de mudar as regras do agente. Só vale para a entrada.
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
            pattern: "\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}",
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
    // O id da versão muda junto com o guardrail. Assim cada mudança nos
    // filtros publica uma versão nova e o agente passa a usar essa.
    const guardrailVersion = new bedrock.CfnGuardrailVersion(
      this,
      `GuardrailVersion${shortHash(JSON.stringify(guardrailProps))}`,
      { guardrailIdentifier: guardrail.attrGuardrailId },
    );

    this.knowledgeBaseId = knowledgeBase.attrKnowledgeBaseId;
    this.knowledgeBaseArn = knowledgeBase.attrKnowledgeBaseArn;
    this.chatModelArn = modelArn(CHAT_MODEL);
    this.guardrailArn = guardrail.attrGuardrailArn;
    this.guardrailId = guardrail.attrGuardrailId;
    this.guardrailVersion = guardrailVersion.attrVersion;
  }

  /** Dá à Lambda da API acesso à busca e ao chat, nada além disso. */
  grantUse(fn: lambda.Function) {
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:Retrieve"],
        resources: [this.knowledgeBaseArn],
      }),
    );
    // O RetrieveAndGenerate não tem tipo de recurso no IAM, por isso o
    // curinga. Ele não faz nada sozinho: a busca, o modelo e o guardrail
    // são conferidos pelas três permissões em volta, todas com recurso fixo.
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:RetrieveAndGenerate"],
        resources: ["*"],
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel"],
        resources: [this.chatModelArn],
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:ApplyGuardrail"],
        resources: [this.guardrailArn],
      }),
    );
    fn.addEnvironment("KNOWLEDGE_BASE_ID", this.knowledgeBaseId);
    fn.addEnvironment("CHAT_MODEL_ARN", this.chatModelArn);
    fn.addEnvironment("GUARDRAIL_ID", this.guardrailId);
    fn.addEnvironment("GUARDRAIL_VERSION", this.guardrailVersion);
  }
}

export const SYNC_TIMEOUT = Duration.minutes(2);
