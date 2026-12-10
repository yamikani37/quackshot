#!/usr/bin/env python3
"""Regenerates the PNG brand assets (icons + og.png). Needs Pillow.
Usage: python3 scripts/make-brand-assets.py
Geometry mirrors public/icons/favicon.svg (100x100 design grid)."""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
PUB = os.path.join(ROOT, "public")
SS = 4  # supersampling factor
YEL, ORG, RED, NAVY, BLUE = "#ffd23f", "#ff8a1f", "#ff2d3d", "#0b1a3a", "#1c3d7a"
FONTS = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
         "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf"]

def font(size):
    for f in FONTS:
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()

def hexrgb(h):
    h = h.lstrip("#"); return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))

def gradient(w, h, top=BLUE, bot=NAVY):
    a, b = hexrgb(top), hexrgb(bot)
    im = Image.new("RGB", (w, h))
    px = ImageDraw.Draw(im)
    for y in range(h):
        t = y / max(1, h - 1)
        px.line([(0, y), (w, y)], fill=tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3)))
    return im

def duck(d, ox, oy, s):
    """Draw the duck on ImageDraw d; (ox,oy) = top-left of 100-unit box, s = px per unit."""
    P = lambda x, y: (ox + x * s, oy + y * s)
    def circ(cx, cy, r, fill):
        d.ellipse([*P(cx - r, cy - r), *P(cx + r, cy + r)], fill=fill)
    def ell(cx, cy, rx, ry, fill):
        d.ellipse([*P(cx - rx, cy - ry), *P(cx + rx, cy + ry)], fill=fill)
    circ(46, 18, 7, YEL); circ(52, 16, 5, YEL)  # tuft
    circ(50, 54, 38, YEL)
    ell(50, 68, 21, 12, ORG)
    d.arc([*P(33, 62), *P(67, 74)], 20, 160, fill="#b85a00", width=max(1, round(2.5 * s)))
    for cx in (35, 65):
        circ(cx, 46, 7, NAVY); circ(cx + 2, 43.5, 2.4, "#ffffff")
    circ(50, 30, 5, RED)

def rounded_icon(size, radius=22, pad=0):
    big = size * SS
    bg = gradient(big, big).convert("RGBA")
    d = ImageDraw.Draw(bg)
    s = big * (1 - 2 * pad) / 100
    duck(d, big * pad, big * pad, s)
    mask = Image.new("L", (big, big), 0)
    if radius:
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, big - 1, big - 1], radius=radius * big / 100, fill=255)
    else:
        mask = Image.new("L", (big, big), 255)
    out = Image.new("RGBA", (big, big), (0, 0, 0, 0)); out.paste(bg, mask=mask)
    return out.resize((size, size), Image.LANCZOS)

def chunky(d, xy, text, size, fill, stroke, anchor="lm"):
    """Chunky outlined text. The outline is a dilated glyph mask rather than
    Pillow's stroke_width, which leaves spikes at sharp joins (e.g. the 'k')."""
    from PIL import ImageFilter, ImageChops
    f = font(size)
    sw = max(2, size // 9)
    im = d._image
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).text(xy, text, font=f, fill=255, anchor=anchor)
    grown = mask
    for _ in range((sw + 3) // 4):          # repeated small max-filters = round dilation
        grown = grown.filter(ImageFilter.MaxFilter(9))
    # Fill pinholes the outline leaves inside letter counters (Q, D): flood the
    # outside from a corner; anything the flood can't reach is enclosed, so paint it.
    outside = grown.point(lambda v: 255 if v > 127 else 0)
    ImageDraw.floodfill(outside, (0, 0), 128)
    grown = ImageChops.lighter(grown, outside.point(lambda v: 255 if v == 0 else 0))
    shadow = ImageChops.offset(grown, int(size * 0.05), int(size * 0.07))
    im.paste(NAVY, (0, 0), shadow)
    im.paste(stroke, (0, 0), grown)
    im.paste(fill, (0, 0), mask)

def og():
    W, H = 1200, 630
    im = gradient(W * 2, H * 2).convert("RGBA")
    d = ImageDraw.Draw(im)
    # ground line
    d.line([(0, H * 2 - 150), (W * 2, H * 2 - 150)], fill=(255, 255, 255, 60), width=4)
    duck(d, 90, 150, 6.6)
    chunky(d, (780, 520), "Quack Duck", 190, YEL, ORG)
    f = font(58)
    d.text((780, 760), "Poke a real rubber duck.", font=f, fill="#ffffff", anchor="lm")
    d.text((780, 840), "Watch it get quacked.", font=f, fill=YEL, anchor="lm")
    # red laser line from top-right toward duck forehead
    d.line([(2300, 40), (90 + 50 * 6.6, 150 + 30 * 6.6)], fill=(255, 45, 61, 140), width=6)
    return im.convert("RGB").resize((W, H), Image.LANCZOS)

if __name__ == "__main__":
    os.makedirs(os.path.join(PUB, "icons"), exist_ok=True)
    rounded_icon(192).save(os.path.join(PUB, "icons/icon-192.png"))
    rounded_icon(512).save(os.path.join(PUB, "icons/icon-512.png"))
    # iOS applies its own mask: full-bleed square, no transparency
    rounded_icon(180, radius=0).convert("RGB").save(os.path.join(PUB, "icons/apple-touch-icon.png"))
    og().save(os.path.join(PUB, "og.png"), optimize=True)
    print("brand assets written")
