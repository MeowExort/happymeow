# Нарезка роликов в спрайт-листы

Скрипт `sprites.py` превращает ролики Хэппи из Figma Weave в спрайт-листы для приложения.

1. Скачивает ролики из `clips.json` в `assets/source/<стиль>/` (если их там ещё нет).
2. Вынимает 12 кадров в секунду через ffmpeg.
3. Убирает белый фон нейросетью `rembg` (модель `isnet-anime`). Белый цвет просто так
   вырезать нельзя: у Хэппи белые грудка и лапки.
4. Приводит кота к одному размеру во всех роликах и ставит лапами в одну точку.
5. Пишет спрайт-листы WebP и JSON в `apps/desktop/public/cat/<стиль>/<256|512>/`
   и страницу `apps/desktop/public/cat/preview.html` для проверки глазами.

## Как запустить

Обычно запускать руками не нужно: при изменении `clips.json` или скрипта GitHub Actions
(`.github/workflows/sprites.yml`) сам всё пересоберёт и закоммитит результат в ту же ветку.

Локально (нужны Python 3.11+ и ffmpeg):

```sh
python -m venv .venv
.venv/bin/pip install -r tools/sprites/requirements.txt
.venv/bin/python tools/sprites/sprites.py            # оба стиля
.venv/bin/python tools/sprites/sprites.py --style chibi
```

## Как добавить новую анимацию

Добавьте ролик в `clips.json`: стиль, имя, `loop` (крутить по кругу или нет),
`startPose` (поза на первом кадре: `sit`, `walk`, `run`, `loaf`, `sleep`) и ссылку.
Масштаб выравнивается по роликам, которые начинаются с позы `sit`.
Имя анимации нужно также добавить в `ANIMATIONS` в `packages/shared/src/sprites.ts`.
