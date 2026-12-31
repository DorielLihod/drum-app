"""עטיפה דקה סביב audio-separator. נטענת רק כשיש שיר לעבד, כי הטעינה איטית."""

import logging
import tempfile
import warnings
from pathlib import Path

import numpy as np
import soundfile as sf

from audio import SAMPLE_RATE, AudioError

MODELS = {
    "best": "BS-Roformer-SW.ckpt",  # האיכותי יותר בבדיקות שלנו
    "fast": "htdemucs_ft.yaml",  # Demucs v4
}


class DrumModel:
    def __init__(self, name: str, folder: Path):
        import torch

        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="Couldn't find ffmpeg")  # אזהרה של pydub, שלא בשימוש כאן
            from audio_separator.separator import Separator

        class NoFfmpegSeparator(Separator):
            """הספרייה דורשת FFmpeg מותקן, אבל כאן היא קוראת וכותבת WAV דרך soundfile ולא צריכה אותו."""

            def check_ffmpeg_installed(self):
                pass

        self.name = MODELS[name]
        self.device = torch.cuda.get_device_name(0) if torch.cuda.is_available() else None
        self._work = tempfile.TemporaryDirectory(prefix="drums-")
        folder.mkdir(parents=True, exist_ok=True)
        self._separator = NoFfmpegSeparator(
            log_level=logging.ERROR, model_file_dir=str(folder), output_dir=self._work.name, output_format="WAV",
            output_single_stem="Drums", normalization_threshold=1.0, use_soundfile=True, use_autocast=self.device is not None,
        )
        self._separator.load_model(self.name)

    def drums(self, mix: np.ndarray) -> np.ndarray:
        """מקבל int16 סטריאו ומחזיר את התופים כ-float באותו סולם ובאותו אורך."""
        source = Path(self._work.name) / "mix.wav"
        # חצי עוצמה ו-24 ביט: כך הספרייה לא מנרמלת ולא חותכת שיאים
        sf.write(source, mix.astype(np.float64) / 65536, SAMPLE_RATE, subtype="PCM_24")
        try:
            files = [Path(self._work.name) / Path(f).name for f in self._separator.separate(str(source))]
            stem = next((f for f in files if "(drums)" in f.name.lower()), None)
            if stem is None:
                raise AudioError("the model returned no drums track")
            out, rate = sf.read(stem, dtype="float64", always_2d=True)
        finally:
            for f in Path(self._work.name).iterdir():
                f.unlink(missing_ok=True)
        if rate != SAMPLE_RATE or abs(len(out) - len(mix)) > SAMPLE_RATE // 10:
            raise AudioError("the model returned a track of unexpected length")
        full = np.zeros((len(mix), 2))
        n = min(len(out), len(mix))
        full[:n] = out[:n] * 65536
        return full
