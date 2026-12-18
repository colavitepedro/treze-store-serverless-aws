# Trezê Store na AWS

![Arquitetura da Trezê Store](../diagramas/arquitetura-aws.svg)

## Da vitrine ao pedido

O CloudFront entrega a vitrine pelo S3 privado, usando OAC para assinar o acesso. Os arquivos ficam no cache de borda por até uma hora. A CloudFront Function mostra a página 404 para caminhos estáticos ausentes no pacote; `/api` e `/api/*` passam sem cache para o API Gateway e não recebem esse HTML.

O API Gateway chama a Lambda Commerce, que lê o catálogo da tabela `Products`. No checkout, uma transação no DynamoDB grava o pedido e limpa o carrinho. O HTTP `201` confirma a gravação, não o pagamento. O DynamoDB Streams notifica a Lambda publicadora, que envia o evento ao EventBridge. A regra encaminha o evento ao SQS e a Lambda processadora marca o pedido como `received`. Reentregar o evento não repete a mudança de status. Veja a [sequência do checkout](../diagramas/fluxo-checkout-aws.svg).

## Onde procurar quando algo falha

| Componente           | Papel na loja                                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| DynamoDB             | Guarda catálogo, carrinhos, pedidos e avaliações. Os índices de pedidos atendem histórico por sessão e consulta por número.                  |
| S3 de falhas         | Guarda registros que o mapeamento do Stream não conseguiu processar.                                                                         |
| Filas de falhas      | Uma recebe falhas de entrega do EventBridge; outra recebe mensagens que a processadora não conseguiu concluir.                               |
| CloudWatch e SNS     | Logs e alarmes ajudam a localizar a falha. O SNS só envia e-mails a inscrições confirmadas; confirme a entrega antes de contar com o alerta. |
| IAM                  | Limita o acesso de cada serviço aos recursos que usa.                                                                                        |
| CDK e CloudFormation | Definem e aplicam a stack. O `BucketDeployment` copia os arquivos para o S3 e aguarda a invalidação do CloudFront.                           |

Os comandos de implantação estão no `README.md` da raiz. Para orçamento, veja a [estimativa mensal](custos/README.md).
