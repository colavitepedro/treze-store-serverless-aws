const BRAND = "Trezê";

// Ficha técnica comum a todo o catálogo. Vem do que a loja já afirma na página
// de produto: peça impressa em 3D, produzida sob demanda, com prazo de 5 a 7 dias
// úteis. Nada aqui é estimado; atributo novo só entra quando estiver no catálogo.
export const PRODUCTION = {
  process: "Impressão 3D",
  leadTimeMinDays: 5,
  leadTimeMaxDays: 7,
};

function absoluteUrl(origin, path) {
  return new URL(path, origin).href;
}

/** Endereço da página estática do produto (HTML pronto, sem depender de JavaScript). */
export function productPath(product) {
  return `/produto-${encodeURIComponent(product.id)}.html`;
}

export function productJsonLd(product, origin) {
  const url = absoluteUrl(origin, productPath(product));
  const images = [product.image, product.imageMedium, product.imageSmall]
    .filter(Boolean)
    .map((image) => absoluteUrl(origin, image));

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${url}#product`,
    sku: product.id,
    name: product.name,
    description: product.description,
    category: product.category,
    image: images,
    brand: { "@type": "Brand", name: BRAND },
    url,
    ...(product.tags?.length ? { keywords: product.tags.join(", ") } : {}),
    additionalProperty: [
      {
        "@type": "PropertyValue",
        name: "Fabricação",
        value: PRODUCTION.process,
      },
      {
        "@type": "PropertyValue",
        name: "Produção",
        value: "Sob demanda",
      },
      {
        "@type": "PropertyValue",
        name: "Prazo de produção",
        minValue: PRODUCTION.leadTimeMinDays,
        maxValue: PRODUCTION.leadTimeMaxDays,
        unitText: "dias úteis",
      },
    ],
    offers: {
      "@type": "Offer",
      url,
      price: Number(product.price).toFixed(2),
      priceCurrency: "BRL",
      // a peça é feita depois do pedido: não há estoque de prateleira
      availability: "https://schema.org/MadeToOrder",
      itemCondition: "https://schema.org/NewCondition",
      seller: { "@type": "Organization", name: BRAND },
    },
  };
}

/** Trilha Início > categoria > produto, para buscadores e assistentes. */
export function breadcrumbJsonLd(product, origin) {
  const items = [
    { name: "Início", url: absoluteUrl(origin, "/") },
    {
      name: product.category,
      url: absoluteUrl(origin, "/#colecao"),
    },
    { name: product.name, url: absoluteUrl(origin, productPath(product)) },
  ];
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

/** Perguntas frequentes do produto. Só existe depois do enriquecimento. */
export function faqJsonLd(product) {
  if (!product.faq?.length) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: product.faq.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}

export function applyProductJsonLd(doc, product, origin) {
  let script = doc.head.querySelector("script[data-product-jsonld]");
  if (!script) {
    script = doc.createElement("script");
    script.type = "application/ld+json";
    script.setAttribute("data-product-jsonld", "");
    doc.head.append(script);
  }
  script.textContent = JSON.stringify(productJsonLd(product, origin));
  return script;
}
