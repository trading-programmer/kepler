"""Speech faster or slower at the same pitch (WSOLA): each window is taken from where it fits the one before it best."""
import numpy as np

def slower(x, rate, pace):
    n = int(rate * .045) // 2 * 2; hop, seek = n // 2, int(rate * .008); window = np.hanning(n + 1)[:n].astype(np.float32)
    if len(x) < 4 * n: return x
    x = np.concatenate([np.zeros(seek, np.float32), x, np.zeros(n + 2 * seek, np.float32)]); out = np.zeros(int(len(x) / pace) + 2 * n, np.float32)
    at, k = seek, 1; out[:n] = x[at:at + n]; out[hop:n] *= window[hop:]
    while max((want := seek + int(k * hop * pace)) + seek, at + hop) + n < len(x):
        follows = x[at + hop:at + hop + n]; area = x[want - seek:want + seek + n]
        fit = np.correlate(area, follows, "valid") / np.sqrt(np.convolve(area ** 2, np.ones(n), "valid") + 1e-6)
        at = want - seek + int(np.argmax(fit)); out[k * hop:k * hop + n] += x[at:at + n] * window; k += 1
    return out[:k * hop + hop]
