# Estimativa de custo

| Cenário por mês          | Visitas | Pedidos | Sem franquias |
| ------------------------ | ------: | ------: | ------------: |
| Loja aberta, sem visitas |       0 |       0 |      US$ 0,81 |
| Piloto                   |  10.000 |     200 |      US$ 3,45 |

Para o piloto, use **US$ 4/mês** como referência de orçamento. O cenário considera serviços em `us-east-1`, tráfego do CloudFront na América do Sul e cerca de 15 GB de saída por mês. Se todas as franquias consideradas na planilha estiverem disponíveis, o mesmo cenário cai para US$ 0,13. São estimativas, sem impostos, não valores de fatura.

A distribuição usa a classe de preço 100 do CloudFront (pontos da América do Norte e da Europa). O visitante no Brasil continua acessando a loja, com um pouco mais de latência, e o tráfego passa a ser cobrado pela tabela da América do Norte, mais barata que a da América do Sul usada no cálculo acima. As Lambdas rodam em ARM (Graviton), que custa menos por tempo de execução que x86.
