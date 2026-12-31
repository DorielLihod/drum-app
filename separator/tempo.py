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
FINE = 2
MAX_BEND = 0.07
TURN_COST = 0.1
AWAY_COST = 0.02
STRAIGHT = 0.012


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


def _phase_path(smooth: np.ndarray, period: float) -> np.ndarray:
    """מיקום משוער לכל פעמה, בפריימים. ראו phasePath ב-tempo.ts"""
    n = len(smooth)
    states = int(np.floor(period * FINE + 0.5))
    count = int(np.ceil(n / period)) + 1
    reach = int(np.ceil(MAX_BEND * states))
    moves = np.arange(-reach, reach + 1)
    at = (np.arange(count)[:, None] + np.arange(states) / states) * period
    strength = np.where(at > n - 1, 0, np.minimum(4, np.interp(at, np.arange(n), smooth)))
    away = AWAY_COST * (100 * moves / states) ** 2
    source = (np.arange(states)[:, None] - moves) % states
    turns = np.arange(-2, 3)
    score = np.repeat(strength[0][:, None], len(moves), axis=1)
    back = np.zeros((count, states, len(moves)), np.int8)
    for k in range(1, count):
        wide = np.pad(score, ((0, 0), (2, 2)), constant_values=-np.inf)
        options = np.stack([wide[source, np.arange(len(moves)) + 2 + d] - TURN_COST * d * d for d in turns])
        choice = options.argmax(axis=0)
        back[k] = turns[choice]
        score = np.take_along_axis(options, choice[None], axis=0)[0] + strength[k][:, None] - away
    s, v = divmod(int(score.argmax()), len(moves))
    offset = s
    out = np.empty(count)
    for k in range(count - 1, -1, -1):
        out[k] = (k + offset / states) * period
        turn = int(back[k, s, v])
        offset -= int(moves[v])
        s = (s - int(moves[v])) % states
        v += turn
    return out


def _quantile(values: np.ndarray, q: float) -> float:
    return float(np.sort(values)[int(q * (len(values) - 1))])


def _curve(y: np.ndarray, weight: np.ndarray, stiffness: float, rounds: int = 8) -> np.ndarray:
    n = len(y)
    second = np.diff(np.eye(n), 2, axis=0)
    bend = stiffness * second.T @ second
    w = weight.copy()
    z = np.zeros(n)
    for _ in range(rounds):
        z = np.linalg.solve(np.diag(w + 1e-9) + bend, w * y)
        off = np.abs(y - z)
        w = weight / (1 + (off / max(0.006, 1.5 * _quantile(off[weight > 0], 0.5))) ** 2)
    return z


def _smooth_grid(found: np.ndarray, weight: np.ndarray, rough: np.ndarray) -> np.ndarray:
    x = np.arange(len(found))
    seen = weight > 0
    keep = seen.copy()
    slope = start = 0.0
    for _ in range(4):
        slope, start = np.polyfit(x[keep], found[keep], 1, w=np.sqrt(weight[keep]))
        off = np.where(seen, np.abs(found - start - slope * x), np.inf)
        better = off <= max(0.008, 2.5 * _quantile(off[seen], 0.5))
        if better.sum() < 4:
            break
        keep = better
    rest = np.where(seen, found - start - slope * x, 0)
    bend = _curve(rest, weight, 20000)
    if _quantile(np.abs(bend), 0.95) < STRAIGHT:
        bend = np.zeros(len(x))
    else:
        loose = _curve(rest, weight, 2000)
        if _quantile(np.abs(loose - bend), 0.9) > 0.008:
            bend = loose
        path = _curve(rough - start - slope * x, np.ones(len(x)), 300, 1)
        around = path + _curve(np.where(seen, rest - path, 0), weight, 500)
        if _quantile(np.abs(around - bend), 0.9) > 0.008:
            bend = around
    return start + slope * x + bend


def track_beats(envelope: np.ndarray, bpm: float) -> np.ndarray:
    env = _normalise(envelope)
    n = len(env)
    period = 60 * ENV_RATE / bpm
    if n < period * 2:
        return np.array([])
    pad = np.pad(env, 1)
    smooth = 0.25 * pad[:-2] + 0.5 * pad[1:-1] + 0.25 * pad[2:]
    rough = _phase_path(smooth, period)
    mean = (rough[-1] - rough[0]) / (len(rough) - 1) if len(rough) > 1 else period
    if abs(mean / period - 1) > 0.005:
        rough = _phase_path(smooth, mean)
    reach = int(np.floor(0.04 * ENV_RATE + 0.5))
    grid = rough / ENV_RATE
    for _ in range(2):
        found, weight = np.zeros(len(grid)), np.zeros(len(grid))
        for k, place in enumerate(grid):
            centre = int(np.floor(place * ENV_RATE + 0.5))
            a, b = max(1, centre - reach), min(n - 2, centre + reach) + 1
            if a >= b:
                continue
            i = a + int(smooth[a:b].argmax())
            left, peak, right = smooth[i - 1 : i + 2]
            curve = left - 2 * peak + right
            if peak >= 0.3 and peak >= left and peak >= right and curve < 0:
                found[k] = (i + 0.5 * (left - right) / curve) / ENV_RATE
                weight[k] = min(peak, 2)
        if (weight > 0).sum() < 8:
            break
        grid = _smooth_grid(found, weight, grid)
    beats = grid + ONSET_BIAS
    beats = beats[(beats >= 0) & (beats < n / ENV_RATE)]
    if len(beats) < 2:
        return beats
    step = beats[1] - beats[0]
    return np.concatenate([beats[0] - step * np.arange(int(beats[0] // step), 0, -1), beats])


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
    if len(gaps) > 2:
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
