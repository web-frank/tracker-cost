[English](README.md) · **Русский**

# tracker-cost

[![CI](https://github.com/web-frank/tracker-cost/actions/workflows/ci.yml/badge.svg)](https://github.com/web-frank/tracker-cost/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

CLI и библиотека: показывает, какие счётчики и трекеры стоят на странице, сколько килобайт (raw и gzip) они тянут, к скольким внешним доменам обращаются и какие cookie ставят. Без браузера, ноль runtime-зависимостей.

<!-- GIF: docs/demo.gif -->

## Установка

```sh
npx tracker-cost https://example.com
```

Или как библиотека:

```sh
npm install tracker-cost
```

## Пример

CLI:

```sh
npx tracker-cost https://example.com
npx tracker-cost https://example.com --deep --json
npx tracker-cost https://example.com --max-kb 150 --max-domains 5
npx tracker-cost compare site-a.example site-b.example
```

Библиотека:

```ts
import { analyzeUrl } from 'tracker-cost';

const report = await analyzeUrl('https://example.com', { deep: true });
console.log(report.summaryRu);
// "Ваша аналитика весит 142.3 КБ (51.8 КБ gzip) и обращается к 3 доменам (4 запросов)."
```

## Опции CLI и API

| Флаг / опция | Тип | По умолчанию | Описание |
| --- | --- | --- | --- |
| `--deep` / `deep` | `boolean` | `false` | Статический поиск известных доменов/сигнатур внутри тела контейнеров GTM/gtag |
| `--json` | `boolean` | `false` | Вывод в JSON для CI (только CLI) |
| `--timeout` / `timeout` | `number` | `10000` | Таймаут на каждый запрос в миллисекундах |
| `--max-kb` | `number` | — | Код возврата `1`, если суммарный raw-вес больше `N` КБ (CLI) |
| `--max-domains` | `number` | — | Код возврата `1`, если внешних доменов больше `N` (CLI) |
| `maxFiles` | `number` | `30` | Лимит загружаемых файлов трекеров на страницу |
| `maxBytes` | `number` | `2097152` | Лимит размера одного ответа (2 МБ) |
| `fetch` | `typeof fetch` | `globalThis.fetch` | Подмена `fetch` для тестов или прокси |

## Чем отличается от других инструментов

| Инструмент | Определяет трекеры | Считает вес скриптов | Считает домены | Запускает браузер | Порог для CI |
| --- | --- | --- | --- | --- | --- |
| **tracker-cost** | Да (30 сигнатур) | Да (raw + gzip) | Да | Нет (только HTTP + HTML) | Да (`--max-kb`, `--max-domains`) |
| BuiltWith / Wappalyzer | Да | Нет | Нет | Зависит от режима | Нет |
| WebPageTest | Частично | Весь водопад страницы | Да | Да (тяжёлая платформа) | Через API |
| Blacklight | Фокус на приватность | Нет | Да | Да | Нет |

## Чего это не делает (ограничения)

- **Без исполнения JS:** скрипты, динамически подгружаемые внутри GTM или Segment, не выполняются. Флаг `--deep` ищет упоминания известных трекеров в тексте загруженного контейнера, но точный список динамических запросов требует браузера.
- **Cookie:** видны только заголовки `Set-Cookie` из HTTP-ответов; cookie, устанавливаемые через `document.cookie` в JS, не видны.
- **Не юридический аудит:** обнаружение обёртки согласия (Google Consent Mode, Cookiebot, OneTrust и др.) не гарантирует корректность её настройки.

### Планы

- Опциональный режим с Playwright для учёта динамических скриптов и `document.cookie`.

## Источники

Каждая из 30 сигнатур в [data/trackers.json](data/trackers.json) содержит поле `docs-url` со ссылкой на официальную документацию сервиса (GA4, GTM, Яндекс Метрика, Plausible, Umami, PostHog, Matomo, Hotjar, Clarity, Meta Pixel, VK Pixel, Top.Mail.Ru, LiveInternet и др.).

## Разработка

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## Лицензия

MIT © 2026 Daniel Raskopin.
