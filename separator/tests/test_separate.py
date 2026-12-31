"""הבדיקות משתמשות במודל מדומה, כדי לרוץ מהר ובלי הורדות. הרצה: uv run pytest"""

import json
import sys
import zipfile
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import drive
import separate as app
from audio import SAMPLE_RATE, split
from tempo import RATE, detect_tempo


def beat(bpm: float, seconds: float, rate: int = SAMPLE_RATE) -> np.ndarray:
    rng = np.random.default_rng(1)
    out = np.zeros(int(seconds * rate))
    n = int(0.12 * rate)
    shape = np.exp(-np.arange(n) / rate * 35) * 0.5
    for t in np.arange(0, seconds - 0.2, 60 / bpm):
        i = round(t * rate)
        out[i : i + n] += shape * rng.uniform(-1, 1, n)
    return out


def song(path: Path, bpm: float = 100, seconds: float = 12) -> None:
    tone = 0.2 * np.sin(2 * np.pi * 220 * np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE)
    sf.write(path, np.stack([beat(bpm, seconds) + tone, tone], axis=1), SAMPLE_RATE)


@pytest.fixture
def runner(tmp_path):
    (tmp_path / "input").mkdir()
    (tmp_path / "output").mkdir()
    calls = []

    def fake(mix):
        calls.append(len(mix))
        return mix * np.array([0.7, 0.1])

    r = app.Runner(tmp_path / "input", tmp_path / "output", lambda: fake, "fake")
    r.calls = calls
    return r


def test_song_with_hebrew_name(runner):
    name = "בר צברי - פוקר (גרסה 2) & עוד!"
    song(runner.source / f"{name}.wav")
    assert runner.scan(settled=True) == 1
    folder = runner.output / name
    with zipfile.ZipFile(folder / f"{name}.zip") as z:
        assert sorted(z.namelist()) == ["drums.flac", "rest.flac", "song.json"]
        assert z.testzip() is None
        info = json.loads(z.read("song.json"))
    assert info["name"] == name
    assert abs(info["bpm"] - 100) <= 0.2
    assert info["length"] == 12 * SAMPLE_RATE
    drums, rate = sf.read(folder / "drums.flac", dtype="int16")
    rest, _ = sf.read(folder / "rest.flac", dtype="int16")
    mix, _ = sf.read(runner.source / f"{name}.wav", dtype="int16")
    # אותו אורך, אותה נקודת התחלה, והסכום הוא המקור (עד עיגול יחיד בפענוח)
    assert rate == SAMPLE_RATE and len(drums) == len(rest) == info["length"]
    assert np.abs(drums.astype(int) + rest - mix).max() <= 2


def test_done_songs_are_skipped_even_after_restart(runner):
    song(runner.source / "a.wav")
    assert runner.scan(settled=True) == 1
    again = app.Runner(runner.source, runner.output, runner._load, "fake")
    assert again.scan(settled=True) == 0
    assert len(runner.calls) == 1


def test_changed_song_is_processed_again(runner):
    song(runner.source / "a.wav", 100)
    runner.scan(settled=True)
    song(runner.source / "a.wav", 130)
    assert runner.scan(settled=True) == 1
    assert abs(app.read_info(runner.output / "a")["bpm"] - 130) <= 0.2


def test_broken_file_does_not_stop_the_rest(runner):
    (runner.source / "a פגום.mp3").write_bytes(b"not audio" * 500)
    (runner.source / "b ריק.wav").write_bytes(b"")
    (runner.source / "notes.txt").write_text("x")
    song(runner.source / "c.wav")
    assert runner.scan(settled=True) == 1
    assert set(runner.failed) == {"a פגום.mp3", "b ריק.wav"}
    assert [p.name for p in runner.output.iterdir()] == ["c"]
    assert runner.scan(settled=True) == 0  # לא מנסה שוב ושוב קובץ פגום


def test_same_name_different_songs_are_kept_apart(runner):
    song(runner.source / "a.wav", 100)
    song(runner.source / "a.flac", 130)
    assert runner.scan(settled=True) == 2
    assert {app.read_info(p)["source"]["name"] for p in runner.output.iterdir()} == {"a.wav", "a.flac"}
    assert app.Runner(runner.source, runner.output, runner._load, "fake").scan(settled=True) == 0


def test_file_still_being_copied_waits(runner):
    song(runner.source / "a.wav", seconds=6)
    assert runner.scan() == 0
    song(runner.source / "a.wav", seconds=8)
    assert runner.scan() == 0
    assert runner.scan() == 1


def test_split_is_exact_even_when_the_model_overshoots():
    rng = np.random.default_rng(0)
    mix = rng.integers(-32768, 32768, (50000, 2)).astype(np.int16)
    drums, rest = split(mix, rng.normal(0, 40000, (50000, 2)))
    assert np.array_equal(drums.astype(int) + rest, mix)


@pytest.mark.parametrize("bpm", [70, 90, 120, 127.4, 140, 174])
def test_tempo(bpm):
    result = detect_tempo(beat(bpm, 40, RATE))
    assert abs(result.bpm - bpm) <= 0.2
    beats = np.array(result.beats)
    assert np.abs(beats - np.round(beats * bpm / 60) * 60 / bpm).max() < 0.006


def test_silence_has_no_tempo():
    assert detect_tempo(np.zeros(RATE * 20)).confidence == 0


def test_model_loads_without_ffmpeg_installed(tmp_path, monkeypatch):
    """ב-Windows אין בדרך כלל FFmpeg, והספרייה נכשלת בלעדיו אם לא עוקפים את הבדיקה שלה."""
    separator = pytest.importorskip("audio_separator.separator")
    from model import DrumModel

    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)  # הספרייה מוותרת על הבדיקה כשהיא מזהה pytest
    monkeypatch.setattr(separator.Separator, "load_model", lambda self, name: None)
    assert DrumModel("best", tmp_path / "models")._separator.use_soundfile


def test_finished_songs_reach_google_drive_once(runner, tmp_path):
    home = tmp_path / "G"
    (home / "האחסון שלי").mkdir(parents=True)
    song(runner.source / "ראשון.wav")
    runner._drive_setting = tmp_path / drive.SETTING
    runner.scan(settled=True)
    assert not list(home.rglob("*.zip")), "שום דבר לא נשלח לפני חיבור"

    root = drive.find_drive([tmp_path / "missing", home])
    folder = drive.connect(runner._drive_setting, root)
    runner.scan(settled=True)
    copied = folder / "ראשון.zip"
    assert copied.read_bytes() == (runner.output / "ראשון" / "ראשון.zip").read_bytes()

    copied.unlink()
    song(runner.source / "שני.wav", bpm=90)
    runner.scan(settled=True)
    assert [p.name for p in folder.iterdir()] == ["שני.zip"], "שיר שנמחק מ-Drive לא חוזר"


def test_song_survives_when_drive_is_closed(runner, tmp_path, capsys):
    runner._drive_setting = tmp_path / drive.SETTING
    folder = drive.connect(runner._drive_setting, tmp_path)
    folder.rmdir()
    song(runner.source / "שיר.wav")
    assert runner.scan(settled=True) == 1
    runner.scan(settled=True)
    assert not runner.failed
    assert capsys.readouterr().out.count("will keep trying") == 1
    folder.mkdir()
    runner.scan(settled=True)
    assert (folder / "שיר.zip").is_file()
