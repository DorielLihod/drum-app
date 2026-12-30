"""זיהוי BPM ומיקום פעמות. אותו אלגוריתם כמו app/src/dsp/tempo.ts, ושינוי באחד צריך להיעשות גם בשני."""

from dataclasses import dataclass

import numpy as np

RATE = 22050
N = 1024
HOP = 256
ENV_RATE = RATE / HOP
METRE = ((0.25, 0.3), (0.5, 0.5), (1, 1), (2, 1), (4, 1.5), (8, 1))
EDGES = (1, 5, 10, 20, 40, 90, 200, N // 2)
ONSET_BIAS = 0.0065


@dataclass
class Tempo:
    bpm: float
    confidence: float
    beats: list[float]


def onset_envelope(mono: np.ndarray) -> np.ndarray:
    window = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N) / N)
    frames = max(1, -(-len(mono) // HOP))
    padded = np.concatenate([np.zeros(N // 2), mono, np.zeros(N + HOP)])
    env = np.zeros(frames)
    previous = None
    for start in range(0, frames, 2048):
        index = np.arange(start, min(frames, start + 2048))
        chunk = np.lib.stride_tricks.sliding_window_view(padded, N)[index * HOP]
        mag = np.log1p(10 * np.abs(np.fft.rfft(chunk * window, axis=1)[:, : N // 2]))
        before = np.vstack([mag[:1] if previous is None else previous, mag[:-1]])
        rise = np.maximum(0, mag - before)
        env[index] = sum(rise[:, a:b].mean(axis=1) for a, b in zip(EDGES, EDGES[1:]))
        previous = mag[-1:]
    return env


def _normalise(env: np.ndarray) -> np.ndarray:
    n = len(env)
    half = round(ENV_RATE / 2)
    total = np.concatenate([[0], np.cumsum(env)])
    i = np.arange(n)
    a, b = np.maximum(0, i - half), np.minimum(n, i + half + 1)
    out = np.maximum(0, env - (total[b] - total[a]) / (b - a))
    return out / (np.sqrt(np.mean(out**2)) or 1)


def _fit(x: np.ndarray, y: np.ndarray) -> tuple[float, float, float]:
    keep = np.ones(len(x), bool)
    slope = start = error = 0.0
    for _ in range(3):
        slope, start = np.polyfit(x[keep], y[keep], 1)
        off = np.abs(y - start - slope * x)
        error = float(np.sort(off)[len(off) // 2])
        better = off <= max(0.01, error * 2.5)
        if better.sum() < 4:
            break
        keep = better
    return float(start), float(slope), error


def _straighten(raw: np.ndarray, period: float) -> np.ndarray:
    if len(raw) < 8:
        return raw + ONSET_BIAS
    index = np.concatenate([[0], np.cumsum(np.maximum(1, np.round(np.diff(raw) / period)))])
    count = np.arange(int(index[-1]) + 1)
    start, slope, error = _fit(index, raw)
    if error < 0.03:
        return start + slope * count + ONSET_BIAS
    out = np.empty(len(count))
    for i in count:
        k = int(np.searchsorted(index, i))
        a = max(0, min(len(raw) - 17, k - 8))
        start, slope, _ = _fit(index[a : a + 17], raw[a : a + 17])
        out[i] = start + slope * i + ONSET_BIAS
    return out


def track_beats(envelope: np.ndarray, bpm: float) -> np.ndarray:
    env = _normalise(envelope)
    n = len(env)
    period = 60 * ENV_RATE / bpm
    pad = np.pad(env, 1)
    smooth = 0.25 * pad[:-2] + 0.5 * pad[1:-1] + 0.25 * pad[2:]
    lo, hi = max(1, round(period * 0.6)), round(period * 1.6)
    gaps = np.arange(lo, hi + 1)
    penalty = -100 * np.log(gaps / period) ** 2
    score = np.zeros(n)
    back = np.full(n, -1)
    for i in range(n):
        m = min(len(gaps), max(0, i - lo + 1))
        best = 0.0
        if m:
            options = score[i - gaps[:m]] + penalty[:m]
            j = int(np.argmax(options))
            if options[j] > 0:
                best = options[j]
                back[i] = i - gaps[j]
        score[i] = smooth[i] + best
    tail = max(0, n - int(np.ceil(period)))
    i = tail + int(np.argmax(score[tail:]))
    path = []
    while i >= 0:
        path.append(i)
        i = back[i]
    raw = []
    around = np.pad(smooth, 1)
    for i in reversed(path):
        a, b, c = around[i : i + 3]
        curve = a - 2 * b + c
        raw.append((i + (0.5 * (a - c) / curve if b >= a and b >= c and curve < 0 else 0)) / ENV_RATE)
    beats = _straighten(np.array(raw), 60 / bpm)
    step = (beats[-1] - beats[0]) / (len(beats) - 1) if len(beats) > 1 else 60 / bpm
    before = beats[0] - step * np.arange(int(max(0, beats[0]) // step), 0, -1)
    after = beats[-1] + step * np.arange(1, int(max(0, n / ENV_RATE - beats[-1]) // step) + 1)
    return np.concatenate([before, beats, after])


def _refine(env: np.ndarray, bpm: float) -> float:
    t = np.arange(len(env)) / (60 * ENV_RATE)
    active = env > 0
    t, weight = t[active], env[active]

    def score(b: float) -> float:
        return sum(abs(np.sum(weight * np.exp(-2j * np.pi * h * b * t))) for h in (1, 2, 4))

    best, span, step = bpm, bpm * 0.012, min(0.2, 5 / (len(env) / ENV_RATE))
    while step > 0.002:
        options = np.arange(best - span, best + span + step / 2, step)
        best = float(options[int(np.argmax([score(b) for b in options]))])
        span, step = step, step / 5
    return best


def detect_tempo(mono: np.ndarray) -> Tempo:
    """mono: אודיו חד-ערוצי בקצב RATE."""
    envelope = onset_envelope(mono)
    env = _normalise(envelope)
    n = len(env)
    x = env - env.mean()
    energy = float(np.sum(x**2))
    if n < ENV_RATE * 4 or energy < 1e-3 or envelope.max() < 1e-6:
        return Tempo(120.0, 0.0, [])
    max_lag = min(n - 1, int(np.ceil(8 * 60 * ENV_RATE / 55)) + 2)
    spectrum = np.fft.rfft(x, 2 * n)
    acf = np.fft.irfft(np.abs(spectrum) ** 2)[: max_lag + 1] / energy * n / (n - np.arange(max_lag + 1))
    acf[0] = 0

    def at(lag: float) -> float:
        i = int(np.floor(lag + 0.5))
        return max(0.0, *acf[max(1, i - 1) : i + 2], 0.0)

    candidates = np.arange(55, 210.01, 0.25)
    scores = []
    for b in candidates:
        lag = 60 * ENV_RATE / b
        used = [(k, w) for k, w in METRE if k * lag <= max_lag]
        comb = sum(w * at(k * lag) for k, w in used) / sum(w for _, w in used)
        scores.append(comb * np.exp(-0.5 * (np.log2(b / 125) / 0.9) ** 2))
    scores = np.array(scores)
    best = float(scores.max())
    bpm = float(candidates[int(scores.argmax())])

    lag = 60 * ENV_RATE / bpm
    if bpm >= 125 and (at(lag) + at(3 * lag)) / (at(2 * lag) + at(4 * lag) or 1) < 0.3:
        bpm /= 2
    elif bpm < 90 and at(lag) and abs(at(lag / 2) / at(lag) - 1) < 0.15 and at(lag / 4) < 0.15:
        bpm *= 2

    bpm = _refine(env, bpm)
    beats = track_beats(envelope, bpm)
    gaps = np.diff(beats)
    jitter = float(np.mean(np.abs(gaps - np.median(gaps))) / np.median(gaps)) if len(gaps) > 2 else 1.0
    if jitter > 0.001 and len(gaps) > 2:
        actual = 60 / float(np.polyfit(np.arange(len(beats)), beats, 1)[0])
        if abs(actual / bpm - 1) < 0.03:
            bpm = actual

    ratio = np.abs(np.log2(candidates / bpm))
    rivals = scores[(ratio > 0.08) & (np.abs(ratio - 1) > 0.08)]
    rival = float(rivals.max()) if len(rivals) else 0.0
    strength = min(1.0, at(60 * ENV_RATE / bpm) / 0.35)
    clarity = float(np.clip((best / (rival or 1e-6) - 1) / 0.35, 0, 1))
    steady = float(np.clip(1 - (jitter - 0.04) / 0.12, 0, 1))
    return Tempo(round(bpm, 1), strength * steady * (0.4 + 0.6 * clarity), [round(float(b), 4) for b in beats if b >= 0])
