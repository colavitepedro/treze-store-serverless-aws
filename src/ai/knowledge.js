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
    text: "O site não cobra nada. Ao finalizar, a loja registra o pedido e depois combina com o cliente a forma de pagamento e a entrega. O valor do frete também é combinado nesse contato. A loja envia para todo o Brasil.",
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

export function priceList(catalog) {
  const lines = [...catalog]
    .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name, "pt-BR"))
    .map(
      (product) =>
        `${product.name}: R$ ${Number(product.price).toFixed(2).replace(".", ",")}`,
    );
  return `# Lista de preços: produtos mais baratos e mais caros da loja\n\nTodos os produtos, do menor para o maior preço. Use para responder quais peças custam até um valor.\n\n${bullet(lines)}\n`;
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
  files.set("loja/precos.md", priceList(catalog));
  files.set("loja/precos.md.metadata.json", metadata({ tipo: "loja" }));
  return files;
}
