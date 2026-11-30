"""
Готовит мяуканья для приложения из записей, которые скачал fetch.py.

Из каждой записи вырезает отдельные «мяу», отбрасывает шум и слишком тихое, меряет
высоту голоса, выравнивает громкость и сохраняет лучшие в apps/desktop/public/sound/meows
вместе с meows.json (высота, длительность, вид) и CREDITS.md (откуда и под какой лицензией).

    python tools/meows/prepare.py [--count 12] [--sheet meows.png]

Нужны ffmpeg и numpy (а для --sheet ещё Pillow).
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "assets/source/meows"
OUT = ROOT / "apps/desktop/public/sound/meows"

RATE = 32_000
FRAME = 0.01  # шаг огибающей, с
GAP = 0.12  # тишина длиннее этого разделяет два «мяу»
MIN_LEN, MAX_LEN = 0.18, 2.0
SHORT = 0.42  # короче — «мр?», длиннее — полное «мяу»
PITCH_MIN, PITCH_MAX = 250.0, 2000.0
TARGET_RMS = 10 ** (-17 / 20)
PEAK = 10 ** (-1 / 20)
PER_SOURCE = 3
# Мурчание и прочие звуки в мяуканья не берём.
NOT_MEOW = re.compile(r"purr|schnurr|gurr|ronron|eating|snor", re.I)


@dataclass(eq=False)
class Piece:
    source: dict
    audio: np.ndarray
    pitch: float
    voiced: float
    loudness: float

    @property
    def duration(self) -> float:
        return len(self.audio) / RATE


def decode(path: Path) -> np.ndarray:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


def envelope(x: np.ndarray) -> np.ndarray:
    hop = int(RATE * FRAME)
    n = len(x) // hop
    frames = x[: n * hop].reshape(n, hop)
    return np.sqrt((frames**2).mean(axis=1) + 1e-12)


def segments(x: np.ndarray) -> list[tuple[int, int]]:
    """Куски громче фона: порог между уровнем шума и самым громким местом."""
    env = envelope(x)
    if len(env) == 0:
        return []
    db = 20 * np.log10(env)
    top = db.max()
    # Если запись — сплошное мяуканье без пауз, «фоном» считаем всё, что на 30 дБ тише.
    floor = min(float(np.percentile(db, 10)), top - 30)
    loud = db > max(floor + 10, top - 28)
    hop = int(RATE * FRAME)
    gap = int(GAP / FRAME)
    out, start, quiet = [], None, 0
    for i, on in enumerate(loud):
        if on:
            if start is None:
                start = i
            quiet = 0
        elif start is not None:
            quiet += 1
            if quiet > gap:
                out.append((start * hop, (i - quiet + 1) * hop))
                start, quiet = None, 0
    if start is not None:
        out.append((start * hop, len(x)))
    # Немного запаса по краям, чтобы не срезать начало «м» и хвост «у».
    pad = int(0.03 * RATE)
    return [(max(0, a - pad), min(len(x), b + pad)) for a, b in out]


def trim(audio: np.ndarray) -> np.ndarray:
    """Срезает тихие края куска (шум до и после голоса), оставив немного запаса."""
    env = 20 * np.log10(envelope(audio))
    if len(env) == 0:
        return audio
    loud = np.nonzero(env > env.max() - 22)[0]
    hop = int(RATE * FRAME)
    pad = int(0.03 * RATE)
    start = max(0, loud[0] * hop - pad)
    end = min(len(audio), (loud[-1] + 1) * hop + pad)
    # Хвост режем по последнему кадру, где ещё слышен голос (а не шум или щелчок).
    size = 1024
    voice, _ = analyse(audio[start:end])
    for i in range(end - size, start, -hop):
        f = audio[i : i + size]
        loud_enough = 20 * np.log10(np.sqrt((f**2).mean()) + 1e-9) > env.max() - 30
        pitch, clarity = frame_pitch(f)
        if loud_enough and clarity > 0.5 and voice and abs(np.log2(pitch / voice)) < 0.5:
            end = min(end, i + size + pad)
            break
    return audio[start:end]


def frame_pitch(frame: np.ndarray) -> tuple[float, float]:
    """Высота и «звонкость» (0..1) кадра по автокорреляции."""
    frame = frame - frame.mean()
    if not frame.any():
        return 0.0, 0.0
    spec = np.fft.rfft(frame * np.hanning(len(frame)), n=2 * len(frame))
    ac = np.fft.irfft(np.abs(spec) ** 2)[: len(frame)]
    if ac[0] <= 0:
        return 0.0, 0.0
    ac /= ac[0]
    lo, hi = int(RATE / PITCH_MAX), int(RATE / PITCH_MIN)
    lag = lo + int(np.argmax(ac[lo:hi]))
    return RATE / lag, float(ac[lag])


def analyse(audio: np.ndarray) -> tuple[float, float]:
    size, hop = 1024, 320
    pitches, voiced, total = [], 0, 0
    for i in range(0, len(audio) - size, hop):
        f = audio[i : i + size]
        if np.sqrt((f**2).mean()) < 0.01:
            continue
        total += 1
        p, clarity = frame_pitch(f)
        if clarity > 0.5:
            voiced += 1
            pitches.append(p)
    if not pitches:
        return 0.0, 0.0
    return float(np.median(pitches)), voiced / max(1, total)


def finish(audio: np.ndarray) -> tuple[np.ndarray, float]:
    rms = float(np.sqrt((audio**2).mean()))
    gain = TARGET_RMS / max(rms, 1e-6)
    gain = min(gain, PEAK / max(float(np.abs(audio).max()), 1e-6))
    out = audio * gain
    fade_in, fade_out = int(0.005 * RATE), int(0.04 * RATE)
    out[:fade_in] *= np.linspace(0, 1, fade_in)
    out[-fade_out:] *= np.linspace(1, 0, fade_out)
    return out, 20 * np.log10(max(rms, 1e-6))


def pieces(manifest: list[dict]) -> list[Piece]:
    found = []
    for item in manifest:
        if not item.get("file") or NOT_MEOW.search(item["title"]):
            continue
        try:
            x = decode(SOURCE / "files" / item["file"])
        except subprocess.CalledProcessError:
            print(f"не читается: {item['file']}")
            continue
        for a, b in segments(x):
            audio = trim(x[a:b])
            if not MIN_LEN <= len(audio) / RATE <= MAX_LEN:
                continue
            pitch, voiced = analyse(audio)
            if not PITCH_MIN * 1.05 < pitch < PITCH_MAX * 0.9 or voiced < 0.6:
                continue
            audio, loudness = finish(audio)
            found.append(Piece(item, audio, pitch, voiced, loudness))
        print(f"{item['file']}: {item['title']}")
    return found


def choose(found: list[Piece], count: int) -> list[Piece]:
    """Самые «звонкие»: поровну коротких и длинных, не больше PER_SOURCE с одной записи."""
    found = sorted(found, key=lambda p: -p.voiced)
    per: dict[str, int] = {}

    def take(pool: list[Piece], n: int, chosen: list[Piece]) -> None:
        for p in pool:
            if len(chosen) >= n:
                return
            key = p.source["file"] + ("-short" if p.duration < SHORT else "")
            if p in chosen or per.get(key, 0) >= PER_SOURCE:
                continue
            chosen.append(p)
            per[key] = per.get(key, 0) + 1

    # Коротких «мр?» среди записей мало: делаем их из начала полных «мяу».
    if sum(p.duration < SHORT for p in found) < count // 3:
        for p in [p for p in found if p.duration >= SHORT][: count // 3]:
            n = int(0.3 * RATE)
            audio = p.audio[:n].copy()
            fade = int(0.08 * RATE)
            audio[-fade:] *= np.linspace(1, 0, fade)
            found.append(Piece(p.source, audio, p.pitch, p.voiced, p.loudness))

    chosen: list[Piece] = []
    take([p for p in found if p.duration < SHORT], count // 3, chosen)
    take([p for p in found if p.duration >= SHORT], count, chosen)
    take(found, count, chosen)
    return chosen


def write_wav(path: Path, audio: np.ndarray) -> None:
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.tobytes())


def sheet(chosen: list[Piece], path: Path) -> None:
    """Спектрограммы выбранных мяуканий, чтобы глазами проверить, что это голос, а не шум."""
    from PIL import Image, ImageDraw

    rows = []
    for p in chosen:
        size, hop = 512, 128
        frames = [p.audio[i : i + size] * np.hanning(size) for i in range(0, len(p.audio) - size, hop)]
        spec = np.abs(np.fft.rfft(np.array(frames), axis=1))[:, : size // 4].T[::-1]
        db = 20 * np.log10(spec + 1e-6)
        img = np.clip((db - db.max() + 60) / 60 * 255, 0, 255).astype(np.uint8)
        im = Image.fromarray(img).resize((400, 128))
        canvas = Image.new("L", (560, 128), 0)
        canvas.paste(im, (160, 0))
        d = ImageDraw.Draw(canvas)
        d.text((4, 4), f"{p.pitch:.0f} Hz", fill=255)
        d.text((4, 20), f"{p.duration:.2f} s", fill=255)
        d.text((4, 36), f"voiced {p.voiced:.2f}", fill=255)
        d.text((4, 52), p.source["file"], fill=255)
        rows.append(canvas)
    out = Image.new("L", (560, 132 * len(rows)), 40)
    for i, r in enumerate(rows):
        out.paste(r, (0, i * 132))
    out.save(path)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=12)
    ap.add_argument("--sheet", type=Path)
    args = ap.parse_args()

    manifest = json.loads((SOURCE / "manifest.json").read_text())
    found = pieces(manifest)
    print(f"всего подходящих кусков: {len(found)}")
    chosen = choose(found, args.count)

    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.wav"):
        old.unlink()
    entries, credits = [], {}
    for i, p in enumerate(sorted(chosen, key=lambda p: p.duration)):
        name = f"meow-{i + 1:02d}.wav"
        write_wav(OUT / name, p.audio)
        entries.append(
            {
                "file": name,
                "pitch": round(p.pitch),
                "duration": round(p.duration, 3),
                "kind": "short" if p.duration < SHORT else "long",
            }
        )
        credits.setdefault(p.source["title"], (p.source, []))[1].append(name)
    (OUT / "meows.json").write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n")

    lines = [
        "# Записи мяуканий",
        "",
        "Взяты с Wikimedia Commons, все под CC0 или в общественном достоянии.",
        "Нарезаны и выровнены по громкости скриптом tools/meows/prepare.py.",
        "",
    ]
    for title, (src, files) in credits.items():
        author = src.get("artist") or "неизвестен"
        lines.append(f"- {', '.join(files)}: [{title}]({src['page']}), {src['license']}, автор: {author}")
    (OUT / "CREDITS.md").write_text("\n".join(lines) + "\n")

    for e in entries:
        print(f"  {e['file']}: {e['pitch']} Гц, {e['duration']} с, {e['kind']}")
    if args.sheet:
        sheet(sorted(chosen, key=lambda p: p.duration), args.sheet)


if __name__ == "__main__":
    main()
