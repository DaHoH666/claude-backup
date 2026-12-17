<p align="center">
  <img src="assets/logo-animated.svg" width="132" height="132" alt="Логотип Claude Backup">
</p>

<h1 align="center">Claude Backup</h1>

<p align="center">Скиллы, плагины, маркетплейсы и MCP-серверы Claude Code — в одном переносимом JSON-файле.</p>

<p align="center">
  <a href="https://github.com/DaHoH666/claude-backup/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DaHoH666/claude-backup/ci.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white" alt="CI"></a>
  <a href="https://github.com/DaHoH666/claude-backup/actions/workflows/codeql.yml"><img src="https://img.shields.io/github/actions/workflow/status/DaHoH666/claude-backup/codeql.yml?branch=main&style=flat-square&label=CodeQL&logo=github&logoColor=white" alt="CodeQL"></a>
  <a href="https://github.com/DaHoH666/claude-backup/releases/latest"><img src="https://img.shields.io/github/v/release/DaHoH666/claude-backup?style=flat-square&label=release&color=6d8bff" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/DaHoH666/claude-backup?style=flat-square&label=license&color=4ade9c" alt="Лицензия MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D6?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/node-22%20%7C%2024-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22 | 24">
</p>

<p align="center">
  <a href="https://dahoh666.github.io/claude-backup/"><img src="https://img.shields.io/badge/%D1%81%D0%B0%D0%B9%D1%82-%D0%BF%D1%80%D0%BE%D0%B5%D0%BA%D1%82%D0%B0-6d8bff?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Сайт проекта"></a>
  <a href="https://github.com/DaHoH666/claude-backup/releases/download/v1.1.0/Claude-Backup-1.1.0-win-x64.exe"><img src="https://img.shields.io/badge/%D1%81%D0%BA%D0%B0%D1%87%D0%B0%D1%82%D1%8C-EXE%20%D0%B4%D0%BB%D1%8F%20Windows-6d8bff?style=for-the-badge&logo=windows11&logoColor=white" alt="Скачать EXE для Windows"></a>
</p>

<p align="center">
  <a href="https://dahoh666.github.io/claude-backup/">
    <img src="docs/screenshots/cb-01-backup.png" width="880" alt="Claude Backup: экран бэкапа со списками скиллов, плагинов и MCP-серверов и кнопкой «Сохранить бэкап…»">
  </a>
</p>

<p align="center">
  <img src="docs/assets/flow-cb.svg" width="960" alt="Как работает Claude Backup: этот компьютер, один JSON-файл, проверка файла, новый компьютер">
</p>

Десктопное приложение для Windows, которое сохраняет установленные скиллы, плагины, маркетплейсы и MCP-серверы Claude Code в один переносимый JSON-файл и восстанавливает их на другом компьютере штатными командами Claude Code CLI.

