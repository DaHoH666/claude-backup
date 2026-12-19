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
  <a href="https://github.com/DaHoH666/claude-backup/releases/download/v1.2.1/Claude-Backup-1.2.1-win-x64.exe"><img src="https://img.shields.io/badge/%D1%81%D0%BA%D0%B0%D1%87%D0%B0%D1%82%D1%8C-EXE%20%D0%B4%D0%BB%D1%8F%20Windows-6d8bff?style=for-the-badge&logo=windows11&logoColor=white" alt="Скачать EXE для Windows"></a>
</p>

<p align="center">
  <a href="https://dahoh666.github.io/claude-backup/">
    <img src="docs/screenshots/cb-01-backup.png" width="880" alt="Claude Backup: экран «Бэкап» со списками скиллов, плагинов и MCP-серверов">
  </a>
</p>

<p align="center">
  <img src="docs/assets/flow-cb.svg" width="960" alt="Как работает Claude Backup: этот компьютер, один JSON-файл, проверка файла, новый компьютер">
</p>

Десктопное приложение для Windows, которое сохраняет установленные скиллы, агенты, команды, стили вывода, `CLAUDE.md`, плагины, маркетплейсы и MCP-серверы Claude Code в один переносимый JSON-файл (при желании — зашифрованный паролем) и восстанавливает их на другом компьютере штатными командами Claude Code CLI.

