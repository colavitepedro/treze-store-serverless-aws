# Estimativa de custo

| Cenário por mês          | Visitas | Pedidos | Sem franquias |
| ------------------------ | ------: | ------: | ------------: |
| Loja aberta, sem visitas |       0 |       0 |      US$ 0,81 |
| Piloto                   |  10.000 |     200 |      US$ 3,45 |

Para o piloto, use **US$ 4/mês** como referência de orçamento. O cenário considera serviços em `us-east-1`, tráfego do CloudFront na América do Sul e cerca de 15 GB de saída por mês. Se todas as franquias consideradas na planilha estiverem disponíveis, o mesmo cenário cai para US$ 0,13. São estimativas, sem impostos, não valores de fatura.

A distribuição usa a classe de preço 100 do CloudFront (pontos da América do Norte e da Europa). O visitante no Brasil continua acessando a loja, com um pouco mais de latência, e o tráfego passa a ser cobrado pela tabela da América do Norte, mais barata que a da América do Sul usada no cálculo acima. As Lambdas rodam em ARM (Graviton), que custa menos por tempo de execução que x86.

## Busca e chat

A busca semântica e o chat usam o Amazon Bedrock. Não há servidor nem índice cobrado por hora: o Bedrock cobra por chamada, e a base fica no S3 Vectors, que também cobra por uso.

O que custa, para cada parte:

- **Base de conhecimento:** os vetores ficam no S3 Vectors, que cobra por consulta, por gravação e por GB armazenado. O catálogo inteiro tem menos de 100 KB, então isso fica em centavos.
- **Vetores:** US$ 0,02 por milhão de tokens no Titan V2, o modelo dos vetores. O catálogo inteiro gasta uns 20 mil tokens, ou seja, menos de um centésimo de dólar por leitura completa.
- **Resposta do chat:** US$ 0,33 por milhão de tokens de entrada e US$ 2,75 por milhão de saída no Nova 2 Lite, pelo perfil dos Estados Unidos. Cada chamada lê o prompt, o catálogo resumido, os trechos e a conversa. Quando o modelo usa uma ferramenta, são duas chamadas.
- **Guardrail:** US$ 0,15 por mil text units nos filtros de conteúdo, US$ 0,15 nos assuntos bloqueados e US$ 0,10 nos filtros de dado pessoal, cada um sobre a pergunta e a resposta. Um text unit são mil caracteres.
- **Conversas:** duas operações pequenas por mensagem no DynamoDB, bem abaixo de um centavo no piloto.

Numa pergunta típica, tudo somado fica entre US$ 0,003 e US$ 0,008 por mensagem. A maior parte é o modelo lendo o catálogo. A busca não passa pelo modelo nem pelo guardrail: gera o vetor da pergunta e consulta o S3 Vectors, o que fica abaixo de um centésimo de centavo por chamada.

| Cenário por mês  | Buscas | Mensagens de chat |  Custo da IA |
| ---------------- | -----: | ----------------: | -----------: |
| Loja sem visitas |      0 |                 0 |     US$ 0,00 |
| Piloto           |  3.000 |               400 | até US$ 3,20 |

Some ao piloto: o total fica perto de **US$ 7/mês** com essa suposição de uso. A tabela usa 300 buscas e 40 mensagens por mês para cada 1.000 visitas, o que é uma suposição, não uma medição. O `-c assistant=false` no deploy desliga a busca semântica e o chat, e a loja volta a buscar por texto.

Os preços acima são os publicados na [página do Bedrock](https://aws.amazon.com/bedrock/pricing/) e na [página do S3](https://aws.amazon.com/s3/pricing/), consultadas em dezembro de 2026, sem franquia nem imposto. Vale conferir antes do deploy, porque eles mudam.
