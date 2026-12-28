import { formatPrice } from "./catalog-tools.js";

const MAX_OPTIONS = 3;
const MAX_NAMED = 5;
const ASKS_CHEAPER = /mais (barat|em conta)|menos car[oa]/i;
const SAYS_DIFFERENT = /diferente|desse tipo|outra peça/i;
const HAS_OWN_FILTER = /\d|\btod[ao]s\b|\blista/i;

const withPrice = ({ name, price }) => `${name} (${formatPrice(price)})`;
const joined = (items) =>
  new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(items);

const kindOf = ({ name, category }) =>
  `${category}:${name.split(" ")[0].replace(/s$/, "")}`;

export function cheaperOptions(products, mentioned) {
  const lowest = mentioned.toSorted((a, b) => a.price - b.price)[0];
  const cheaper = products
    .filter(({ price }) => price < lowest.price)
    .sort((a, b) => b.price - a.price);
  const kinds = new Set(mentioned.map(kindOf));
  const categories = new Set(mentioned.map(({ category }) => category));
  const groups = {
    kind: cheaper.filter((item) => kinds.has(kindOf(item))),
    category: cheaper.filter(({ category }) => categories.has(category)),
    store: cheaper.filter(
      ({ category }, index) =>
        cheaper.findIndex((item) => item.category === category) === index,
    ),
  };
  const match = Object.keys(groups).find((key) => groups[key].length);
  return {
    lowest,
    match,
    options: match ? groups[match].slice(0, MAX_OPTIONS) : [],
  };
}

export function cheaperText(products, mentioned) {
  const { lowest, match, options } = cheaperOptions(products, mentioned);
  if (!options.length)
    return `${withPrice(lowest)} já tem o menor preço da loja.`;
  const list = joined(options.map(withPrice));
  if (match === "kind") return `Por menos, a loja tem ${list}.`;
  if (match === "store")
    return `${withPrice(lowest)} é a opção mais barata desse tipo. Se puder ser outra peça, por menos a loja tem ${list}.`;
  const categories = joined([
    ...new Set(options.map(({ category }) => category)),
  ]);
  const notice =
    options.length > 1 ? "São peças diferentes" : "É uma peça diferente";
  return `Por menos, em ${categories}, a loja tem ${list}. ${notice} de ${lowest.name}.`;
}

export function needsCheaperText(question, answer, named, mentioned) {
  if (!mentioned.length) return false;
  if (!ASKS_CHEAPER.test(question) || HAS_OWN_FILTER.test(question))
    return false;
  const lowest = Math.min(...mentioned.map(({ price }) => price));
  const cheaper = named.filter(({ price }) => price < lowest);
  if (named.length > MAX_NAMED || !cheaper.length) return true;
  const kinds = new Set(mentioned.map(kindOf));
  const sameKind = cheaper.some((item) => kinds.has(kindOf(item)));
  return !sameKind && !SAYS_DIFFERENT.test(answer);
}
