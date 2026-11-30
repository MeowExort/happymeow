# happymeow

Хэппи — настоящий кот, который живёт на рабочем столе: спит, умывается, гуляет по экрану,
ночью носится и переходит за вами с одного компьютера на другой.

## Что где лежит

| Папка             | Что внутри                                                         |
| ----------------- | ------------------------------------------------------------------ |
| `apps/desktop`    | Приложение для Windows, macOS и Linux (Tauri 2, Rust + TypeScript) |
| `apps/server`     | Сервер: аккаунты, доступ, синхронизация кота (Node.js, PostgreSQL) |
| `apps/site`       | Сайт с живым Хэппи и заявкой на доступ (Vite)                      |
| `deploy`          | Пример настройки HTTPS-прокси для сервера и сайта                  |
| `packages/shared` | Общие типы: формат спрайтов, протокол синхронизации                |
| `tools/sprites`   | Нарезка роликов в спрайт-листы (Python)                            |
| `assets/source`   | Исходные ролики Хэппи (Git LFS)                                    |

## Как запустить приложение

Нужны Node.js 22+, pnpm 10+ и Rust (stable). На Linux ещё системные библиотеки:

```sh
sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libpulse-dev
```

Дальше:

```sh
pnpm install
pnpm dev      # приложение в режиме разработки
pnpm build    # установщик для текущей системы
```

Готовые сборки под все системы собирает GitHub Actions (вкладка Actions → CI → артефакты).
Сборки пока не подписаны, поэтому при первом запуске:

- **macOS**: правый клик по приложению → «Открыть» → «Открыть».
- **Windows**: в окне SmartScreen «Подробнее» → «Выполнить в любом случае».

## Сервер

Сервер нужен для входа по почте, выдачи доступа и перехода кота между компьютерами.
Без него приложение работает само по себе, кот живёт на одном компьютере.

Локально (нужен PostgreSQL 16):

```sh
cp apps/server/.env.example apps/server/.env   # заполнить DATABASE_URL и ADMIN_EMAILS
cd apps/server && node --env-file=.env --import tsx src/index.ts
```

На сервере: `cp apps/server/.env.example .env`, заполнить, затем `docker compose up -d`.
Перед ним нужен HTTPS-прокси (например, Caddy). Админка открывается по адресу `/admin`:
вход по коду на почту из `ADMIN_EMAILS`, там же выдаётся и закрывается доступ.

Чтобы приложение ходило на сервер, адрес задаётся при сборке (`VITE_SERVER_URL`) или вручную
в настройках приложения.

## Сайт

`apps/site`: главная страница с живым Хэппи, ссылками на скачивание и заявкой на доступ.
Спрайты кота берутся из приложения (`apps/desktop/public/cat`); пока их нет, показывается картинка.

```sh
pnpm --filter @happymeow/site dev     # http://localhost:4321, /api уходит на localhost:8080
pnpm --filter @happymeow/site build   # готовый сайт в apps/site/dist
```

Пример настройки Caddy для сайта и сервера на одном домене: `deploy/Caddyfile`.

## Проверки

```sh
pnpm format:check && pnpm lint && pnpm typecheck
pnpm -r test   # тестам сервера нужен PostgreSQL, адрес в TEST_DATABASE_URL
cd apps/desktop/src-tauri && cargo fmt --check && cargo clippy -- -D warnings
```
