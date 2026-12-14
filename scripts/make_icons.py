#!/usr/bin/env python3
"""Render the app icon (torii mark) as PNGs with no dependencies."""
import os, struct, zlib

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "site", "icons")
BG, FG = (209, 69, 46), (255, 255, 255)


def png(path, w, h, px):
    raw = b"".join(b"\x00" + bytes(px[y * w * 4:(y + 1) * w * 4]) for y in range(h))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + \
        chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    open(path, "wb").write(data)


def draw(size, rounded=True, pad=0.0):
    S = 4  # supersampling
    W = size * S
    def inside(x, y):
        # coordinates in a 64x64 design space
        u, v = x / W * 64, y / W * 64
        u = (u - 32) / (1 - 2 * pad) + 32
        v = (v - 32) / (1 - 2 * pad) + 32
        def seg(ax, ay, bx, by, r):
            dx, dy = bx - ax, by - ay
            t = max(0, min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)))
            return (u - ax - t * dx) ** 2 + (v - ay - t * dy) ** 2 <= r * r
        top = any(seg(10 + i * 4.4, 18 + (0.9 if 0 < i < 10 else 0) * (2.2 - abs(i - 5) * 0.12), 10 + (i + 1) * 4.4, 18 + (0.9 if 0 < i + 1 < 10 else 0) * (2.2 - abs(i + 1 - 5) * 0.12), 3) for i in range(10))
        return top or seg(15, 28, 49, 28, 3) or seg(22, 21, 22, 53, 3) or seg(42, 21, 42, 53, 3)
    def in_bg(x, y):
        if not rounded:
            return True
        r = W * 14 / 64
        cx = min(max(x, r), W - r)
        cy = min(max(y, r), W - r)
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
    px = bytearray(size * size * 4)
    for y in range(size):
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(S):
                for sx in range(S):
                    X, Y = x * S + sx + .5, y * S + sy + .5
                    if not in_bg(X, Y):
                        continue
                    c = FG if inside(X, Y) else BG
                    acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; acc[3] += 255
            n = S * S
            a = acc[3] / n
            i = (y * size + x) * 4
            if acc[3]:
                k = acc[3] / 255
                px[i:i + 4] = bytes([int(acc[0] / k), int(acc[1] / k), int(acc[2] / k), int(a)])
    return px


os.makedirs(OUT, exist_ok=True)
for size, name, rounded, pad in [(180, "icon-180.png", False, 0.0), (192, "icon-192.png", True, 0.0),
                                 (512, "icon-512.png", True, 0.0), (512, "icon-maskable-512.png", False, 0.12)]:
    png(os.path.join(OUT, name), size, size, draw(size, rounded, pad))
    print("wrote", name)
