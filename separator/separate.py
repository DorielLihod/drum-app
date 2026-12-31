"""עוקב אחרי input/ ומכין לכל שיר ZIP עם ערוץ תופים, שאר השיר ו-song.json.

    python separate.py            עיבוד כל השירים ואז המתנה לשירים חדשים
    python separate.py --once     עיבוד מה שיש ויציאה
    python separate.py --fast     מודל מהיר יותר ופחות מדויק
    python separate.py --connect-drive   חיבור חד-פעמי לתיקייה ב-Google Drive
"""

import argparse
import hashlib
import json
import re
import shutil
import sys
import time
import zipfile
from pathlib import Path
from typing import Callable

import numpy as np

import drive
from audio import SAMPLE_RATE, AudioError, decode, split, write_flac
from tempo import RATE, detect_tempo

# ההודעות באנגלית פשוטה בכוונה: חלון הפקודות של Windows עלול להציג עברית בסדר הפוך

HERE = Path(__file__).resolve().parent
FORMAT_VERSION = 1
EXTENSIONS = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac"}
STEMS = ("drums", "rest")

Separate = Callable[[np.ndarray], np.ndarray]


def fingerprint(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def read_info(folder: Path) -> dict | None:
    try:
        return json.loads((folder / "song.json").read_text("utf-8"))
    except (OSError, ValueError):
        return None


def target_for(song: Path, output: Path, digest: str) -> tuple[Path, bool]:
    """התיקייה של השיר, והאם הוא כבר מוכן. שני קבצים שונים באותו שם מקבלים תיקיות נפרדות."""
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", song.stem).strip(" .") or "שיר"
    for name in [base] + [f"{base} ({i})" for i in range(2, 100)]:
        folder = output / name
        info = read_info(folder)
        if info is None:
            return folder, False
        if info.get("source", {}).get("name") == song.name or info.get("source", {}).get("sha256") == digest:
            same = info["source"].get("sha256") == digest and info.get("formatVersion") == FORMAT_VERSION
            files = [folder / f"{s}.flac" for s in STEMS] + [folder / f"{folder.name}.zip"]
            return folder, same and all(f.is_file() for f in files)
    raise AudioError("too many songs with the same name")


def tempo_source(mix: np.ndarray, drums: np.ndarray) -> np.ndarray:
    """קצב מזהים מהתופים לבדם, אלא אם כמעט אין בשיר תופים."""
    loud = lambda x: float(np.sqrt(np.mean((x.astype(np.float64) / 32768) ** 2)))
    pick = drums if loud(drums) > 0.1 * loud(mix) else mix
    mono = pick.astype(np.float64).mean(axis=1) / 32768
    return mono[: len(mono) // 2 * 2].reshape(-1, 2).mean(axis=1)


def process(song: Path, output: Path, separate: Separate, model: str) -> Path | None:
    """מעבד שיר אחד. מחזיר את ה-ZIP, או None אם הוא כבר היה מוכן."""
    digest = fingerprint(song)
    folder, ready = target_for(song, output, digest)
    if ready:
        return None
    mix = decode(song)
    print(f"  {len(mix) / SAMPLE_RATE / 60:.1f} minutes long. Separating drums...", flush=True)
    drums, rest = split(mix, separate(mix))
    print("  Finding the tempo...", flush=True)
    assert RATE * 2 == SAMPLE_RATE
    tempo = detect_tempo(tempo_source(mix, drums))
    info = {
        "formatVersion": FORMAT_VERSION,
        "name": song.stem,
        "duration": round(len(mix) / SAMPLE_RATE, 3),
        "length": len(mix),
        "sampleRate": SAMPLE_RATE,
        "bpm": tempo.bpm,
        "confidence": round(tempo.confidence, 3),
        "beats": tempo.beats,
        "stems": {s: f"{s}.flac" for s in STEMS},
        "model": model,
        "source": {"name": song.name, "sha256": digest},
    }
    # הכול נכתב לתיקייה זמנית ומועבר בסוף, כדי שעצירה באמצע לא תשאיר שיר חצי מוכן
    work = output / f".{folder.name}.tmp"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        write_flac(work / "drums.flac", drums)
        write_flac(work / "rest.flac", rest)
        (work / "song.json").write_text(json.dumps(info, ensure_ascii=False, indent=1), "utf-8")
        archive = f"{folder.name}.zip"
        with zipfile.ZipFile(work / archive, "w", zipfile.ZIP_STORED) as z:
            for name in ("song.json", "drums.flac", "rest.flac"):
                z.write(work / name, name)
        if folder.exists():
            shutil.rmtree(folder)
        work.rename(folder)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print(f"  Ready: {tempo.bpm:g} BPM{'' if tempo.confidence >= 0.5 else ' (not sure, please check)'}", flush=True)
    return folder / archive


def songs_in(folder: Path) -> list[Path]:
    return sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in EXTENSIONS and not p.name.startswith("."))


def signature(path: Path) -> tuple[int, int]:
    s = path.stat()
    return s.st_size, s.st_mtime_ns


class Runner:
    def __init__(self, source: Path, output: Path, load: Callable[[], Separate], model: str, drive_setting: Path | None = None):
        self.source, self.output, self._load, self.model = source, output, load, model
        self._separate: Separate | None = None
        self._done: dict[Path, tuple[int, int]] = {}
        self._seen: dict[Path, tuple[int, int]] = {}
        self.failed: dict[str, str] = {}
        self._drive_setting = drive_setting
        self._drive_problem = ""

    def _run_model(self, mix: np.ndarray) -> np.ndarray:
        if self._separate is None:
            self._separate = self._load()
        return self._separate(mix)

    def to_drive(self) -> None:
        """כישלון כאן לא פוגע בשיר: הוא מוכן ב-output, ויישלח בסריקה הבאה."""
        folder = drive.connected(self._drive_setting) if self._drive_setting else None
        if folder is None:
            return
        try:
            sent = drive.send_all(self.output, folder)
            self._drive_problem = ""
            if sent:
                print(f"  Copied to Google Drive: {sent} song{'s' if sent > 1 else ''}", flush=True)
        except OSError as e:
            if str(e) != self._drive_problem:
                self._drive_problem = str(e)
                print(f"  Could not copy to Google Drive, will keep trying: {e}", flush=True)

    def scan(self, settled: bool = False) -> int:
        """סריקה אחת. קובץ שעדיין מועתק (הגודל משתנה) מחכה לסריקה הבאה."""
        count = 0
        for song in songs_in(self.source):
            try:
                now = signature(song)
            except OSError:
                continue
            if self._done.get(song) == now:
                continue
            if not settled and self._seen.get(song) != now:
                self._seen[song] = now
                continue
            print(f"\n{song.name}", flush=True)
            try:
                made = process(song, self.output, self._run_model, self.model)
                self.failed.pop(song.name, None)
                print(f"  {made}" if made else "  Already done, skipping", flush=True)
                count += made is not None
            except PermissionError:
                print("  The file is in use by another program, will try again", flush=True)
                continue
            except Exception as e:  # שיר אחד שנכשל לא עוצר את השאר
                text = str(e) if isinstance(e, AudioError) else f"{type(e).__name__}: {e}"
                self.failed[song.name] = text
                print(f"  FAILED: {text}", flush=True)
            self._done[song] = now
        self.to_drive()
        return count


def connect_drive(output: Path) -> int:
    root = drive.find_drive()
    if root is None:
        print("Google Drive was not found on this computer.\n"
              "Install it from https://www.google.com/drive/download/ , sign in, and run this again.\n"
              "If it is already installed, paste here the full path of your My Drive folder.")
        text = input("Path (or just Enter to stop): ").strip().strip('"')
        if not text:
            return 1
        root = Path(text)
        if not root.is_dir():
            print(f"There is no such folder: {root}")
            return 1
    folder = drive.connect(HERE / drive.SETTING, root)
    print(f"Connected. Finished songs will be copied to: {folder}")
    sent = drive.send_all(output, folder)
    print(f"Songs copied now: {sent}\nKeep this folder private: do not share it.")
    return 0


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="הפרדת תופים לשירים")
    parser.add_argument("--once", action="store_true", help="לעבד את מה שיש ולצאת")
    parser.add_argument("--fast", action="store_true", help="מודל מהיר יותר ופחות מדויק")
    parser.add_argument("--input", type=Path, default=HERE / "input")
    parser.add_argument("--output", type=Path, default=HERE / "output")
    parser.add_argument("--connect-drive", action="store_true", help="חיבור לתיקייה ב-Google Drive")
    args = parser.parse_args()
    args.input.mkdir(parents=True, exist_ok=True)
    args.output.mkdir(parents=True, exist_ok=True)

    if args.connect_drive:
        return connect_drive(args.output)

    from model import MODELS

    choice = "fast" if args.fast else "best"

    def load() -> Separate:
        from model import DrumModel

        print("  Loading the AI model (the first time it is downloaded, about 700 MB)...", flush=True)
        m = DrumModel(choice, HERE / "models")
        print(f"  Using graphics card: {m.device}" if m.device else "  No NVIDIA graphics card in use. Running on the processor, which is slow.", flush=True)
        return m.drums

    runner = Runner(args.input, args.output, load, MODELS[choice], HERE / drive.SETTING)
    print(f"Put songs here:   {args.input}\nResults go here:  {args.output}")
    if args.once:
        runner.scan(settled=True)
        if runner.failed:
            print("\nFailed songs:\n" + "\n".join(f"  {k}: {v}" for k, v in runner.failed.items()))
        return 1 if runner.failed else 0
    print("Waiting for songs. To stop, close this window.")
    try:
        while True:
            if runner.scan():
                print("\nWaiting for more songs...", flush=True)
            time.sleep(2)
    except KeyboardInterrupt:
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