- **Платформа:** Windows 10/11 x64 (основная); модули ядра не зависят от Electron и тестируются на Node.js
- **Стек:** Electron 45, ванильный JavaScript без бандлера, встроенные модули Node.js, `node --test`
- **Лицензия:** [MIT](LICENSE)
- **Сайт проекта:** [dahoh666.github.io/claude-backup](https://dahoh666.github.io/claude-backup/) — пошаговое восстановление, галерея экранов и загрузка

> Проект не связан с Anthropic. Claude и Claude Code — продукты Anthropic.

## Скачать

| Платформа | Файл | Размер | SHA-256 |
| --- | --- | --- | --- |
| Windows 10/11 x64 | [`Claude-Backup-1.1.0-win-x64.exe`](https://github.com/DaHoH666/claude-backup/releases/download/v1.1.0/Claude-Backup-1.1.0-win-x64.exe) | ≈ 106 МБ | `A49CFE960BAC77A4F61CCE80523A88D6AD5D349345420ECB6FC9DAE7AD0ED60A` |

Проверить файл после скачивания:

```powershell
Get-FileHash .\Claude-Backup-1.1.0-win-x64.exe -Algorithm SHA256
```

## Скриншоты

| Восстановление: проверка файла | Восстановление: журнал и отчёт |
| --- | --- |
| ![Экран восстановления с шагами, отмеченными пунктами и предупреждением о проверке файла](docs/screenshots/cb-02-restore-preview.png) | ![Журнал восстановления: пошаговый лог команд, маскированный MCP-сервер и итог «Восстановлено 3, пропущено 1, ошибок 0»](docs/screenshots/cb-03-restore-log.png) |

## Возможности

- **Бэкап в один файл.** Сканирует `~/.claude` и `~/.claude.json` только на чтение и собирает `claude-backup-YYYY-MM-DD.json` с выбранными пунктами:
  - отдельные скиллы (`~/.claude/skills/<name>/`) вместе с их файлами (base64);
  - плагины из `~/.claude/plugins/installed_plugins.json` с состоянием «включён/выключен» (учитываются user- и project-scope настройки);
  - маркетплейсы из `known_marketplaces.json` и `extraKnownMarketplaces` (кроме встроенного `anthropic-plugin-directory`);
  - user-scope MCP-серверы из `~/.claude.json`.
- **Восстановление на новом ПК.** Открывает файл бэкапа, проверяет и валидирует его до любых действий, показывает сводку и выполняет шаги через `claude` CLI: маркетплейсы → плагины → скиллы → MCP → включение/выключение плагинов → проверка. Проектные плагины восстанавливаются в user-scope.
- **Понятный отчёт.** Построчный лог команд (MCP-определения маскируются) и итог: восстановлено / пропущено / ошибок. Повторное восстановление идемпотентно.
- **Безопасная работа с существующими данными.** Скилл, который уже есть на целевом ПК, пропускается; заменяется только по явной галочке «Перезаписывать существующие скиллы». Чужие MCP-серверы с тем же именем и другим определением не перезаписываются — фиксируется конфликт. `settings.json` и `~/.claude.json` напрямую не редактируются.
- **Дизайн Liquid Glass.** Тёмная «стеклянная» тема с размытием, плавающими бликами и поддержкой системной настройки «Уменьшение движения».
- **Собственный логотип и иконка.** Круговой значок восстановления вокруг точки-снимка; SVG-мастер и готовые PNG/ICO в репозитории, анимированная версия `assets/logo-animated.svg` используется в README, на сайте и в шапке самого приложения.

## Установка и запуск из исходников

Нужны Node.js 20+ и npm (CI проверяет Node 22 и 24).

```powershell
npm install
npm start
```

Если бинарник Electron не скачался при установке (например, из-за отключённых install-скриптов):

```powershell
node node_modules\electron\install.js
```

## Сборка portable EXE

```powershell
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
npm run dist
```

Готовый файл: `dist\Claude-Backup-1.1.0-win-x64.exe` — портативный однофайловый EXE для Windows x64. Сборка не подписана сертификатом кода (`signExecutable: false`), поэтому SmartScreen при первом запуске может предупредить о неизвестном издателе.

Перерисовать иконки из `assets/logo.svg`:

```powershell
npm run icon
```

Скрипт обновляет `src/renderer/assets/logo.svg` и `src/renderer/assets/icon.png`, копирует анимированный `src/renderer/assets/logo-animated.svg`, а также пишет `build/icon.png`, `build/icon.ico` (16–256 px) и `assets/logo-512.png`.

## Тесты

```powershell
npm test
```

55 модульных тестов (`node --test`):

- `scanner.test.js` — сканирование скиллов, плагинов (user/project scope, выключенные), маркетплейсов и MCP на временных фикстурах;
- `manifest.test.js` — создание и валидация манифеста: формат, имена, path traversal, зарезервированные имена Windows и хвостовые точки/пробелы, лимиты размера;
- `restorer.test.js` — план и выполнение восстановления: порядок шагов, пропуск встроенного маркетплейса, project → user, пропуск/перезапись скиллов, MCP через stdin, маскирование лога;
- `cli.test.js` — поиск и запуск Claude CLI, разбор версии, вызовы без shell-строки;
- `service.test.js` — сквозные сценарии сервиса, включая пустой целевой ПК и отсутствие CLI;
- `renderer.test.js` — статическая проверка отсутствия небезопасных DOM-паттернов в рендерере;
- `security.test.js` — проверка допустимого URL `index.html` и доверенного отправителя IPC;
- `branding.test.js` — наличие и валидность логотипа, PNG и ICO, иконка в окне и сборке.

CI (`.github/workflows/ci.yml`) запускает тесты на Windows с Node 22 и 24; CodeQL (`.github/workflows/codeql.yml`) проверяет JavaScript/TypeScript расширенным набором правил; Dependabot (`.github/dependabot.yml`) раз в неделю проверяет обновления npm-зависимостей и GitHub Actions.

## Как пользоваться

1. **Бэкап.** При открытии приложение сканирует установленное. Отметьте нужные скиллы, плагины и MCP-серверы, нажмите «Сохранить бэкап…» и выберите файл.
2. **Восстановление.** Откройте файл бэкапа, проверьте сводку, при необходимости включите «Перезаписывать существующие скиллы» и нажмите «Восстановить».
3. Ошибка одного пункта не останавливает остальные — она попадёт в итоговый отчёт.

Без установленного Claude Code CLI восстановление недоступно: приложение сообщает об этом и ничего не меняет на диске.

### Формат файла бэкапа

```json
{
  "format": "claude-backup",
  "formatVersion": 1,
  "createdAt": "2026-12-17T10:00:00.000Z",
  "app": { "name": "Claude Backup", "version": "1.1.0" },
  "source": { "hostname": "PC-NAME", "platform": "win32", "claudeVersion": "2.1.351" },
  "marketplaces": [
    { "name": "addy-agent-skills", "source": { "source": "github", "repo": "addyosmani/agent-skills" } }
  ],
  "plugins": [
    { "id": "superpowers@anthropic-plugin-directory", "name": "superpowers",
      "marketplace": "anthropic-plugin-directory", "version": "7.1.0",
      "scope": "user", "enabled": true }
  ],
  "skills": [
    { "name": "docx", "files": [ { "path": "SKILL.md", "encoding": "base64", "data": "IyBEb2N4..." } ] }
  ],
  "mcpServers": {
    "context7": { "type": "http", "url": "https://mcp.context7.com/mcp" }
  }
}
```

Ограничения: распакованный объём скиллов — не более 50 МБ, размер файла бэкапа — не более 96 МБ (проверяется до чтения файла и при разборе).

> **Важно:** файл бэкапа может содержать конфигурацию MCP-серверов как есть, включая токены и заголовки авторизации, а также имена и содержимое ваших скиллов. Храните файл бэкапа как секрет и не публикуйте его.

## Безопасность

Меры защиты, модель угроз и результаты аудита описаны в [SECURITY.md](SECURITY.md). Кратко:

- рендерер изолирован: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `app.enableSandbox()`, строгий CSP, запрет навигации, новых окон, `webview` и запросов разрешений;
- каждый IPC-обработчик проверяет, что вызов пришёл из главного фрейма окна приложения с точным URL `index.html`;
- данные файла бэкапа валидируются до любых действий; пути скиллов защищены от выхода за пределы папки, от зарезервированных имён Windows и хвостовых точек/пробелов;
- Claude CLI запускается только через `spawn` с массивом аргументов (`shell: false`); MCP-определение передаётся через stdin;
- в рендерере нет `innerHTML` и других небезопасных DOM-API.

Сообщения об уязвимостях — приватно через GitHub Security Advisories, не через публичные issue.

## Структура проекта

```
assets/            SVG-мастер логотипа, анимированный логотип и PNG 512 px
build/             иконки приложения (ICO/PNG) для интерфейса и electron-builder
docs/              сайт проекта для GitHub Pages: index.html, styles.css, main.js, 404.html
  assets/          логотипы, шрифты, OG-обложка и анимированная схема работы
  screenshots/     скриншоты интерфейса для сайта и README
scripts/           render-icons.js — растеризация логотипа в PNG/ICO
src/main/          главный процесс Electron
  main.js          окно, IPC, диалоги, проверки доступа
  security.js      проверка допустимого URL и доверенного отправителя IPC
  preload.js       мост contextBridge
  cli.js           поиск и запуск Claude CLI
  scanner.js       чтение инвентаря ~/.claude (только чтение)
  manifest.js      создание, сериализация и валидация манифеста
  restorer.js      план и выполнение восстановления
  service.js       связывание модулей без Electron (удобно для тестов)
src/renderer/      интерфейс: index.html, styles.css, app.js, assets/ (логотипы и иконка)
test/              модульные тесты (node --test)
.github/           CI, CodeQL, Dependabot и шаблоны issue/PR
```

Модули `scanner.js`, `manifest.js`, `restorer.js`, `cli.js`, `service.js`, `security.js` не импортируют `electron` и тестируются обычным Node.js.

## Участие в разработке

См. [CONTRIBUTING.md](CONTRIBUTING.md). История изменений — в [CHANGELOG.md](CHANGELOG.md).

## Лицензия

[MIT](LICENSE) © 2026 DaHoH666
