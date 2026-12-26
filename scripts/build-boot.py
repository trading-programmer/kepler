"""The two files the start sequence (vscode-extension/media/boot.js) comes with; both are checked in, this makes them again:
  media/sky/lights.bin   the Earth as points, from the night map: land as an even net, cities by their brightness
  media/sky/boot.m4a     its sound, to the times in boot.js (USUAL); boot-first.m4a: to those of the very first time (FIRST)
Needs numpy, Pillow and ffmpeg:  python scripts/build-boot.py"""
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MEDIA = ROOT / "vscode-extension" / "media" / "sky"
SR = 48000


def lights():
    rng = np.random.default_rng(7)
    img = np.asarray(Image.open(ROOT / "assets/earth/black-marble-2016.jpg").convert("RGB")).astype(float)
    h, w, _ = img.shape
    sea = np.abs(img - np.array([5, 5, 15])).sum(2) < 9
    n = 70000
    i = np.arange(n) + 0.5
    lat, lon = np.degrees(np.arcsin(1 - 2 * i / n)), (i * 137.50776405) % 360 - 180
    y, x = np.clip(((90 - lat) / 180 * h).astype(int), 0, h - 1), np.clip(((lon + 180) / 360 * w).astype(int), 0, w - 1)
    on = ~sea[y, x]
    land = np.stack([lon[on], lat[on]], 1)
    rng.shuffle(land)
    warm = np.clip(img[..., 0] - img[..., 2] * 0.55 - 28, 0, None) ** 1.15  # ice is bright too, but blue
    warm *= np.cos(np.radians(90 - (np.arange(h) + 0.5) / h * 180))[:, None]
    m = 24000
    yy, xx = np.divmod(rng.choice(warm.size, m, p=(warm / warm.sum()).ravel(), replace=False), w)
    dots = np.stack([(xx + rng.random(m)) / w * 360 - 180, 90 - (yy + rng.random(m)) / h * 180], 1)
    rng.shuffle(dots)
    q = lambda a: np.round(np.stack([a[:, 0] / 180, a[:, 1] / 90], 1) * 32767).astype("<i2").tobytes()
    (MEDIA / "lights.bin").write_bytes(np.array([len(land), m], "<u2").tobytes() + q(land) + q(dots))