- **Платформа:** Windows 10/11 x64 (основная); модули ядра не зависят от Electron и тестируются на Node.js
- **Стек:** Electron 45, ванильный JavaScript без бандлера, встроенные модули Node.js, `node --test`
- **Лицензия:** [MIT](LICENSE)
- **Сайт проекта:** [dahoh666.github.io/claude-backup](https://dahoh666.github.io/claude-backup/) — пошаговое восстановление, галерея экранов и загрузка

> Проект не связан с Anthropic. Claude и Claude Code — продукты Anthropic.

## Скачать

| Платформа | Файл | Размер | SHA-256 |
| --- | --- | --- | --- |
| Windows 10/11 x64 | [`Claude-Backup-1.2.1-win-x64.exe`](https://github.com/DaHoH666/claude-backup/releases/download/v1.2.1/Claude-Backup-1.2.1-win-x64.exe) | ≈ 106 МБ | `93525D9421EEF8E718B9FAAFF5A61ADD532EF68B7E895DFF003F0795599C6796` |

Проверить файл после скачивания:

```powershell
Get-FileHash .\Claude-Backup-1.2.1-win-x64.exe -Algorithm SHA256
```

## Скриншоты

| Бэкап | Сохранение файла |
| --- | --- |
| ![Экран «Бэкап»: скиллы, плагины, MCP-серверы и другие группы пунктов](docs/screenshots/cb-01-backup.png) | ![Нижняя часть экрана бэкапа: шифрование паролем (AES-256-GCM + scrypt) и кнопка «Сохранить бэкап…»](docs/screenshots/cb-02-backup-save.png) |
| **Восстановление: проверка файла** | **Восстановление: план и конфликт** |
| ![Экран восстановления: сводка файла, совпадение контрольной суммы SHA-256 и группы плана](docs/screenshots/cb-03-restore-preview.png) | ![Конец плана восстановления: конфликт MCP-сервера github с галочкой «Заменить MCP-сервер», параметры и кнопка «Восстановить»](docs/screenshots/cb-04-restore-plan.png) |
| **Восстановление: журнал и отчёт** | **О программе** |
| ![Журнал восстановления с командами Claude CLI и началом отчёта: восстановлено 12, пропущено 12, ошибок 0](docs/screenshots/cb-05-restore-log.png) | ![Окно «О программе»: версия 1.2.1, формат бэкапа v2, проверка обновлений и копирование диагностики](docs/screenshots/cb-06-about.png) |

## Возможности

- **Бэкап в один файл.** Сканирует `~/.claude` и `~/.claude.json` только на чтение и собирает `claude-backup-YYYY-MM-DD.json` (формат v2) с выбранными пунктами:
  - отдельные скиллы (`~/.claude/skills/<name>/`) вместе с их файлами (base64);
  - агенты (`~/.claude/agents/*.md`), команды (`~/.claude/commands/`, включая вложенные папки) и стили вывода (`~/.claude/output-styles/*.md`);
  - глобальный `CLAUDE.md` (`~/.claude/CLAUDE.md`) — помечен в интерфейсе как потенциально личный;
  - плагины из `~/.claude/plugins/installed_plugins.json` с состоянием «включён/выключен» (учитываются user- и project-scope настройки);
  - маркетплейсы из `known_marketplaces.json` и `extraKnownMarketplaces` (кроме встроенного `anthropic-plugin-directory`);
  - user-scope MCP-серверы из `~/.claude.json` и проектные MCP-серверы (`.mcp.json` и `mcpServers` проектов в `~/.claude.json`).
  - Симлинки пропускаются и попадают в предупреждения сканирования.
- **Контрольная сумма и шифрование.** Файл v2 подписывается SHA-256 (`integrity`) и проверяется при открытии: при несовпадении приложение предупреждает, что файл мог быть изменён или повреждён. По желанию бэкап шифруется паролем: AES-256-GCM + scrypt (встроенный `crypto` Node.js, без сторонних библиотек). Файлы формата v1 по-прежнему открываются.
- **Предпросмотр восстановления (dry-run).** До любых действий показывается план по каждому пункту: «будет установлено», «уже есть — пропуск», «конфликт» или «замена». Предпросмотр ничего не меняет на диске.
- **Ручное разрешение конфликтов.** Для каждого агента, команды, стиля вывода и `CLAUDE.md` можно отдельно включить замену существующего файла. MCP-сервер с тем же именем, но другим определением, заменяется только по явной галочке «Заменить MCP-сервер» (с подтверждением): `claude mcp remove`, затем `claude mcp add-json`.
- **Удобное восстановление.** Перетащите файл бэкапа в окно, выберите нужные пункты кнопками «Выбрать все / Снять все» (со счётчиками по группам), а между шагами восстановление можно отменить. Готовый отчёт сохраняется в файл или копируется в буфер обмена.
- **Тихий режим для расписания.** `Claude Backup.exe --backup <файл> [--all]` создаёт бэкап без окна (например, из планировщика задач), `--verify <файл>` проверяет файл и контрольную сумму. Восстановление доступно только в интерактивном окне.
- **Понятный отчёт.** Построчный лог команд (MCP-определения маскируются) и итог: восстановлено / пропущено / ошибок / отменено. Повторное восстановление идемпотентно.
- **Безопасная работа с существующими данными.** Скилл, который уже есть на целевом ПК, пропускается; заменяется только по явной галочке «Перезаписывать существующие скиллы». Чужие MCP-серверы с тем же именем и другим определением не перезаписываются — фиксируется конфликт. `settings.json` и `~/.claude.json` напрямую не редактируются.
- **О программе и диагностика.** Экран «О программе» показывает версию приложения и по нажатию проверяет обновления через GitHub Releases API (без автоскачивания). Кнопка «Скопировать диагностику для багрепорта» собирает версии приложения, ОС и Claude CLI, пути и коды последних ошибок — без ключей и содержимого MCP-серверов.
- **Дизайн Liquid Glass.** Тёмная «стеклянная» тема с размытием, плавающими бликами и поддержкой системной настройки «Уменьшение движения».
- **Собственный логотип и иконка.** Круговой значок восстановления вокруг точки-снимка; SVG-мастер и готовые PNG/ICO в репозитории, анимированная версия `assets/logo-animated.svg` используется в README, на сайте и в шапке самого приложения.

## Установка и запуск из исходников

Нужны Node.js 22.12+ и npm (CI проверяет Node 22 и 24; `@electron/asar` 4 и `tar` 8 из `overrides` требуют Node >= 22.12).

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

Готовый файл: `dist\Claude-Backup-1.2.1-win-x64.exe` — портативный однофайловый EXE для Windows x64. Сборка не подписана сертификатом кода (`signExecutable: false`), поэтому SmartScreen при первом запуске может предупредить о неизвестном издателе.

Перерисовать иконки из `assets/logo.svg`:

```powershell
npm run icon
```

Скрипт обновляет `src/renderer/assets/logo.svg` и `src/renderer/assets/icon.png`, копирует анимированный `src/renderer/assets/logo-animated.svg`, а также пишет `build/icon.png`, `build/icon.ico` (16–256 px) и `assets/logo-512.png`.

## Тесты

```powershell
npm test
```

190 модульных тестов (`node --test`):

- `scanner.test.js` — сканирование скиллов, плагинов (user/project scope, выключенные), маркетплейсов и MCP на временных фикстурах, ограниченное чтение файлов, предупреждения о симлинках;
- `manifest.test.js` — создание и валидация манифеста: формат, имена, path traversal, зарезервированные имена Windows и хвостовые точки/пробелы, лимиты размера и количества, глубокий JSON и опасные ключи, локальность путей проектов, контрольная сумма;
- `restorer.test.js` — план и выполнение восстановления: порядок шагов, пропуск встроенного маркетплейса, project → user, пропуск/перезапись скиллов (без учёта регистра), защита от выхода через junction, атомарная запись с откатом, MCP через stdin, маскирование лога;
- `v2.test.js` — формат v2: агенты, команды, стили вывода, `CLAUDE.md`, проектные MCP, контрольная сумма, предпросмотр плана, выборочная замена файлов и MCP, отмена восстановления, защита путей при записи;
- `crypto.test.js` — шифрование бэкапа паролем (AES-256-GCM + scrypt), неверный пароль, повреждённый шифротекст, валидация контейнера и параметров KDF, лимиты размера, асинхронный scrypt;
- `headless.test.js` — тихий режим `--backup` / `--verify`, `--force`, отказ от перезаписи, атомарная запись, лимит 96 МБ, разбор аргументов, коды выхода, проверка контрольной суммы (в т. ч. отсутствие `integrity` в v2), очистка вывода от управляющих символов;
- `about.test.js` — сравнение версий, потоковая проверка обновлений через GitHub API с лимитом ответа, фильтр внешних ссылок, диагностика без секретов и с маскировкой домашней папки;
- `cli.test.js` — поиск и запуск Claude CLI (включая `.cmd`-обёртку через `cmd.exe /d /s /c`), разбор версии, таймаут с завершением дерева процессов, лимиты вывода и ввода, вызовы без shell-строки;
- `ipc.test.js` — обработчики IPC главного процесса: происхождение открытого бэкапа и устаревшие id, локальность путей (`open-dropped`, проектные MCP), атомарная запись и ограниченное чтение, санитизация ошибок, подтверждение замены MCP без определения сервера;
- `preload.test.js` — узкий мост `contextBridge`: состав API, передача id вместо манифеста, получение пути перетащенного файла через `webUtils.getPathForFile`;
- `service.test.js` — сквозные сценарии сервиса, включая пустой целевой ПК и отсутствие CLI, лимиты списков восстановления;
- `renderer.test.js` — статическая проверка отсутствия небезопасных DOM-паттернов в рендерере, форматирование отчёта/плана/сообщений целостности, сброс состояния и опции предпросмотра;
- `security.test.js` — проверка допустимого URL `index.html` и доверенного отправителя IPC;
- `branding.test.js` — наличие и валидность логотипа, PNG и ICO (размеры и кадры), иконка в окне и сборке.

CI (`.github/workflows/ci.yml`) запускает тесты на Windows с Node 22 и 24; CodeQL (`.github/workflows/codeql.yml`) проверяет JavaScript/TypeScript расширенным набором правил; Dependabot (`.github/dependabot.yml`) раз в неделю проверяет обновления npm-зависимостей и GitHub Actions.

## Как пользоваться

1. **Бэкап.** При открытии приложение сканирует установленное. Отметьте нужные группы и пункты (кнопки «Выбрать все / Снять все» помогают с группами), при желании включите шифрование паролем, нажмите «Сохранить бэкап…» и выберите файл.
2. **Восстановление.** Откройте файл бэкапа кнопкой или перетащите его в окно. Приложение проверит формат и контрольную сумму, покажет предупреждения (например, о несовпадении SHA-256) и построит план: что будет установлено, что уже есть и будет пропущено, где конфликт. Для файлов и MCP-серверов с конфликтом можно явно включить замену. Затем нажмите «Восстановить»; между шагами операцию можно отменить.
3. **Отчёт.** По завершении отчёт можно сохранить в `.txt` или скопировать. Ошибка одного пункта не останавливает остальные — она попадёт в итоговый отчёт.

Без установленного Claude Code CLI восстановление недоступно: приложение сообщает об этом и ничего не меняет на диске.

### Тихий режим для расписания

Установленный EXE (и `npm start -- …` из исходников) поддерживает режимы без окна:

```powershell
# Базовый бэкап: скиллы, плагины, маркетплейсы и MCP (как в 1.1.0)
.\Claude-Backup-1.2.1-win-x64.exe --backup D:\backup\claude.json

# Полный бэкап формата v2: + агенты, команды, стили вывода, CLAUDE.md, проектные MCP
.\Claude-Backup-1.2.1-win-x64.exe --backup D:\backup\claude-full.json --all

# Перезаписать существующий файл (например, из планировщика задач)
.\Claude-Backup-1.2.1-win-x64.exe --backup D:\backup\claude-full.json --all --force

# Проверить файл и контрольную сумму, ничего не изменяя
.\Claude-Backup-1.2.1-win-x64.exe --verify D:\backup\claude-full.json
```

- `--backup <файл>` — без `--all` сохраняет базовый состав (скиллы, плагины, маркетплейсы, user-MCP), с `--all` — полный состав v2 (дополнительно агенты, команды, стили вывода, `CLAUDE.md`, проектные MCP). Зашифрованные файлы в тихом режиме не создаются и не открываются (нужен пароль).
- Существующий файл **не перезаписывается** без явного `--force` (код выхода `1`, сообщение с подсказкой) — так ночной запуск по расписанию не затрёт зашифрованный или более полный бэкап. Запись атомарная: файл пишется во временный рядом и переименовывается только после успешной записи; размер проверяется по лимиту 96 МБ до записи.
- `--verify <файл>` — печатает формат, дату, состав и результат проверки SHA-256; код выхода `0` — проверка пройдена, `1` — ошибка, несовпадение или отсутствие контрольной суммы в файле v2, `2` — неверные аргументы. Поля из файла и сообщения об ошибках очищаются от управляющих символов и ANSI-кодов.
- Приложение собрано как GUI-приложение, поэтому вывод в консоль удобно перенаправлять в файл или лог планировщика: `> backup.log 2>&1`.
- Восстановление намеренно доступно только в интерактивном окне с подтверждением плана.

### Формат файла бэкапа

Формат v2 (файлы v1 по-прежнему открываются):

```json
{
  "format": "claude-backup",
  "formatVersion": 2,
  "createdAt": "2026-12-18T10:00:00.000Z",
  "app": { "name": "Claude Backup", "version": "1.2.1" },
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
  "agents": [
    { "name": "reviewer", "files": [ { "path": "reviewer.md", "encoding": "base64", "data": "IyBSZXZp..." } ] }
  ],
  "commands": [
    { "name": "git/commit", "files": [ { "path": "git/commit.md", "encoding": "base64", "data": "IyBDb21t..." } ] }
  ],
  "outputStyles": [
    { "name": "concise", "files": [ { "path": "concise.md", "encoding": "base64", "data": "IyBDb25j..." } ] }
  ],
  "claudeMd": {
    "personal": true,
    "files": [ { "path": "CLAUDE.md", "encoding": "base64", "data": "IyBNb2kg..." } ]
  },
  "projectMcpServers": [
    { "projectPath": "D:\\work\\project", "source": "mcp-json", "name": "local-db",
      "definition": { "command": "npx", "args": ["my-mcp"] } }
  ],
  "mcpServers": {
    "context7": { "type": "http", "url": "https://mcp.context7.com/mcp" }
  },
  "integrity": { "algorithm": "sha256", "digest": "…64 hex…" }
}
```

- `integrity` — SHA-256 канонического JSON манифеста без поля `integrity`; при открытии файла с несовпадением или отсутствием суммы выводится предупреждение, а `--verify` для файла v2 без суммы или с несовпадением завершается с ошибкой.
- Зашифрованный файл — JSON-конверт `{"format":"claude-backup-encrypted",…}`: `scrypt` (N=2^15, r=8, p=1) выводит 32-байтовый ключ из пароля, `AES-256-GCM` шифрует манифест; соль и IV случайные. Пароль не хранится и не восстанавливается. Принимаются только точные параметры KDF (N=32768, r=8, p=1); scrypt выполняется асинхронно.
- `claudeMd` помечен `"personal": true`: глобальный `CLAUDE.md` может содержать личные инструкции.
- `projectMcpServers` восстанавливаются через `claude mcp add-json` с `cwd` проекта: `.mcp.json` → scope `project`, запись в `~/.claude.json` → scope `local`. Допускаются только локальные абсолютные пути проектов (без UNC и `..`); если папки проекта нет, шаг пропускается.
- Ограничения: распакованный объём скиллов — не более 50 МБ, размер файла бэкапа — не более 96 МБ (проверяется до чтения файла, при разборе и до записи в тихом режиме). Дополнительно ограничены количество пунктов (до 8 000), файлов (до 10 000), MCP-серверов (до 1 000, до 1 МБ каждый), глубина JSON (64) и число узлов.

> **Важно:** файл бэкапа может содержать конфигурацию MCP-серверов как есть, включая токены и заголовки авторизации, содержимое скиллов и личный `CLAUDE.md`. Храните файл бэкапа как секрет, не публикуйте его и по возможности шифруйте паролем.

## Безопасность

Меры защиты, модель угроз и результаты аудита описаны в [SECURITY.md](SECURITY.md). Кратко:

- рендерер изолирован: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `app.enableSandbox()`, строгий CSP, запрет навигации, новых окон, `webview` и запросов разрешений;
- каждый IPC-обработчик проверяет, что вызов пришёл из главного фрейма окна приложения с точным URL `index.html`;
- открытый бэкап хранится в главном процессе под непрозрачным id: рендерер не может подменить манифест между предпросмотром и восстановлением; путь перетащенного файла определяется в preload и принимается только как локальный абсолютный путь (без UNC, устройств и `..`);
- данные файла бэкапа валидируются до любых действий (формат, лимиты размера/количества/глубины, опасные ключи, зарезервированные имена Windows, хвостовые точки/пробелы); пути скиллов и файлов защищены от выхода за пределы папки, в том числе через junction; проектные MCP — только локальные пути;
- восстановление пишет файлы атомарно (временный файл, резервная копия, откат при ошибке), отчёты сохраняются атомарно с правами `0600`; в тихом режиме существующий файл не перезаписывается без `--force`;
- Claude CLI запускается только через `spawn` с массивом аргументов (`shell: false`), `where.exe` — из `System32`, для `.cmd`-обёрток — `cmd.exe /d /s /c` с `chcp 65001`; MCP-определение передаётся через stdin; вывод и ввод CLI ограничены;
- диагностика маскирует домашнюю папку и секреты (`sk-…`, `Bearer …`, токены в URL и параметрах); ошибки IPC отдаются без фрагментов содержимого файла;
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
  main.js          окно, жизненный цикл, проверки доступа к окну
  ipc.js           обработчики IPC, происхождение открытого бэкапа, атомарная запись, диалоги
  security.js      проверка допустимого URL и доверенного отправителя IPC
  preload.js       мост contextBridge
  cli.js           поиск и запуск Claude CLI
  scanner.js       чтение инвентаря ~/.claude (только чтение)
  manifest.js      создание, сериализация и валидация манифеста, контрольная сумма
  restorer.js      план и выполнение восстановления
  crypto.js        шифрование бэкапа паролем (AES-256-GCM + scrypt)
  headless.js      тихий режим --backup / --verify
  about.js         версия, проверка обновлений, диагностика
  service.js       связывание модулей без Electron (удобно для тестов)
src/renderer/      интерфейс: index.html, styles.css, app.js, assets/ (логотипы и иконка)
test/              модульные тесты (node --test)
.github/           CI, CodeQL, Dependabot и шаблоны issue/PR
```

Модули `scanner.js`, `manifest.js`, `restorer.js`, `crypto.js`, `headless.js`, `about.js`, `cli.js`, `service.js`, `security.js`, `ipc.js` не импортируют `electron` и тестируются обычным Node.js.

## Участие в разработке

См. [CONTRIBUTING.md](CONTRIBUTING.md). История изменений — в [CHANGELOG.md](CHANGELOG.md).

## Лицензия

[MIT](LICENSE) © 2026 DaHoH666
