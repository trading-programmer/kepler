"""Speech faster or slower at the same pitch (WSOLA): each window is taken from where it fits the one before it best."""
import numpy as np

def slower(x, rate, pace):
    n = int(rate * .045) // 2 * 2; hop, seek = n // 2, int(rate * .008); window = np.hanning(n + 1)[:n].astype(np.float32)
    if len(x) < 4 * n: return x
    fit = lambda area, wanted: int(np.argmax(np.correlate(area, wanted, "valid") / np.sqrt(np.convolve(area ** 2, np.ones(len(wanted)), "valid") + 1e-6)))
    tail = x[-n:]; end = int(len(x) / pace) - n; out = np.zeros(end + 4 * n, np.float32); x = np.concatenate([np.zeros(seek, np.float32), x, np.zeros(2 * n + 2 * seek, np.float32)])
    at, k = seek, 1; out[:n] = x[at:at + n]; out[hop:n] *= window[hop:]
    while k * hop < end + hop + seek:
        want = seek + int(k * hop * pace); at = want - seek + fit(x[want - seek:want + seek + n], x[at + hop:at + hop + n])
        out[k * hop:k * hop + n] += x[at:at + n] * window; k += 1
    # It ends with its last sample, not in silence: the next piece goes on right there, in the middle of a word perhaps.
    end += fit(out[end - seek:end + seek + hop], tail[:hop]) - seek; ramp = np.linspace(0, 1, hop, dtype=np.float32)
    out[end:end + hop] = out[end:end + hop] * (1 - ramp) + tail[:hop] * ramp; out[end + hop:end + n] = tail[hop:]
    return out[:end + n]
