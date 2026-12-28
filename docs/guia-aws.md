# Trezê Store na AWS

![Arquitetura da Trezê Store](../public/assets/images/arquitetura-aws.svg)

## Da vitrine ao pedido

O CloudFront entrega a vitrine pelo S3 privado, usando OAC para assinar o acesso. Os arquivos ficam no cache de borda por até uma hora. A CloudFront Function mostra a página 404 para caminhos estáticos ausentes no pacote; `/api` e `/api/*` passam sem cache para o API Gateway e não recebem esse HTML.

O API Gateway chama a Lambda Commerce, que lê o catálogo da tabela `Products`. No checkout, uma transação no DynamoDB grava o pedido e limpa o carrinho. O HTTP `201` confirma a gravação, não o pagamento. O DynamoDB Streams notifica a Lambda publicadora, que envia o evento ao EventBridge. A regra encaminha o evento ao SQS e a Lambda processadora marca o pedido como `received`. Reentregar o evento não repete a mudança de status. Veja a [sequência do checkout](../diagramas/fluxo-checkout-aws.svg).

A busca semântica e o chat passam pela Lambda Commerce, que consulta a base de conhecimento do Bedrock. No deploy, a Lambda KnowledgeSync grava os documentos do catálogo no S3 e pede a ingestão; a base guarda os vetores no S3 Vectors, o Nova 2 Lite gera a resposta e o guardrail filtra conteúdo e dado pessoal na pergunta e na resposta. Sem Bedrock, a loja busca só por texto. Os limites e o que desligar estão em [assistente.md](assistente.md).

## Onde procurar quando algo falha

| Componente           | Papel na loja                                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| DynamoDB             | Guarda catálogo, carrinhos, pedidos e avaliações. Os índices de pedidos atendem histórico por sessão e consulta por número.                  |
| S3 de falhas         | Guarda registros que o mapeamento do Stream não conseguiu processar.                                                                         |
| Filas de falhas      | Uma recebe falhas de entrega do EventBridge; outra recebe mensagens que a processadora não conseguiu concluir.                               |
| CloudWatch e SNS     | Logs e alarmes ajudam a localizar a falha. O SNS só envia e-mails a inscrições confirmadas; confirme a entrega antes de contar com o alerta. |
| IAM                  | Limita o acesso de cada serviço aos recursos que usa.                                                                                        |
| CDK e CloudFormation | Definem e aplicam a stack. O `BucketDeployment` copia os arquivos para o S3 e aguarda a invalidação do CloudFront.                           |
| Bedrock e S3 Vectors | Servem a busca semântica e o chat. A base é refeita quando o catálogo muda; a resposta depende do modelo e do guardrail liberados na conta.  |

Os comandos de implantação estão no `README.md` da raiz. Para orçamento, veja a [estimativa mensal](custos/README.md).
