#!/usr/bin/env python3
"""Generate the Android launcher icons from icons/icon-512.png.

Usage: python3 android/make-icons.py
Requires Pillow (PIL). The generated PNGs are committed, so this script only
needs to run when the source icon changes.
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "icons" / "icon-512.png"
RES = ROOT / "android" / "res"

SIZES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}


def main() -> None:
    image = Image.open(SOURCE).convert("RGBA")
    if image.size != (512, 512):
        image = image.resize((512, 512), Image.LANCZOS)
    for density, size in SIZES.items():
        target = RES / f"mipmap-{density}" / "ic_launcher.png"
        target.parent.mkdir(parents=True, exist_ok=True)
        image.resize((size, size), Image.LANCZOS).save(target, optimize=True)
        print(f"wrote {target.relative_to(ROOT)} ({size}x{size})")


if __name__ == "__main__":
    main()
