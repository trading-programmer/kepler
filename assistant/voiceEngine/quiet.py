"""Quiet behind the voice: the model hums along, a room's rumble and a faint steady tone around 440 Hz, heard with
headphones like a machine far away. It hides under the words and comes out in the gaps between them, the short ones too.
So what lies under any voice goes, and what is far under the voice's loud parts is let down, the further the more: the
tone's band by itself, then the whole."""
import numpy as np
from scipy.signal import butter, lfilter, sosfiltfilt

LOW_HZ, HUM_HZ = 75, (330, 1000)
STEP_S = .005
# so many dB under the loud parts → so many dB less of it; the end of a word is around -25
HUM = ((-46, -38, -32, -25), (-22, -14, -7, 0))
ALL = ((-60, -50, -40, -28), (-26, -13, -5, 0))

class Quiet:
    """One text's sound, piece by piece."""
    def __init__(self, rate):
        self.step, self.loud, self.band = int(rate * STEP_S), {}, butter(2, HUM_HZ, "bandpass", fs=rate, output="sos")
        # A Butterworth high-pass of the second order, twice; its state goes on from piece to piece.
        w = np.tan(np.pi * LOW_HZ / rate); n = 1 / (1 + np.sqrt(2) * w + w * w); self.b, self.a = (n, -2 * n, n), (1, 2 * (w * w - 1) * n, (1 - np.sqrt(2) * w + w * w) * n); self.state = [np.zeros(2), np.zeros(2)]
    def down(self, x, name, curve):
        n = self.step; k = len(x) // n; p = (x[:k * n].reshape(k, n) ** 2).mean(1); e = np.sqrt(np.convolve(np.pad(p, 2, "edge"), np.ones(5) / 5, "valid")); loud = self.loud[name] = max(self.loud.get(name, 1e-4), np.percentile(e, 92))
        d = np.interp(20 * np.log10(e / loud + 1e-6), *curve)
        # Opened a little before a word, closed a little after it: the loudest of 15 ms around counts.
        d = np.lib.stride_tricks.sliding_window_view(np.pad(d, 1, "edge"), 3).max(1); d = np.convolve(np.pad(d, 1, "edge"), np.ones(3) / 3, "valid")
        return 10 ** (np.interp(np.arange(len(x)), (np.arange(k) + .5) * n, d) / 20)
    def __call__(self, x):
        for i in (0, 1): x, self.state[i] = lfilter(self.b, self.a, x, zi=self.state[i])
        if len(x) < self.step * 16: return x.astype(np.float32)
        hum = sosfiltfilt(self.band, x); x = x - hum * (1 - self.down(hum, "hum", HUM))
        return (x * self.down(x, "all", ALL)).astype(np.float32)
