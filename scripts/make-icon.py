#!/usr/bin/env python3
"""Render assets/icon.png (512x512) with only the standard library."""
import struct
import zlib
from pathlib import Path

S = 512
BG = (12, 15, 14, 255)
LIME = (200, 241, 105, 255)
TEAL = (87, 217, 197, 255)
CLEAR = (0, 0, 0, 0)


def rounded_rect(x, y, x0, y0, x1, y1, r):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r or (x0 + r <= x <= x1 - r) or (y0 + r <= y <= y1 - r)


def pixel(x, y):
    if not rounded_rect(x, y, 0, 0, S - 1, S - 1, 112):
        return CLEAR
    # phone outline
    outer = rounded_rect(x, y, 156, 64, 356, 448, 44)
    inner = rounded_rect(x, y, 186, 94, 326, 418, 30)
    if outer and not inner:
        return LIME
    # center dot
    if (x - 256) ** 2 + (y - 256) ** 2 <= 46 ** 2:
        return LIME
    # signal ticks
    if 241 <= x <= 271 and (128 <= y <= 180 or 332 <= y <= 384):
        return TEAL
    return BG


def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


rows = []
for y in range(S):
    row = bytearray([0])
    for x in range(S):
        row.extend(pixel(x, y))
    rows.append(bytes(row))
png = b"\x89PNG\r\n\x1a\n"
png += chunk(b"IHDR", struct.pack(">IIBBBBB", S, S, 8, 6, 0, 0, 0))
png += chunk(b"IDAT", zlib.compress(b"".join(rows), 9))
png += chunk(b"IEND", b"")
out = Path(__file__).resolve().parent.parent / "assets" / "icon.png"
out.write_bytes(png)
print(f"wrote {out} ({len(png)} bytes)")
