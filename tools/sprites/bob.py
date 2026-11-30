#!/usr/bin/env python3
"""Анимация «качает головой под музыку» (bob) из готового кадра.

Видеомодель не умеет попадать в долю, поэтому качание собираем сами: берём кадр idle, где кот
довольно жмурится, режем его на слои (голова, тело, хвост) и двигаем их. Получается 40 кадров
на две доли: кадр номер i — это место i/20 в такте. На долю голова внизу, между долями кот
стоит ровно как в исходном кадре, поэтому анимацию можно начать и закончить без скачка.

Запуск (после sprites.py, если пересобирали спрайты): python tools/sprites/bob.py
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

OUT_DIR = Path(__file__).resolve().parents[2] / "apps" / "desktop" / "public" / "cat"
FRAMES = 40
COLUMNS = 10
# Кадр idle, из которого делаем анимацию. То же число — BOB_BASE в apps/desktop/src/cat/groove.ts.
BASE = 30
# Во сколько раз крупнее считаем слои, чтобы края были гладкими.
SS = 2

# Разметка в пикселях ячейки 512: нижний край головы, шея, хвост, точки вращения.
RIG = {
    "cartoon": {
        "cell": (582, 512),
        "head": [
            (200, 0), (200, 243), (218, 246), (228, 249), (234, 252), (242, 262), (252, 268),
            (265, 272), (285, 279), (305, 282.5), (330, 284.5), (345, 284), (360, 282), (380, 278),
            (400, 272), (415, 268), (421, 267), (432, 260), (441, 254), (450, 243), (457, 233),
            (462, 226), (500, 226), (500, 0),
        ],
        "neck": (342, 280),
        "patch": (250, 424, 266),
        "tail": [(70, 205), (202, 205), (196, 300), (188, 320), (182, 350), (177, 380), (175, 435), (70, 435)],
        "tail_pivot": (180, 408),
    },
    "chibi": {
        "cell": (472, 512),
        "head": [
            (80, 0), (80, 338), (124, 339), (128, 343), (140, 348), (155, 359), (172, 368.5),
            (195, 375), (215, 377.5), (230, 378), (250, 376.5), (275, 372.5), (295, 366.5),
            (302, 363), (315, 355), (330, 344), (342, 337), (400, 337), (400, 0),
        ],
        "neck": (235, 374),
        "patch": (172, 300, 362),
        "tail": [(327, 375), (420, 375), (420, 475), (330, 475), (324, 440)],
        "tail_pivot": (326, 452),
    },
}


def nod(beat: float) -> float:
    """1 на доле, 0 ровно между долями."""
    return (0.5 + 0.5 * math.cos(2 * math.pi * beat)) ** 1.5


def sway(beat: float) -> float:
    """На одной доле влево, на следующей вправо, между долями прямо."""
    return math.cos(math.pi * beat)


def base_cell(style: str, size: int) -> tuple[Image.Image, dict]:
    folder = OUT_DIR / style / str(size)
    meta = json.loads((folder / "idle.json").read_text(encoding="utf-8"))
    f = meta["frames"][BASE]
    sheet = Image.open(folder / meta["image"]).convert("RGBA")
    box = (f["x"], f["y"], f["x"] + meta["cellWidth"], f["y"] + meta["cellHeight"])
    return sheet.crop(box), meta


def scaled(points):
    return [(x * SS, y * SS) for x, y in points]


def mask(size: tuple[int, int], points) -> np.ndarray:
    k = 4
    m = Image.new("L", (size[0] * k, size[1] * k), 0)
    ImageDraw.Draw(m).polygon([(x * k, y * k) for x, y in points], fill=255)
    return np.asarray(m.resize(size, Image.LANCZOS), dtype=np.float32) / 255


def with_alpha(img: np.ndarray, m: np.ndarray) -> Image.Image:
    out = img.copy()
    out[..., 3] *= m
    return Image.fromarray(out.astype(np.uint8), "RGBA")


def biggest(img: Image.Image) -> Image.Image:
    """Оставить самый большой связный кусок: тонкие обрывки соседнего слоя выбросить."""
    arr = np.asarray(img).copy()
    labels, count = ndimage.label(arr[..., 3] > 30, structure=np.ones((3, 3)))
    if count > 1:
        sizes = ndimage.sum(labels > 0, labels, range(1, count + 1))
        near = ndimage.binary_dilation(labels == int(np.argmax(sizes)) + 1, iterations=2)
        arr[..., 3] = np.where(near, arr[..., 3], 0)
    return Image.fromarray(arr, "RGBA")


def affine(img: Image.Image, pivot, deg=0.0, dx=0.0, dy=0.0, sx=1.0, sy=1.0) -> Image.Image:
    """Растянуть и повернуть вокруг точки, потом сдвинуть. Прозрачные края не темнеют."""
    a = math.radians(deg)
    cos, sin = math.cos(a), math.sin(a)
    px, py = pivot
    # Обратное преобразование: из точки результата в точку исходника.
    m = (cos / sx, sin / sx, -sin / sy, cos / sy)
    cx, cy = px + dx, py + dy
    c = px - (m[0] * cx + m[1] * cy)
    f = py - (m[2] * cx + m[3] * cy)
    pre = np.asarray(img, dtype=np.float32).copy()
    pre[..., :3] *= pre[..., 3:] / 255
    moved = Image.fromarray(np.clip(pre + 0.5, 0, 255).astype(np.uint8), "RGBA").transform(
        img.size, Image.AFFINE, (m[0], m[1], c, m[2], m[3], f), Image.BICUBIC
    )
    out = np.asarray(moved, dtype=np.float32).copy()
    al = np.maximum(out[..., 3:], 1)
    out[..., :3] = np.clip(out[..., :3] * 255 / al, 0, 255)
    return Image.fromarray(out.astype(np.uint8), "RGBA")


def frames_for(style: str) -> list[Image.Image]:
    rig = RIG[style]
    cell, meta = base_cell(style, 512)
    if cell.size != rig["cell"]:
        raise RuntimeError(f"{style}: ячейка {cell.size}, а разметка для {rig['cell']}")
    big = cell.resize((cell.width * SS, cell.height * SS), Image.LANCZOS)
    arr = np.asarray(big, dtype=np.float32)
    head_m = mask(big.size, scaled(rig["head"]))
    tail_m = mask(big.size, scaled(rig["tail"])) * (1 - head_m)
    head, tail = biggest(with_alpha(arr, head_m)), biggest(with_alpha(arr, tail_m))
    # У самого основания хвост остаётся и в слое тела, чтобы при повороте не было щели.
    yy, xx = np.mgrid[0 : big.height, 0 : big.width]
    tx, ty = scaled([rig["tail_pivot"]])[0]
    near = np.clip((34 * SS - np.hypot(xx - tx, yy - ty)) / (8 * SS), 0, 1)
    body = biggest(with_alpha(arr, (1 - head_m) * (1 - tail_m * (1 - near))))
    # Под подбородком дорисовываем шею: она видна, когда голова наклоняется.
    x0, x1, top = rig["patch"]
    neck = Image.new("RGBA", big.size, (0, 0, 0, 0))
    chin = [(x, y + 2) for x, y in rig["head"] if x0 <= x <= x1 and y > 200]
    ImageDraw.Draw(neck).polygon(
        scaled([*chin, (x1, top - 2), (x1 - 20, top - 10), (x0 + 20, top - 10)]),
        fill=(98, 62, 52, 255),
    )
    body = Image.alpha_composite(neck, body)
    pivot = scaled([rig["neck"]])[0]
    tail_pivot = scaled([rig["tail_pivot"]])[0]
    floor = (meta["anchorX"] * SS, meta["anchorY"] * SS)
    result = []
    for i in range(FRAMES):
        beat = i / (FRAMES / 2)
        n, s = nod(beat), sway(beat)
        if n < 1e-6 and abs(s) < 1e-6:
            result.append(cell.copy())
            continue
        sx, sy = 1 + 0.012 * n, 1 - 0.022 * n
        out = affine(tail, tail_pivot, deg=4 * s)
        out = Image.alpha_composite(out, affine(body, floor, sx=sx, sy=sy))
        drop = (floor[1] - pivot[1]) * (1 - sy) + 8 * SS * n
        moved = affine(
            head, pivot, deg=6 * s, dx=5 * SS * s, dy=drop, sx=1 + 0.015 * n, sy=1 - 0.02 * n
        )
        out = Image.alpha_composite(out, moved)
        result.append(out.resize(cell.size, Image.LANCZOS))
    return result


def write(style: str) -> None:
    frames = frames_for(style)
    for size in (512, 256):
        folder = OUT_DIR / style / str(size)
        idle = json.loads((folder / "idle.json").read_text(encoding="utf-8"))
        w, h = idle["cellWidth"], idle["cellHeight"]
        sheet = Image.new("RGBA", (w * COLUMNS, h * math.ceil(FRAMES / COLUMNS)), (0, 0, 0, 0))
        places = []
        for i, frame in enumerate(frames):
            x, y = (i % COLUMNS) * w, (i // COLUMNS) * h
            fit = frame if frame.size == (w, h) else frame.resize((w, h), Image.LANCZOS)
            sheet.paste(fit, (x, y))
            places.append({"x": x, "y": y})
        sheet.save(folder / "bob.webp", "WEBP", quality=88, method=6)
        meta = {**idle, "name": "bob", "image": "bob.webp", "fps": 20, "loop": True}
        meta["frames"] = places
        index = json.loads((folder / "index.json").read_text(encoding="utf-8"))
        index["animations"]["bob"] = "bob.json"
        for name, data in (("bob.json", meta), ("index.json", index)):
            (folder / name).write_text(
                json.dumps(data, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
                newline="\n",
            )
        print(f"{style}/{size}: {FRAMES} кадров")


if __name__ == "__main__":
    for name in RIG:
        write(name)
