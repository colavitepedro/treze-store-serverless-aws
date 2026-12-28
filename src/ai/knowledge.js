import {
  PRODUCTION,
  productPath,
} from "../../public/assets/js/product-jsonld.js";

export const STORE_RULES = [
  {
    id: "producao",
    title: "Como as peças são feitas",
    text: `Todas as peças da Trezê são impressas em 3D na oficina da loja. Nada fica pronto em estoque: a peça é produzida depois do pedido. O prazo de produção é de ${PRODUCTION.leadTimeMinDays} a ${PRODUCTION.leadTimeMaxDays} dias úteis.`,
  },
  {
    id: "pagamento-e-entrega",
    title: "Pagamento e entrega",
    text: "O site não cobra nada e não tem etapa de pagamento. Ao finalizar, a loja registra o pedido e depois combina com o cliente a forma de pagamento e a entrega. O site não informa quais formas de pagamento a loja aceita. O valor do frete também é combinado nesse contato. A loja envia para todo o Brasil.",
  },
  {
    id: "pedidos",
    title: "Como acompanhar um pedido",
    text: "Depois de confirmar, o cliente recebe um número de pedido com oito caracteres. A página Meus pedidos mostra os pedidos feitos no mesmo navegador. Em outro navegador, dá para consultar o pedido informando o número e o e-mail usado na compra.",
  },
  {
    id: "carrinho",
    title: "Carrinho",
    text: "O carrinho fica salvo na sessão do navegador. Se o cliente apagar os cookies, o carrinho começa vazio de novo.",
  },
  {
    id: "dados",
    title: "Dados pedidos no checkout",
    text: "Para finalizar o pedido, a loja pede nome completo, e-mail e telefone. A observação é opcional.",
  },
  {
    id: "sem-informacao",
    title: "O que o site não informa",
    text: "O site não informa regras de troca, devolução ou garantia, nem cupom ou desconto, nem se existe loja física. Também não informa medidas, peso, material ou se a peça pode receber água. A cor só é informada quando aparece na descrição da peça. O cliente pode perguntar quando a loja entrar em contato.",
  },
];

function bullet(items) {
  return items.map((item) => `- ${item}`).join("\n");
}

export function productDocument(product, origin) {
  const url = new URL(productPath(product), origin).href;
  const price = Number(product.price).toFixed(2).replace(".", ",");
  const parts = [
    `# ${product.name}`,
    `Categoria: ${product.category}`,
    `Preço: R$ ${price}`,
    `Página: ${url}`,
    `Fabricação: impressão 3D, sob encomenda, prazo de ${PRODUCTION.leadTimeMinDays} a ${PRODUCTION.leadTimeMaxDays} dias úteis.`,
    "",
    product.description,
  ];
  if (product.details) parts.push("", product.details);
  if (product.uses?.length) parts.push("", "Bom para:", bullet(product.uses));
  if (product.tags?.length)
    parts.push("", `Palavras-chave: ${product.tags.join(", ")}`);
  if (product.faq?.length) {
    parts.push("", "Perguntas frequentes:");
    for (const item of product.faq)
      parts.push(`- ${item.question} ${item.answer}`);
  }
  return parts.join("\n") + "\n";
}

function metadata(attributes) {
  return JSON.stringify({ metadataAttributes: attributes }) + "\n";
}

export function knowledgeFiles(catalog, origin) {
  const files = new Map();
  for (const product of catalog) {
    const name = `produtos/${product.id}.md`;
    files.set(name, productDocument(product, origin));
    files.set(
      `${name}.metadata.json`,
      metadata({
        tipo: "produto",
        productId: product.id,
        categoria: product.category,
      }),
    );
  }
  for (const rule of STORE_RULES) {
    const name = `loja/${rule.id}.md`;
    files.set(name, `# ${rule.title}\n\n${rule.text}\n`);
    files.set(`${name}.metadata.json`, metadata({ tipo: "loja" }));
  }
  return files;
}
