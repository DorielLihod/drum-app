"""העתקת קובצי ה-ZIP המוכנים לתיקייה פרטית ב-Google Drive, דרך תוכנת Google Drive למחשב.

פועל רק אחרי שהמשתמש חיבר אותו ב-drive.bat. הסקריפט רק מעתיק קובץ, וההעלאה היא של התוכנה של Google.
"""

import os
import shutil
import string
from pathlib import Path

FOLDER = "Drum App"
ROOT_NAMES = ("My Drive", "האחסון שלי")
SETTING = "drive-folder.txt"
MARK = ".in-drive"


def _volume_label(root: str) -> str:
    import ctypes

    name = ctypes.create_unicode_buffer(261)
    ok = ctypes.windll.kernel32.GetVolumeInformationW(root, name, 261, None, None, None, None, 0)
    return name.value if ok else ""


def find_drive(bases: list[Path] | None = None) -> Path | None:
    """מחפש את "האחסון שלי" של Google Drive: כונן וירטואלי, או תיקייה בתיקיית המשתמש."""
    if bases is None:
        bases = []
        if os.name == "nt":
            letters = [f"{c}:\\" for c in string.ascii_uppercase[2:] if os.path.exists(f"{c}:\\")]
            # הכונן ש-Google יוצרת נקרא Google Drive, והוא קודם לתיקייה אקראית באותו שם
            letters.sort(key=lambda r: not _volume_label(r).startswith("Google Drive"))
            bases = [Path(r) for r in letters]
        bases.append(Path.home())
    for base in bases:
        for name in ROOT_NAMES:
            if (base / name).is_dir():
                return base / name
    return None


def connect(setting: Path, root: Path) -> Path:
    folder = root if root.name == FOLDER else root / FOLDER
    folder.mkdir(exist_ok=True)
    setting.write_text(str(folder), "utf-8")
    return folder


def connected(setting: Path) -> Path | None:
    try:
        return Path(setting.read_text("utf-8").strip())
    except OSError:
        return None


def send(archive: Path, folder: Path) -> bool:
    """מעתיק ZIP פעם אחת. שיר שנמחק אחר כך מ-Drive לא חוזר לשם."""
    mark = archive.parent / MARK
    if mark.is_file():
        return False
    if not folder.is_dir():
        raise FileNotFoundError(f"the Google Drive folder was not found: {folder}")
    shutil.copyfile(archive, folder / archive.name)
    mark.touch()
    return True


def send_all(output: Path, folder: Path) -> int:
    """שולח את כל השירים שעוד לא נשלחו, למשל כאלה שהוכנו כש-Drive היה סגור"""
    return sum(send(z, folder) for z in sorted(output.glob("*/*.zip")) if not z.parent.name.startswith("."))
