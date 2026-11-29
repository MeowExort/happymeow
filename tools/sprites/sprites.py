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
# Если кот в ролике отличается по размеру меньше чем на столько, не трогаем.
SCALE_TOLERANCE = 0.06
WEBP_QUALITY = 88


@dataclass
class Clip:
    style: str
    name: str
    loop: bool
    start_pose: str
    url: str
    frames: list[Image.Image] = field(default_factory=list)
    scale: float = 1.0
    # Точка опоры в координатах рабочего кадра: центр по горизонтали, пол по вертикали.
    anchor_x: float = 0.0
    anchor_y: float = 0.0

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


def remove_background(paths: list[Path], session) -> list[Image.Image]:
    from rembg import remove

    result = []
    for p in paths:
        img = Image.open(p).convert("RGB")
        cut = remove(img, session=session, post_process_mask=True)
        result.append(clean_alpha(cut))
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


def measure(clips: list[Clip]) -> None:
    """Считает масштаб и точку опоры для каждого ролика одного стиля."""
    sit_heights: dict[str, float] = {}
    for clip in clips:
        boxes = [b for b in (bbox(f) for f in clip.frames) if b]
        if not boxes:
            raise RuntimeError(f"{clip.style}/{clip.name}: кот не найден ни в одном кадре")
        # Пол — самая нижняя точка кота за весь ролик (во время прыжка он выше).
        clip.anchor_y = float(max(b[3] for b in boxes))
        # Камера неподвижна и кот стоит по центру, поэтому центр берём по кадру,
        # а не по коту: иначе при ходьбе кот дрожал бы влево-вправо.
        clip.anchor_x = WORK_SIZE / 2
        if clip.start_pose == "sit":
            first = boxes[0]
            sit_heights[clip.name] = float(first[3] - first[1])

    if not sit_heights:
        return
    reference = statistics.median(sit_heights.values())
    for clip in clips:
        h = sit_heights.get(clip.name)
        if h is None:
            continue
        ratio = reference / h
        if abs(ratio - 1.0) > SCALE_TOLERANCE:
            clip.scale = ratio
            log(f"  {clip.style}/{clip.name}: кот другого размера, масштаб ×{ratio:.2f}")


def cell_extents(clips: list[Clip]) -> tuple[float, float, float]:
    """Половина ширины, высота над полом и запас под полом общего кадра стиля."""
    half_w = up = down = 0.0
    for clip in clips:
        for f in clip.frames:
            b = bbox(f)
            if not b:
                continue
            x0, y0, x1, y1 = b
            s = clip.scale
            half_w = max(half_w, abs(x0 - clip.anchor_x) * s, abs(x1 - clip.anchor_x) * s)
            up = max(up, (clip.anchor_y - y0) * s)
            down = max(down, (y1 - clip.anchor_y) * s)
    pad = max(half_w * 2, up + down) * PADDING
    return half_w + pad, up + pad, down + pad


def render_cell(clip: Clip, frame: Image.Image, extents, cell_w: int, cell_h: int) -> Image.Image:
    half_w, up, down = extents
    k = cell_h / (up + down)
    s = clip.scale * k
    scaled = frame.resize(
        (max(1, round(frame.width * s)), max(1, round(frame.height * s))), Image.LANCZOS
    )
    cell = Image.new("RGBA", (cell_w, cell_h), (0, 0, 0, 0))
    # Точка опоры ролика должна попасть в точку опоры кадра.
    ox = round(half_w * k - clip.anchor_x * s)
    oy = round(up * k - clip.anchor_y * s)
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
            for i, f in enumerate(clip.frames):
                x, y = (i % cols) * cell_w, (i // cols) * cell_h
                sheet.alpha_composite(render_cell(clip, f, extents, cell_w, cell_h), (x, y))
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

    session = new_session("isnet-anime")
    styles = sorted({c.style for c in clips})
    for style in styles:
        group = [c for c in clips if c.style == style]
        log(f"Стиль {style}: вынимаю кадры и убираю фон…")
        for clip in group:
            paths = extract_frames(clip, fps)
            clip.frames = remove_background(paths, session)
            log(f"  {clip.name}: {len(clip.frames)} кадров")
        measure(group)
        write_sheets(style, group, fps)
    write_preview(styles)
    log(f"Готово: {OUT_DIR.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
