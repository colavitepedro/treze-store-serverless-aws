# Infraestrutura

A stack é escrita em CDK. Rode os comandos a partir da raiz do projeto:

```bash
npm --prefix infra ci
npm --prefix infra test
npm run prepare:aws
```

O `npm --prefix infra test` compila o TypeScript e confere o template gerado, sem acessar a AWS. Para publicar, veja [Implantação e custos](../README.md#implantação-e-custos).

## Arquivos

- `bin/treze.ts`: lê conta, região e as opções de contexto (`assistant`, `alertEmail`, `budgetUsd`) e cria a stack.
- `lib/treze-stack.ts`: CloudFront, S3, API Gateway, Lambdas, DynamoDB, eventos, alarmes e orçamento.
- `lib/store-assistant.ts`: base de conhecimento, S3 Vectors, guardrail e permissões do Bedrock.
- `lib/static-not-found.ts`: CloudFront Function que devolve a página 404 para arquivo que não existe.
- `lib/stream-failure-destination.ts`: bucket que guarda o que o Stream de pedidos não conseguiu processar.
- `test/`: testes do template.

## Decisões

- O site fica num bucket privado e só o CloudFront lê, pela OAC. `/api` e `/api/*` passam sem cache para a HTTP API.
- Cada Lambda tem seu papel no IAM, com acesso só às tabelas e ações que usa.
- O pedido sai da tabela pelo Stream, vai ao EventBridge e chega à fila de processamento. Falha de entrega e falha de processamento caem em filas diferentes, cada uma com alarme.
- As tabelas têm recuperação point-in-time de 35 dias e cobrança sob demanda.
- Sem Bedrock na conta, `-c assistant=false` sobe a loja sem nenhum recurso de IA.
