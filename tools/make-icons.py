"""Generate Dahlia Kost app icons (512 / 192 / 180 / maskable 512).

Style: deep emerald background, mint dahlia with gold petals and a warm core.
Run:  python3 tools/make-icons.py
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "icons"

BG_DARK = (12, 21, 17)
BG_GLOW = (18, 52, 37)
MINT_DARK = (43, 217, 143)
MINT = (90, 240, 179)
MINT_LIGHT = (168, 245, 214)
GOLD = (255, 198, 64)
GOLD_LIGHT = (255, 217, 138)
CORE = (255, 247, 224)


def gradient_bg(size):
    img = Image.new("RGBA", (size, size), BG_DARK + (255,))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        # subtle diagonal glow toward the upper right
        r = int(BG_DARK[0] + (BG_GLOW[0] - BG_DARK[0]) * (0.25 + 0.75 * (1 - abs(t - 0.45))))
        g = int(BG_DARK[1] + (BG_GLOW[1] - BG_DARK[1]) * (0.3 + 0.7 * (1 - abs(t - 0.45))))
        b = int(BG_DARK[2] + (BG_GLOW[2] - BG_DARK[2]) * (0.35 + 0.65 * (1 - abs(t - 0.45))))
        for x in range(size):
            fade = 1 - abs(((x - size / 2) / (size / 2)) * 0.7)
            a = max(0.0, min(1.0, fade))
            px[x, y] = (
                int(r * a + BG_DARK[0] * (1 - a)),
                int(g * a + BG_DARK[1] * (1 - a)),
                int(b * a + BG_DARK[2] * (1 - a)),
                255,
            )
    return img


def petal_layer(size, n_petals, petal_w, petal_h, color, outline=None, outline_w=0):
    """One ring of petals drawn on its own layer, then rotated into place."""
    ring = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(ring)
    cx = cy = size / 2
    # petal pointing up from near the centre
    pad = petal_h * 0.42
    box = [cx - petal_w / 2, cy - pad, cx + petal_w / 2, cy + pad + petal_h]
    d.rounded_rectangle(box, radius=petal_w / 2, fill=color + (255,))
    if outline:
        d.rounded_rectangle(box, radius=petal_w / 2, outline=outline + (255,), width=outline_w)
    ring = ring.rotate(0, resample=Image.BICUBIC, center=(cx, cy))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    step = 360 / n_petals
    for i in range(n_petals):
        out.alpha_composite(ring.rotate(-i * step, resample=Image.BICUBIC, center=(cx, cy)))
    return out


def flower(size, pad=0.34):
    """Compose the dahlia on a transparent square."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    cx = cy = size / 2
    inner = size * (1 - pad) / 2  # max radius for the flower

    def ring(n, w, h, color, outline=None, ow=0, alpha=255):
        layer = petal_layer(size, n, w * inner, h * inner, color, outline, ow)
        # fade outer rings slightly so they read as depth
        if alpha != 255:
            layer.putalpha(layer.getchannel("A").point(lambda v: int(v * alpha / 255)))
        img.alpha_composite(layer)

    # outer petals (mint, darker)
    ring(13, 0.40, 0.86, MINT_DARK, outline=GOLD, ow=max(1, size // 400))
    # middle petals (bright mint)
    ring(11, 0.32, 0.74, MINT)
    # inner petals (gold)
    ring(9, 0.24, 0.58, GOLD, outline=None)
    # core
    core_r = inner * 0.26
    d = ImageDraw.Draw(img)
    d.ellipse([cx - core_r, cy - core_r, cx + core_r, cy + core_r], fill=CORE + (255,))
    d.ellipse([cx - core_r * 0.55, cy - core_r * 0.55, cx + core_r * 0.55, cy + core_r * 0.55], fill=GOLD_LIGHT + (255,))
    return img


def with_bg(size, flower_img, radius_frac=0.0):
    bg = gradient_bg(size)
    if radius_frac > 0:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * radius_frac), fill=255)
        flower_img = flower_img.copy()
        flower_img.putalpha(Image.composite(flower_img.getchannel("A"), Image.new("L", (size, size), 0), mask))
    img = bg.convert("RGBA")
    img.alpha_composite(flower_img)
    return img


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    def save(name, flower_img, size, rounded=0.0, pad=0.0):
        img = with_bg(size, flower_img, rounded) if rounded else with_bg(size, flower_img, 0.0)
        if pad:
            img = with_bg(size, flower_img, 0.0, pad)
        img.convert("RGB").save(OUT / name, "PNG", optimize=True)
        print("wrote", name, img.size)

    save("icon-512.png", flower(512, pad=0.30), 512, rounded=0.18)
    save("icon-192.png", flower(192, pad=0.30), 192, rounded=0.20)
    save("icon-180.png", flower(180, pad=0.28), 180, rounded=0.22)  # apple touch: opaque, no transparency
    maskable = with_bg(512, flower(512, pad=0.16), 0.0)
    maskable.convert("RGB").save(OUT / "icon-maskable-512.png", "PNG", optimize=True)
    print("wrote icon-maskable-512.png")


if __name__ == "__main__":
    main()
