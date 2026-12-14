"""Gera as imagens de prévia (Open Graph) da loja: 1200x630 JPG.

- public/assets/images/og/treze.jpg        cartão da loja (home, carrinho, pedidos…)
- public/assets/images/og/<produto>.jpg    um cartão por produto do products.json

WhatsApp, Facebook, X e LinkedIn não mostram WebP na prévia; por isso o JPG.
Rodar de novo só quando o catálogo mudar:  python3 scripts/gerar_og.py
"""
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

RAIZ = Path(__file__).resolve().parent.parent
PUB = RAIZ / "public"
SAIDA = PUB / "assets/images/og"
LARG, ALT = 1200, 630
PAPEL = (246, 244, 238)
TINTA = (29, 40, 43)
FOSCO = (102, 112, 110)
LARANJA = (255, 107, 26)
FONTE = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONTE_COMUM = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def fonte(tam):
    return ImageFont.truetype(FONTE, tam)


def fonte_comum(tam):
    return ImageFont.truetype(FONTE_COMUM, tam)


def cartao(imagem_produto: Path | None, nome: str, linha: str) -> Image.Image:
    tela = Image.new("RGB", (LARG, ALT), PAPEL)
    d = ImageDraw.Draw(tela)
    # faixa laranja da marca, à esquerda
    d.rectangle([0, 0, 14, ALT], fill=LARANJA)

    if imagem_produto and imagem_produto.exists():
        foto = Image.open(imagem_produto).convert("RGBA")
        lado = 470
        foto.thumbnail((lado, lado), Image.LANCZOS)
        base = Image.new("RGBA", (lado, lado), (0, 0, 0, 0))
        base.paste(foto, ((lado - foto.width) // 2, (lado - foto.height) // 2), foto)
        tela.paste(base.convert("RGB"), (LARG - lado - 70, (ALT - lado) // 2), base)
        texto_x = 80
        limite = LARG - lado - 140
    else:
        texto_x = 80
        limite = LARG - 160

    d.text((texto_x, 150), "Trezê", font=fonte(96), fill=TINTA)
    d.text((texto_x + 6, 258), linha.upper(), font=fonte_comum(22), fill=FOSCO)

    # nome do produto (quebra em até 3 linhas)
    f = fonte(52)
    palavras, linhas, atual = nome.split(), [], ""
    for p in palavras:
        teste = f"{atual} {p}".strip()
        if d.textlength(teste, font=f) <= limite or not atual:
            atual = teste
        else:
            linhas.append(atual)
            atual = p
    linhas.append(atual)
    y = 330
    for linha_txt in linhas[:3]:
        d.text((texto_x, y), linha_txt, font=f, fill=TINTA)
        y += 62

    d.text((texto_x, ALT - 84), "Objetos autorais impressos em 3D", font=fonte_comum(26), fill=FOSCO)
    return tela


def main():
    SAIDA.mkdir(parents=True, exist_ok=True)
    catalogo = json.loads((PUB / "products.json").read_text(encoding="utf-8"))

    cartao(None, "Objetos que ganham forma", "Loja Trezê").save(SAIDA / "treze.jpg", quality=88, optimize=True)
    for produto in catalogo:
        origem = PUB / produto["image"].lstrip("/")
        nome = produto["name"]
        cartao(origem, nome, "Peça Trezê").save(SAIDA / f"{produto['id']}.jpg", quality=88, optimize=True)
    print(f"{1 + len(catalogo)} imagens de prévia em {SAIDA.relative_to(RAIZ)}")


if __name__ == "__main__":
    main()
