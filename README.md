<p align="center">
  <img src="assets/logo-512.png" width="128" height="128" alt="Логотип Claude Backup">
</p>

# Claude Backup

Десктопное приложение для Windows, которое сохраняет установленные скиллы, плагины, маркетплейсы и MCP-серверы Claude Code в один переносимый JSON-файл и восстанавливает их на другом компьютере штатными командами Claude Code CLI.

- **Платформа:** Windows 10/11 x64 (основная); модули ядра не зависят от Electron и тестируются на Node.js
- **Стек:** Electron 45, ванильный JavaScript без бандлера, встроенные модули Node.js, `node --test`
- **Разработчик:** DaHoH666
- **Лицензия:** [MIT](LICENSE)

> Проект не связан с Anthropic. Claude и Claude Code — продукты Anthropic.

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
- **Собственный логотип и иконка.** Круговой значок восстановления вокруг точки-снимка; SVG-мастер и готовые PNG/ICO в репозитории.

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

Готовый файл: `dist\Claude-Backup-1.0.0-win-x64.exe` — портативный однофайловый EXE для Windows x64. Сборка не подписана сертификатом кода (`signExecutable: false`), поэтому SmartScreen при первом запуске может предупредить о неизвестном издателе.

Перерисовать иконки из `assets/logo.svg`:

```powershell
npm run icon
```

Скрипт обновляет `src/renderer/assets/logo.svg`, `src/renderer/assets/icon.png`, `build/icon.png`, `build/icon.ico` (16–256 px) и `assets/logo-512.png`.

## Тесты

```powershell
npm test
```

55 модульных тестов (`node --test test/`):

- `scanner.test.js` — сканирование скиллов, плагинов (user/project scope, выключенные), маркетплейсов и MCP на временных фикстурах;
- `manifest.test.js` — создание и валидация манифеста: формат, имена, path traversal, зарезервированные имена Windows и хвостовые точки/пробелы, лимиты размера;
- `restorer.test.js` — план и выполнение восстановления: порядок шагов, пропуск встроенного маркетплейса, project → user, пропуск/перезапись скиллов, MCP через stdin, маскирование лога;
- `cli.test.js` — поиск и запуск Claude CLI, разбор версии, вызовы без shell-строки;
- `service.test.js` — сквозные сценарии сервиса, включая пустой целевой ПК и отсутствие CLI;
- `renderer.test.js` — статическая проверка отсутствия небезопасных DOM-паттернов в рендерере;
- `security.test.js` — проверка допустимого URL `index.html` и доверенного отправителя IPC;
- `branding.test.js` — наличие и валидность логотипа, PNG и ICO, иконка в окне и сборке.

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
  "app": { "name": "Claude Backup", "version": "1.0.0" },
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
assets/            SVG-мастер логотипа и PNG 512 px
build/             иконки приложения (ICO/PNG) для интерфейса и electron-builder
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
src/renderer/      интерфейс: index.html, styles.css, app.js, assets/
test/              модульные тесты (node --test)
.github/           CI и шаблоны issue/PR
```

Модули `scanner.js`, `manifest.js`, `restorer.js`, `cli.js`, `service.js`, `security.js` не импортируют `electron` и тестируются обычным Node.js.

## Участие в разработке

См. [CONTRIBUTING.md](CONTRIBUTING.md). История изменений — в [CHANGELOG.md](CHANGELOG.md).

## Лицензия

[MIT](LICENSE) © 2026 DaHoH666
