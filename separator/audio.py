"""קריאת אודיו וכתיבת ערוצים. שני הערוצים נכתבים כ-FLAC: דחיסה בלי אובדן ובלי היסט."""

import subprocess
from pathlib import Path

import imageio_ffmpeg
import numpy as np
import soundfile as sf

SAMPLE_RATE = 44100


class AudioError(Exception):
    """שגיאה עם הסבר שמוצג למשתמש"""


def decode(path: Path) -> np.ndarray:
    """מחזיר int16 סטריאו ב-44.1kHz בצורה (דגימות, 2)."""
    command = [imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-nostdin", "-i", str(path), "-map", "0:a:0",
               "-ac", "2", "-ar", str(SAMPLE_RATE), "-f", "f32le", "-"]
    done = subprocess.run(command, capture_output=True)
    pcm = np.frombuffer(done.stdout[: len(done.stdout) // 8 * 8], dtype="<f4").reshape(-1, 2)
    if len(pcm) < SAMPLE_RATE:
        detail = done.stderr.decode("utf-8", "replace").strip().splitlines()
        raise AudioError("the file is damaged, too short, or not a supported format" + (f" ({detail[-1][:150]})" if detail else ""))
    peak = max(1.0, float(np.abs(pcm).max()))
    return np.round(pcm / peak * 32767).astype(np.int16)


def split(mix: np.ndarray, drums: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """מחלק כך ש-drums + rest שווה בדיוק ל-mix בכל דגימה. drums הוא float בסולם של int16."""
    whole = mix.astype(np.int32)
    d = np.clip(np.round(drums), -32768, 32767).astype(np.int32)
    rest = np.clip(whole - d, -32768, 32767)
    return (whole - rest).astype(np.int16), rest.astype(np.int16)


def write_flac(path: Path, pcm: np.ndarray) -> None:
    sf.write(path, pcm, SAMPLE_RATE, format="FLAC", subtype="PCM_16")
