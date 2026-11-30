"""
Ищет записи кошачьего мяуканья на Wikimedia Commons и скачивает те, что можно
свободно использовать (CC0 или общественное достояние).

Запускается в GitHub Actions (workflow «Мяуканья»): из рабочей среды эти сайты
недоступны. Результат — папка с файлами и manifest.json (откуда, лицензия, автор);
workflow коммитит её в assets/source/meows, а лучшие записи потом готовит prepare.py.

    python tools/meows/fetch.py assets/source/meows
"""

from __future__ import annotations

import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://commons.wikimedia.org/w/api.php"
HEADERS = {"User-Agent": "happymeow-asset-fetch/1.0 (sound search for a desktop pet app)"}

QUERIES = [
    "meow",
    "cat purr",
    "purring cat",
    "meowing",
    "cat meow",
    "cat vocalization",
    "kitten meow",
    "miaou",
    "miau",
    "мяуканье",
    "Felis catus sound",
]
CATEGORIES = [
    "Category:Meowing",
    "Category:Cat vocalizations",
    "Category:Audio files of cats",
    "Category:Sounds of cats",
    "Category:Felis catus (audio)",
]
# Только кошки: без синусоид и без людей, произносящих слово «мяу» (Lingua Libre).
ABOUT_CATS = re.compile(r"meow|miau|miaou|maull|mjau|mew|purr|ronron|cat|kitten|gat[ao]|katze|chat|мяу|кош|кот", re.I)
SKIP = re.compile(r"^File:LL-|sine wave", re.I)
# Поиск Commons отвечает по-разному от раза к разу: эти записи проверены и нужны всегда.
EXTRA = [
    "File:Meow of a pleading cat.oga",
    "File:Maullido de gata hembra joven.ogg",
    "File:Meow of a Siamese cat - freemaster2.wav",
    "File:MeowUSA.wav",
    "File:Socks Clinton meow.wav",
    "File:Black cat sound begging the foods.flac",
]
FREE = re.compile(r"^(cc0|cc-zero|public domain|pd\b|pd-)", re.I)
MAX_SECONDS = 60


def get(params: dict) -> dict:
    params = {**params, "format": "json", "formatversion": "2", "maxlag": "5"}
    url = API + "?" + urllib.parse.urlencode(params)
    for attempt in range(8):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.load(r)
            if "error" not in data:
                return data
            print(f"  ошибка API: {data['error'].get('code')}")
            wait = 10 * (attempt + 1)
        except urllib.error.HTTPError as e:
            wait = int(e.headers.get("Retry-After") or 0) or 15 * (attempt + 1)
            print(f"  HTTP {e.code}, ждём {wait} с")
        except Exception as e:  # noqa: BLE001
            wait = 5 * (attempt + 1)
            print(f"  повтор ({e})")
        time.sleep(wait)
    print("  запрос так и не прошёл")
    return {}


def titles() -> set[str]:
    found: set[str] = set(EXTRA)
    for q in QUERIES:
        data = get(
            {
                "action": "query",
                "list": "search",
                "srnamespace": "6",
                "srsearch": f"{q} filetype:audio",
                "srlimit": "100",
            }
        )
        hits = [h["title"] for h in data.get("query", {}).get("search", [])]
        print(f"поиск «{q}»: {len(hits)}")
        found.update(hits)
        time.sleep(1.5)
    for cat in CATEGORIES:
        data = get(
            {
                "action": "query",
                "list": "categorymembers",
                "cmtitle": cat,
                "cmtype": "file",
                "cmlimit": "200",
            }
        )
        hits = [m["title"] for m in data.get("query", {}).get("categorymembers", [])]
        print(f"{cat}: {len(hits)}")
        found.update(hits)
        time.sleep(1.5)
    return found


def info(batch: list[str]) -> list[dict]:
    data = get(
        {
            "action": "query",
            "titles": "|".join(batch),
            "prop": "imageinfo",
            "iiprop": "url|size|mime|extmetadata|mediatype",
            "iiextmetadatafilter": "LicenseShortName|License|Artist|ImageDescription|Categories",
        }
    )
    out = []
    for page in data.get("query", {}).get("pages", []):
        ii = (page.get("imageinfo") or [{}])[0]
        meta = ii.get("extmetadata", {})
        val = lambda k: re.sub(r"<[^>]+>", "", str(meta.get(k, {}).get("value", ""))).strip()  # noqa: E731
        out.append(
            {
                "title": page.get("title"),
                "url": ii.get("url"),
                "page": ii.get("descriptionurl"),
                "mime": ii.get("mime"),
                "mediatype": ii.get("mediatype"),
                "duration": ii.get("duration"),
                "size": ii.get("size"),
                "license": val("LicenseShortName") or val("License"),
                "artist": val("Artist"),
                "description": val("ImageDescription")[:300],
                "categories": val("Categories")[:300],
            }
        )
    return out


def download(url: str) -> bytes | None:
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429:
                print(f"  ошибка {e.code}")
                return None
            wait = int(e.headers.get("Retry-After") or 0) or 20 * (attempt + 1)
            print(f"  слишком часто, ждём {wait} с")
            time.sleep(wait)
        except Exception as e:  # noqa: BLE001
            print(f"  ошибка {e}")
            time.sleep(5)
    return None


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "assets/source/meows")
    (out / "files").mkdir(parents=True, exist_ok=True)
    # Проверенные записи — первыми и отдельным запросом, чтобы точно попали.
    names = EXTRA + sorted(titles() - set(EXTRA))
    print(f"всего найдено: {len(names)}")
    items: list[dict] = []
    for i in range(0, len(names), 20):
        items += info(names[i : i + 20])
        time.sleep(2)
    for it in items:
        it["free"] = bool(FREE.match(it["license"] or ""))
        audio = it["mediatype"] == "AUDIO" or (it["mime"] or "").startswith("audio/") or (
            it["mime"] or ""
        ).endswith("ogg")
        short = it["duration"] is None or it["duration"] <= MAX_SECONDS
        cats = bool(ABOUT_CATS.search(it["title"] or "")) and not SKIP.search(it["title"] or "")
        it["download"] = it["free"] and audio and short and cats and bool(it["url"])
    for n, it in enumerate(x for x in items if x["download"]):
        ext = Path(urllib.parse.urlparse(it["url"]).path).suffix.lower() or ".bin"
        name = f"{n:03d}{ext}"
        data = download(it["url"])
        if data is None:
            print(f"не скачан {it['title']}")
            continue
        (out / "files" / name).write_bytes(data)
        it["file"] = name
        print(f"скачан {name}: {it['title']} ({it['license']})")
        # Commons ограничивает частоту скачиваний: не торопимся.
        time.sleep(3)
    (out / "manifest.json").write_text(json.dumps(items, ensure_ascii=False, indent=1))
    free = sum(1 for x in items if x.get("file"))
    print(f"скачано свободных записей: {free} из {len(items)} найденных")


if __name__ == "__main__":
    main()
