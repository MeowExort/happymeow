#!/usr/bin/env python3
"""Нарезка роликов Хэппи в спрайт-листы.

Что делает:
  1. Скачивает ролики из clips.json в assets/source/<стиль>/<анимация>.mp4
     (если их там ещё нет).
  2. Вынимает кадры через ffmpeg (12 кадров в секунду).
  3. Убирает белый фон нейросетью (rembg). Просто вырезать белый цвет нельзя:
     у Хэппи белые грудка и лапки.
  4. Приводит кота к одному размеру во всех роликах стиля и ставит лапами
     в одну точку, чтобы при смене анимации он не прыгал.
  5. Складывает кадры в спрайт-листы WebP (256 и 512 пикселей по высоте кадра)
     и пишет рядом JSON с описанием (формат: packages/shared/src/sprites.ts).
  6. Делает preview.html, где все анимации крутятся на клетчатом фоне.

Запуск:
  python tools/sprites/sprites.py                 # все стили
  python tools/sprites/sprites.py --style chibi   # только один стиль
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import shutil
import statistics
import subprocess
import sys
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
CLIPS_FILE = Path(__file__).with_name("clips.json")
SOURCE_DIR = ROOT / "assets" / "source"
WORK_DIR = Path(__file__).with_name(".work")
OUT_DIR = ROOT / "apps" / "desktop" / "public" / "cat"

# Высота кадра в готовых спрайт-листах.
SIZES = (256, 512)
# Кадров в строке спрайт-листа.
COLUMNS = 10
# Размер, до которого уменьшаем кадры перед удалением фона (ролики 1440×1440).
WORK_SIZE = 768
# Пиксель считается частью кота, если его непрозрачность выше этого порога.
ALPHA_THRESHOLD = 40
# Запас вокруг кота в кадре, доля от размера.
PADDING = 0.04
WEBP_QUALITY = 88
# Модель для удаления фона: лучше всего держит рисованных персонажей.
MODEL = "isnet-anime"


@dataclass
class Clip:
    style: str
    name: str
    loop: bool
    start_pose: str
    url: str
    frames: list[Image.Image] = field(default_factory=list)
    # Для каждого кадра: во сколько раз увеличить и где у кота пол (в пикселях рабочего кадра).
    scales: list[float] = field(default_factory=list)
    floors: list[float] = field(default_factory=list)
    # Центр кадра по горизонтали: камера смотрит на кота, поэтому центр берём по кадру.
    anchor_x: float = 0.0

    @property
    def source(self) -> Path:
        return SOURCE_DIR / self.style / f"{self.name}.mp4"


def log(msg: str) -> None:
    print(msg, flush=True)


def load_clips(clips_file: Path, style: str | None) -> tuple[int, list[Clip]]:
    data = json.loads(clips_file.read_text(encoding="utf-8"))
    clips = [
        Clip(c["style"], c["name"], bool(c["loop"]), c["startPose"], c["url"])
        for c in data["clips"]
        if style is None or c["style"] == style
    ]
    return int(data["fps"]), clips


def download(clip: Clip) -> None:
    if clip.source.exists() and clip.source.stat().st_size > 0:
        return
    clip.source.parent.mkdir(parents=True, exist_ok=True)
    log(f"  скачиваю {clip.style}/{clip.name}")
    tmp = clip.source.with_suffix(".part")
    with urllib.request.urlopen(clip.url, timeout=120) as resp, tmp.open("wb") as out:
        shutil.copyfileobj(resp, out)
    tmp.rename(clip.source)


def extract_frames(clip: Clip, fps: int) -> list[Path]:
    out = WORK_DIR / "frames" / clip.style / clip.name
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    subprocess.run(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-i",
            str(clip.source),
            "-vf",
            f"fps={fps},scale={WORK_SIZE}:{WORK_SIZE}:flags=lanczos",
            str(out / "%03d.png"),
        ],
        check=True,
    )
    return sorted(out.glob("*.png"))


def source_stamp(clip: Clip) -> str:
    """Отпечаток ролика и настроек: если он не изменился, вырезанные кадры берём из кэша."""
    h = hashlib.sha256()
    with clip.source.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    h.update(f"{WORK_SIZE}:{MODEL}".encode())
    return h.hexdigest()


def remove_background(clip: Clip, paths: list[Path], session) -> list[Image.Image]:
    """Убирает фон. Результат кэшируется в .work/cut: удаление фона — самый долгий шаг."""
    from rembg import remove

    cache = WORK_DIR / "cut" / clip.style / clip.name
    stamp_file = cache / "stamp.txt"
    stamp = source_stamp(clip)
    if stamp_file.exists() and stamp_file.read_text() == stamp:
        cached = sorted(cache.glob("*.png"))
        if len(cached) == len(paths):
            return [Image.open(p).convert("RGBA") for p in cached]
    if cache.exists():
        shutil.rmtree(cache)
    cache.mkdir(parents=True)
    result = []
    for i, p in enumerate(paths):
        img = Image.open(p).convert("RGB")
        cut = clean_alpha(remove(img, session=session, post_process_mask=True))
        cut.save(cache / f"{i:03d}.png")
        result.append(cut)
    stamp_file.write_text(stamp)
    return result


def clean_alpha(img: Image.Image) -> Image.Image:
    """Убирает полупрозрачную дымку от фона и белую кайму по краю."""
    arr = np.array(img.convert("RGBA"), dtype=np.float32)
    a = arr[..., 3] / 255.0
    a = np.clip((a - 0.08) / 0.92, 0.0, 1.0)
    # Белый фон, просочившийся в полупрозрачный край, делаем прозрачнее.
    edge = (a > 0) & (a < 0.9)
    whiteness = arr[..., :3].min(axis=2) / 255.0
    a = np.where(edge & (whiteness > 0.92), a * 0.5, a)
    arr[..., 3] = a * 255.0
    return Image.fromarray(arr.astype(np.uint8), "RGBA")


def bbox(img: Image.Image) -> tuple[int, int, int, int] | None:
    alpha = np.array(img.getchannel("A"))
    ys, xs = np.nonzero(alpha > ALPHA_THRESHOLD)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


# Поза, в которой кот заканчивает каждый ролик (начальная записана в clips.json).
END_POSE: dict[str, str | None] = {
    "idle": "sit",
    "groom": "sit",
    # Потягивание заканчивается в позе «кланяется», дальше оно играется задом наперёд.
    "stretch": None,
    "jump": "sit",
    "get_up": "walk",
    "lie_down": "loaf",
    "fall_asleep": "sleep",
    "sleep": "sleep",
    "wake_up": "sit",
    "walk": "walk",
    "zoomies": "run",
}
# Каким должен быть кот в каждой позе: корень из площади силуэта относительно сидящего.
# Ролики сгенерированы с разным приближением, поэтому размер задаём сами, а не берём из ролика.
# Числа выше площади настоящего силуэта: иначе голова на ходу и лёжа заметно меньше, чем сидя.
POSE_SIZE = {"sit": 1.0, "loaf": 0.96, "sleep": 0.97, "walk": 1.06, "run": 0.97}
# Сколько кадров с начала и с конца ролика усредняем при замере.
EDGE_FRAMES = 3


def silhouette_size(img: Image.Image) -> float:
    """Корень из площади кота: почти не зависит от того, как он повернулся."""
    return math.sqrt(int((np.array(img.getchannel("A")) > 128).sum()))


def measure(clips: list[Clip]) -> None:
    """Считает для каждого кадра масштаб и пол так, чтобы кот был одного размера везде.

    В начале и в конце ролика кот приводится к размеру своей позы, а между ними масштаб
    меняется плавно: так убирается и разный размер роликов, и «наезд камеры» внутри ролика.
    """
    edges: dict[str, tuple[float, float, float, float]] = {}
    sit_sizes: list[float] = []
    for clip in clips:
        boxes = [bbox(f) for f in clip.frames]
        if not any(boxes):
            raise RuntimeError(f"{clip.style}/{clip.name}: кот не найден ни в одном кадре")
        sizes = [silhouette_size(f) for f in clip.frames]
        bottoms = [b[3] if b else math.nan for b in boxes]
        head, tail = slice(0, EDGE_FRAMES), slice(-EDGE_FRAMES, None)
        size0, size1 = statistics.median(sizes[head]), statistics.median(sizes[tail])
        floor0 = float(np.nanmedian(bottoms[head]))
        floor1 = float(np.nanmedian(bottoms[tail]))
        edges[clip.name] = (size0, size1, floor0, floor1)
        if clip.start_pose == "sit":
            sit_sizes.append(size0)
        if END_POSE.get(clip.name) == "sit":
            sit_sizes.append(size1)
    if not sit_sizes:
        raise RuntimeError("нет ни одного ролика с сидящим котом: не с чем сравнивать размер")
    sit = statistics.median(sit_sizes)

    for clip in clips:
        size0, size1, floor0, floor1 = edges[clip.name]
        end_pose = END_POSE.get(clip.name, clip.start_pose)
        s0 = sit * POSE_SIZE[clip.start_pose] / size0
        # Если конечная поза особая, размер не с чем сравнить: держим масштаб начала.
        s1 = sit * POSE_SIZE[end_pose] / size1 if end_pose else s0
        if clip.loop:
            # Зацикленный ролик должен стыковаться сам с собой.
            s0 = s1 = (s0 + s1) / 2
        n = len(clip.frames)
        ts = [i / (n - 1) if n > 1 else 0.0 for i in range(n)]
        clip.scales = [s0 + (s1 - s0) * t for t in ts]
        clip.floors = [floor0 + (floor1 - floor0) * t for t in ts]
        clip.anchor_x = WORK_SIZE / 2
        log(f"  {clip.style}/{clip.name}: масштаб ×{s0:.2f} → ×{s1:.2f}")


def cell_extents(clips: list[Clip]) -> tuple[float, float, float]:
    """Половина ширины, высота над полом и запас под полом общего кадра стиля."""
    half_w = up = down = 0.0
    for clip in clips:
        for i, f in enumerate(clip.frames):
            b = bbox(f)
            if not b:
                continue
            x0, y0, x1, y1 = b
            s, floor = clip.scales[i], clip.floors[i]
            half_w = max(half_w, abs(x0 - clip.anchor_x) * s, abs(x1 - clip.anchor_x) * s)
            up = max(up, (floor - y0) * s)
            down = max(down, (y1 - floor) * s)
    pad = max(half_w * 2, up + down) * PADDING
    return half_w + pad, up + pad, down + pad


def render_cell(clip: Clip, i: int, extents, cell_w: int, cell_h: int) -> Image.Image:
    frame = clip.frames[i]
    half_w, up, down = extents
    k = cell_h / (up + down)
    s = clip.scales[i] * k
    scaled = frame.resize(
        (max(1, round(frame.width * s)), max(1, round(frame.height * s))), Image.LANCZOS
    )
    cell = Image.new("RGBA", (cell_w, cell_h), (0, 0, 0, 0))
    # Точка опоры кадра ролика (центр, пол) должна попасть в точку опоры ячейки.
    ox = round(half_w * k - clip.anchor_x * s)
    oy = round(up * k - clip.floors[i] * s)
    cell.alpha_composite(scaled, (max(ox, 0), max(oy, 0)), (max(-ox, 0), max(-oy, 0)))
    return cell


def write_sheets(style: str, clips: list[Clip], fps: int) -> None:
    extents = cell_extents(clips)
    half_w, up, down = extents
    for size in SIZES:
        cell_h = size
        cell_w = 2 * math.ceil(half_w * size / (up + down))
        anchor_x = cell_w // 2
        anchor_y = round(up * size / (up + down))
        out = OUT_DIR / style / str(size)
        out.mkdir(parents=True, exist_ok=True)
        index = {"version": 1, "style": style, "size": size, "animations": {}}
        for clip in clips:
            n = len(clip.frames)
            cols = min(COLUMNS, n)
            rows = math.ceil(n / cols)
            sheet = Image.new("RGBA", (cols * cell_w, rows * cell_h), (0, 0, 0, 0))
            frames = []
            for i in range(n):
                x, y = (i % cols) * cell_w, (i // cols) * cell_h
                sheet.alpha_composite(render_cell(clip, i, extents, cell_w, cell_h), (x, y))
                frames.append({"x": x, "y": y})
            image_name = f"{clip.name}.webp"
            sheet.save(out / image_name, "WEBP", quality=WEBP_QUALITY, method=6)
            meta = {
                "version": 1,
                "style": style,
                "name": clip.name,
                "image": image_name,
                "cellWidth": cell_w,
                "cellHeight": cell_h,
                "fps": fps,
                "loop": clip.loop,
                "frames": frames,
                "anchorX": anchor_x,
                "anchorY": anchor_y,
            }
            (out / f"{clip.name}.json").write_text(
                json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
            index["animations"][clip.name] = f"{clip.name}.json"
        (out / "index.json").write_text(
            json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        log(f"  {style}/{size}: кадр {cell_w}×{cell_h}, {len(clips)} анимаций")


PREVIEW = """<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Хэппи: все анимации</title>
<style>
body{font:14px system-ui,sans-serif;margin:16px;background:#fafafa}
h2{margin:24px 0 8px}
.grid{display:flex;flex-wrap:wrap;gap:12px}
figure{margin:0;text-align:center}
canvas{background:repeating-conic-gradient(#ddd 0 25%,#fff 0 50%) 0 0/16px 16px;border:1px solid #ccc}
</style></head><body>
<h1>Хэппи: все анимации</h1>
<p>Кадры на клетчатом фоне: клетка видна там, где фон прозрачный. Красная точка — точка опоры (пол).</p>
<div id="root"></div>
<script type="module">
const styles = __STYLES__;
const root = document.getElementById('root');
const items = [];
for (const style of styles) {
  const index = await (await fetch(`${style}/256/index.json`)).json();
  const h = document.createElement('h2'); h.textContent = style; root.append(h);
  const grid = document.createElement('div'); grid.className = 'grid'; root.append(grid);
  for (const file of Object.values(index.animations)) {
    const meta = await (await fetch(`${style}/256/${file}`)).json();
    const img = new Image(); img.src = `${style}/256/${meta.image}`; await img.decode();
    const fig = document.createElement('figure');
    const c = document.createElement('canvas'); c.width = meta.cellWidth; c.height = meta.cellHeight;
    const cap = document.createElement('figcaption'); cap.textContent = meta.name;
    fig.append(c, cap); grid.append(fig);
    items.push({ meta, img, ctx: c.getContext('2d') });
  }
}
const start = performance.now();
function tick(now) {
  for (const { meta, img, ctx } of items) {
    let i = Math.floor(((now - start) / 1000) * meta.fps);
    i = meta.loop ? i % meta.frames.length : Math.min(i % (meta.frames.length + 12), meta.frames.length - 1);
    const f = meta.frames[i];
    ctx.clearRect(0, 0, meta.cellWidth, meta.cellHeight);
    ctx.drawImage(img, f.x, f.y, meta.cellWidth, meta.cellHeight, 0, 0, meta.cellWidth, meta.cellHeight);
    ctx.fillStyle = 'red'; ctx.fillRect(meta.anchorX - 2, meta.anchorY - 2, 4, 4);
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
</script></body></html>
"""


def write_preview(styles: list[str]) -> None:
    existing = sorted(p.name for p in OUT_DIR.iterdir() if (p / "256" / "index.json").exists())
    html = PREVIEW.replace("__STYLES__", json.dumps(existing or styles))
    (OUT_DIR / "preview.html").write_text(html, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--style", choices=["cartoon", "chibi"], help="только один стиль")
    parser.add_argument(
        "--download-only", action="store_true", help="только скачать исходные ролики"
    )
    parser.add_argument("--clips", type=Path, default=CLIPS_FILE, help="другой список роликов")
    args = parser.parse_args()

    fps, clips = load_clips(args.clips, args.style)
    log("Скачиваю ролики…")
    for clip in clips:
        download(clip)
    if args.download_only:
        return 0

    from rembg import new_session

    session = new_session(MODEL)
    styles = sorted({c.style for c in clips})
    for style in styles:
        group = [c for c in clips if c.style == style]
        log(f"Стиль {style}: вынимаю кадры и убираю фон…")
        for clip in group:
            paths = extract_frames(clip, fps)
            clip.frames = remove_background(clip, paths, session)
            log(f"  {clip.name}: {len(clip.frames)} кадров")
        measure(group)
        write_sheets(style, group, fps)
    # Качание головой собирается из кадра idle (см. bob.py).
    import bob

    for style in styles:
        bob.write(style)
    write_preview(styles)
    log(f"Готово: {OUT_DIR.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
