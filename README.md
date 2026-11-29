# happymeow

Хэппи — настоящий кот, который живёт на рабочем столе: спит, умывается, гуляет по экрану,
ночью носится и переходит за вами с одного компьютера на другой.

## Что где лежит

| Папка             | Что внутри                                                         |
| ----------------- | ------------------------------------------------------------------ |
| `apps/desktop`    | Приложение для Windows, macOS и Linux (Tauri 2, Rust + TypeScript) |
| `apps/server`     | Сервер: аккаунты, доступ, синхронизация кота (Node.js, PostgreSQL) |
| `packages/shared` | Общие типы: формат спрайтов, протокол синхронизации                |
| `tools/sprites`   | Нарезка роликов в спрайт-листы (Python)                            |
| `assets/source`   | Исходные ролики Хэппи (Git LFS)                                    |

## Как запустить приложение

Нужны Node.js 22+, pnpm 10+ и Rust (stable). На Linux ещё системные библиотеки:

```sh
sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev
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

## Проверки

```sh
pnpm format:check && pnpm lint && pnpm typecheck
cd apps/desktop/src-tauri && cargo fmt --check && cargo clippy -- -D warnings
```
