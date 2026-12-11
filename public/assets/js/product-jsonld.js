const BRAND = "Trezê";

function absoluteUrl(origin, path) {
  return new URL(path, origin).href;
}

export function productJsonLd(product, origin) {
  const url = absoluteUrl(
    origin,
    `/produto.html?id=${encodeURIComponent(product.id)}`,
  );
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
    offers: {
      "@type": "Offer",
      url,
      price: Number(product.price).toFixed(2),
      priceCurrency: "BRL",
      availability: "https://schema.org/InStock",
      itemCondition: "https://schema.org/NewCondition",
      seller: { "@type": "Organization", name: BRAND },
    },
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