def sound(name, late=0.0, light=None):
    """late: how much later than usual it draws back; light: when the only light goes on."""
    rng = np.random.default_rng(11)
    length = 11.0 + late
    n = int(length * SR)
    t = np.arange(n) / SR
    dry, wet = np.zeros((n, 2)), np.zeros((n, 2))
    ramp = lambda a, b: np.clip((t - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((t - a) / (b - a), 0, 1))
    mtof = lambda m: 440 * 2 ** ((m - 69) / 12)

    def add(x, gain=1.0, pan=0.0, send=0.3):
        lr = np.stack([x * np.sqrt((1 - pan) / 2), x * np.sqrt((1 + pan) / 2)], 1) * gain * 1.414
        dry[:] += lr * (1 - send * 0.4)
        wet[:] += lr * send

    def band(x, lo, hi):  # a filter whose edges move: overlapping windows, each its own band
        size, hop, win = 4096, 1024, np.hanning(4096)
        out = np.zeros(n + size)
        f = np.fft.rfftfreq(size, 1 / SR)
        pad = np.concatenate([x, np.zeros(size)])
        for s in range(0, n, hop):
            a, b = lo[min(s + size // 2, n - 1)], hi[min(s + size // 2, n - 1)]
            m = 1 / (1 + (a / np.maximum(f, 1)) ** 6) / (1 + (f / b) ** 6)
            out[s:s + size] += np.fft.irfft(np.fft.rfft(pad[s:s + size] * win) * m) * win
        return out[:n] / 1.5

    noise = lambda: rng.standard_normal(n)
    # the first light: a low breath and a glint
    low = np.sin(2 * np.pi * (43 * t + 0.6 * np.exp(-np.maximum(t - 0.12, 0) * 5)))
    add(low * ramp(0.1, 0.35) * np.exp(-np.maximum(t - 0.4, 0) * 1.6), 0.55, send=0.1)
    for k, m in enumerate([86, 93, 98]):
        add(np.sin(2 * np.pi * mtof(m) * t) * ramp(0.3 + k * 0.05, 0.42 + k * 0.05) * np.exp(-np.maximum(t - 0.45, 0) * 3.4), 0.035, (k - 1) * 0.5, 0.9)
    # the galaxy: a chord that opens, wind that turns
    swell = ramp(0.5, 2.7) * (1 - ramp(3.0, 5.2) * (0.62 if not late else 0.8)) * (1 - ramp(5.9 + late, 6.25 + late))
    for m, g in [(38, 0.9), (45, 0.7), (50, 0.6), (57, 0.42), (62, 0.34), (64, 0.24), (69, 0.18)]:
        for side in (-1, 1):
            f = mtof(m) * (1 + side * 0.0023)
            ph = 2 * np.pi * f * t + rng.random() * 6
            tone = sum(np.sin(ph * h_) / h_ ** (1.9 - 0.55 * swell) for h_ in range(1, 7))
            add(tone * swell, 0.038 * g, side * 0.7, 0.45)
    c = 260 * 2 ** (ramp(0.6, 2.8) * 3.0 - ramp(2.9, 3.6) * 1.4)
    wind = band(noise(), c * 0.6, c * 1.8) * ramp(0.55, 2.4) * (1 - ramp(2.75, 3.7))
    sway = np.sin(2 * np.pi * 0.42 * t)
    dry += np.stack([wind * (1 - 0.6 * sway), wind * (1 + 0.6 * sway)], 1) * 0.16
    wet += np.stack([wind, wind], 1) * 0.05
    # memories landing: many small bells, most of them as most arrive
    scale = [74, 76, 78, 81, 83, 86, 88, 90, 93, 95, 98]
    for at in 1.25 + 2.2 * rng.beta(3.2, 2.2, 150 if light is None else 24):
        s, d = int(at * SR), int(0.55 * SR)
        tt = np.arange(d) / SR
        f = mtof(rng.choice(scale))
        x = np.zeros(n)
        x[s:s + d] = (np.sin(2 * np.pi * f * tt) + 0.3 * np.sin(2 * np.pi * f * 2.76 * tt) * np.exp(-tt * 30)) * np.exp(-tt * 11) * np.minimum(1, tt / 0.002)
        add(x, 0.017 * (0.4 + 0.6 * rng.random()), rng.uniform(-0.9, 0.9), 0.75)
    # it is whole: a soft low drum
    hit = lambda at, f0, f1, decay: np.where(t > at, np.sin(2 * np.pi * (f1 * (t - at) + (f0 - f1) * (1 - np.exp(-np.maximum(t - at, 0) * 22)) / 22)) * np.exp(-np.maximum(t - at, 0) * decay), 0)
    add(hit(3.22, 120, 46, 3.4), 0.42, send=0.35)
    # the one light: a bell, and its echo far away
    if light is not None:
        for k, (m, g) in enumerate([(86, 1.0), (93, 0.5), (98, 0.32), (74, 0.5)]):
            s = np.maximum(t - light, 0)
            add(np.where(t > light, np.sin(2 * np.pi * mtof(m) * s) * np.exp(-s * (1.5 + k * 0.5)) * np.minimum(1, s / 0.004), 0), 0.11 * g, (k - 1.5) * 0.3, 0.95)
    # drawing back: air sucked in …
    u, back = t, late
    t = t - back  # noqa: F841 — from here on the usual times count from the later start
    ramp = lambda a, b: np.clip((u - back - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((u - back - a) / (b - a), 0, 1))
    c = 3600 * 2 ** (-ramp(5.0, 6.0) * 3.6)
    add(band(noise(), c * 0.35, c * 1.5) * ramp(4.9, 6.02) ** 1.6 * (t < 6.12), 0.26, send=0.35)
    rise = np.cumsum(mtof(38 + 24 * ramp(5.0, 6.12))) / SR
    add(np.sin(2 * np.pi * rise) * ramp(5.0, 6.1) ** 2 * (t < 6.12), 0.10, send=0.5)
    # … and the wave: a deep hit, light spreading outwards, the chord it all leads to
    add(hit(6.12, 170, 36, 1.9), 0.85, send=0.3)
    c = 420 * 2 ** (ramp(6.12, 7.2) * 4)
    add(band(noise(), c * 0.5, c * 2.2) * (t > 6.12) * np.exp(-np.maximum(t - 6.12, 0) * 3.0), 0.30, send=0.7)
    for m, g in [(38, 1.0), (45, 0.8), (50, 0.8), (57, 0.7), (62, 0.6), (66, 0.55), (69, 0.5), (76, 0.4), (81, 0.26)]:
        for side in (-1, 1):
            ph = 2 * np.pi * mtof(m) * (1 + side * 0.0016) * t + rng.random() * 6
            tone = sum(np.sin(ph * h_) / h_ ** 1.7 for h_ in range(1, 6))
            add(tone * ramp(6.1, 6.34) * np.exp(-np.maximum(t - 6.4, 0) * 0.85) * (1 - ramp(9.2, 10.9)), 0.052 * g, side * 0.75, 0.6)
    for k, m in enumerate([86, 90, 93, 98]):
        add(np.sin(2 * np.pi * mtof(m) * t) * ramp(6.5 + k * 0.13, 6.52 + k * 0.13) * np.exp(-np.maximum(t - 6.52 - k * 0.13, 0) * 2.6), 0.045, (k - 1.5) * 0.45, 0.9)
    # a hall
    d = int(3.4 * SR)
    tail = rng.standard_normal((d, 2)) * np.exp(-np.arange(d) / SR * 2.1)[:, None] * np.minimum(1, np.arange(d) / SR / 0.02)[:, None]
    size = 2 ** int(np.ceil(np.log2(n + d)))
    hall = np.fft.irfft(np.fft.rfft(wet, size, 0) * np.fft.rfft(tail, size, 0), size, 0)[:n]
    f = np.fft.rfftfreq(n, 1 / SR)
    hall = np.fft.irfft(np.fft.rfft(hall, n, 0) * (1 / (1 + (140 / np.maximum(f, 1)) ** 4) / (1 + (f / 7000) ** 4))[:, None], n, 0)
    mix = dry + hall / np.sqrt((tail ** 2).sum(0).mean()) * 0.9
    mix = np.tanh(mix / np.abs(mix).max() * 1.5) / np.tanh(1.5) * 0.8 * (1 - ramp(10.4, 11.0))[:, None]
    raw = (mix * 32767).astype("<i2").tobytes()
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "-", "-c:a", "aac", "-b:a", "112k", "-movflags", "+faststart", str(MEDIA / name)], input=raw, check=True)


if __name__ == "__main__":
    lights()
    sound("boot.m4a")
    sound("boot-first.m4a", late=6.45, light=8.3)
    print(*(f"{p.name}: {p.stat().st_size / 1000:.0f} kB" for p in (MEDIA / "lights.bin", MEDIA / "boot.m4a", MEDIA / "boot-first.m4a")), sep="\n")
