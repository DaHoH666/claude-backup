'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MAX_BACKUP_BYTES } = require('./manifest');

const HELP_TEXT = [
  'Claude Backup — резервное копирование настроек Claude Code',
  '',
  'Использование:',
  '  Claude Backup.exe --backup <файл> [--all] [--force]   создать бэкап без открытия окна',
  '  Claude Backup.exe --verify <файл>                    проверить целостность файла бэкапа',
  '  Claude Backup.exe --help                             показать эту справку',
  '',
  'Без --all сохраняются скиллы, плагины и MCP-серверы (как в v1).',
  'С --all дополнительно сохраняются агенты, команды, стили вывода,',
  'CLAUDE.md и проектные MCP-серверы.',
  'По умолчанию --backup не перезаписывает существующий файл;',
  'для перезаписи укажите --force.',
  'Восстановление из бэкапа доступно только в окне приложения.',
].join('\n');

const MAX_PATH_PRINT = 1024;

function sanitizeText(value, maxLength = 500) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Управляющие символы (включая ANSI-последовательности, \r и \n) не должны
  // попадать в вывод терминала: иначе данные файла могут подделать строки отчёта.
  text = text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, ' ');
  text = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  if (text.length > maxLength) text = text.slice(0, maxLength) + '…';
  return text.trim();
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function safeCreatedAt(value) {
  if (typeof value !== 'string' || value.length > 40 || !ISO_DATE_RE.test(value)) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return value;
}

function parseHeadlessArgs(argv) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  let mode = null;
  let file = null;
  let all = false;
  let force = false;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h' || arg === '/?') {
      help = true;
      continue;
    }
    if (arg === '--all') {
      all = true;
      continue;
    }
    if (arg === '--force') {
      force = true;
      continue;
    }
    if (arg === '--backup' || arg === '--verify' || arg.startsWith('--backup=') || arg.startsWith('--verify=')) {
      if (mode !== null) return { mode: 'error', error: 'Укажите только один режим: --backup или --verify' };
      let value;
      if (arg.startsWith('--backup=')) {
        mode = 'backup';
        value = arg.slice('--backup='.length);
      } else if (arg.startsWith('--verify=')) {
        mode = 'verify';
        value = arg.slice('--verify='.length);
      } else {
        mode = arg.slice(2);
        value = args[i + 1];
        i += 1;
      }
      if (typeof value !== 'string' || value.trim() === '' || value.startsWith('--')) {
        return { mode: 'error', error: 'Не указан путь к файлу для ' + (mode === 'backup' ? '--backup' : '--verify') };
      }
      file = value;
      continue;
    }
    return { mode: 'error', error: 'Неизвестный аргумент: ' + sanitizeText(arg, 200) };
  }
  if (help) return { mode: 'help' };
  if (mode === null) {
    if (all) return { mode: 'error', error: 'Флаг --all используется только вместе с --backup' };
    if (force) return { mode: 'error', error: 'Флаг --force используется только вместе с --backup' };
    return { mode: 'none' };
  }
  if (mode === 'verify' && all) return { mode: 'error', error: 'Флаг --all используется только с --backup' };
  if (mode === 'verify' && force) return { mode: 'error', error: 'Флаг --force используется только с --backup' };
  return { mode, file, all, force };
}

function summarizeManifest(manifest) {
  const mcp = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
  const count = (v) => (Array.isArray(v) ? v.length : 0);
  return {
    skills: count(manifest.skills),
    plugins: count(manifest.plugins),
    marketplaces: count(manifest.marketplaces),
    mcpServers: Object.keys(mcp).length,
    agents: count(manifest.agents),
    commands: count(manifest.commands),
    outputStyles: count(manifest.outputStyles),
    claudeMd: manifest.claudeMd ? 1 : 0,
    projectMcpServers: count(manifest.projectMcpServers),
  };
}

function formatCounts(counts) {
  return (
    'скиллов: ' + counts.skills +
    ', плагинов: ' + counts.plugins +
    ', маркетплейсов: ' + counts.marketplaces +
    ', MCP-серверов: ' + counts.mcpServers +
    ', агентов: ' + counts.agents +
    ', команд: ' + counts.commands +
    ', стилей вывода: ' + counts.outputStyles +
    ', CLAUDE.md: ' + (counts.claudeMd ? 'да' : 'нет') +
    ', проектных MCP: ' + counts.projectMcpServers
  );
}

function buildSelection(inventory, all) {
  const inv = inventory || {};
  const selection = {
    skillNames: (inv.skills || []).map((s) => s.name),
    pluginIds: (inv.plugins || []).map((p) => p.id),
    mcpNames: Object.keys(inv.mcpServers || {}),
  };
  if (all) {
    selection.agentNames = (inv.agents || []).map((a) => a.name);
    selection.commandNames = (inv.commands || []).map((c) => c.name);
    selection.outputStyleNames = (inv.outputStyles || []).map((o) => o.name);
    selection.includeClaudeMd = Boolean(inv.claudeMd);
    selection.projectMcpPaths = Array.from(new Set((inv.projectMcpServers || []).map((e) => e.projectPath)));
  } else {
    selection.agentNames = [];
    selection.commandNames = [];
    selection.outputStyleNames = [];
    selection.includeClaudeMd = false;
    selection.projectMcpPaths = [];
  }
  return selection;
}

function writeAtomic(fsImpl, filePath, text) {
  const hasAtomic =
    typeof fsImpl.openSync === 'function' &&
    typeof fsImpl.writeSync === 'function' &&
    typeof fsImpl.closeSync === 'function' &&
    typeof fsImpl.renameSync === 'function';
  if (!hasAtomic) {
    fsImpl.writeFileSync(filePath, text, 'utf8');
    return;
  }
  const suffix = process.pid + '-' + Math.random().toString(16).slice(2, 10);
  const tmp = filePath + '.tmp-' + suffix;
  let fd = null;
  try {
    fd = fsImpl.openSync(tmp, 'wx', 0o600);
    const buf = Buffer.from(text, 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      const written = fsImpl.writeSync(fd, buf, offset, buf.length - offset);
      if (!Number.isInteger(written) || written <= 0) throw new Error('не удалось записать файл');
      offset += written;
    }
    if (typeof fsImpl.fsyncSync === 'function') {
      try { fsImpl.fsyncSync(fd); } catch {}
    }
    fsImpl.closeSync(fd);
    fd = null;
    fsImpl.renameSync(tmp, filePath);
  } catch (err) {
    if (fd !== null) {
      try { fsImpl.closeSync(fd); } catch {}
    }
    try { fsImpl.unlinkSync(tmp); } catch {}
    throw err;
  }
}

async function runHeadless(argv, deps) {
  const parsed = parseHeadlessArgs(argv);
  if (parsed.mode === 'none') return { exitCode: 0, output: [], noop: true };
  if (parsed.mode === 'help') return { exitCode: 0, output: [HELP_TEXT] };
  if (parsed.mode === 'error') return { exitCode: 2, output: ['Ошибка: ' + parsed.error, HELP_TEXT] };

  const fsImpl = (deps && deps.fsImpl) || fs;
  const pathImpl = (deps && deps.pathImpl) || path;
  const service = deps && deps.service;
  let filePath;
  try {
    if (/[\u0000-\u001f\u007f]/.test(parsed.file)) throw new Error('некорректный путь');
    filePath = pathImpl.resolve(parsed.file);
  } catch {
    return { exitCode: 2, output: ['Ошибка: некорректный путь к файлу'] };
  }
  const displayPath = sanitizeText(filePath, MAX_PATH_PRINT);

  if (parsed.mode === 'backup') {
    const existsSync = typeof fsImpl.existsSync === 'function' ? fsImpl.existsSync.bind(fsImpl) : fs.existsSync;
    try {
      if (existsSync(filePath)) {
        if (!parsed.force) {
          return {
            exitCode: 1,
            output: [
              'Ошибка: файл уже существует: ' + displayPath,
              'Укажите --force, чтобы перезаписать его.',
            ],
          };
        }
        let existingStat = null;
        try { existingStat = fsImpl.statSync(filePath); } catch {}
        if (existingStat && typeof existingStat.isFile === 'function' && !existingStat.isFile()) {
          return { exitCode: 1, output: ['Ошибка: путь занят не файлом: ' + displayPath] };
        }
      }
      const inventory = service.scan();
      const selection = buildSelection(inventory, parsed.all);
      const { text } = await service.createBackupText(selection);
      if (typeof text !== 'string') throw new Error('сервис вернул некорректные данные');
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > MAX_BACKUP_BYTES) {
        return { exitCode: 1, output: ['Ошибка: бэкап слишком большой: ' + bytes + ' байт превышает лимит ' + MAX_BACKUP_BYTES + ' байт'] };
      }
      writeAtomic(fsImpl, filePath, text);
      let counts = null;
      try {
        const parsedBack = JSON.parse(text);
        counts = summarizeManifest(parsedBack);
      } catch {
        counts = null;
      }
      const lines = ['Бэкап сохранён: ' + displayPath + ' (' + bytes + ' байт)'];
      if (counts) lines.push('Состав: ' + formatCounts(counts));
      if (inventory.warnings && inventory.warnings.length > 0) {
        lines.push('Предупреждения сканирования:');
        for (const w of inventory.warnings) lines.push('  - ' + sanitizeText(w, 500));
      }
      return { exitCode: 0, output: lines };
    } catch (err) {
      const code = err && err.code;
      if (code === 'BACKUP_TOO_LARGE') {
        return { exitCode: 1, output: ['Ошибка: ' + sanitizeText(err.message, 500)] };
      }
      const message = sanitizeText(err && err.message ? err.message : String(err), 500);
      return { exitCode: 1, output: ['Ошибка: не удалось создать бэкап: ' + message] };
    }
  }

  // verify
  let text;
  try {
    const stat = fsImpl.statSync(filePath);
    if (!stat.isFile()) return { exitCode: 1, output: ['Ошибка: это не файл бэкапа'] };
    if (stat.size > MAX_BACKUP_BYTES) {
      return { exitCode: 1, output: ['Ошибка: файл бэкапа слишком большой (лимит ' + MAX_BACKUP_BYTES + ' байт)'] };
    }
    text = fsImpl.readFileSync(filePath, 'utf8');
  } catch (err) {
    return { exitCode: 1, output: ['Ошибка: не удалось прочитать файл' + (err && err.code ? ' (' + sanitizeText(err.code, 40) + ')' : '')] };
  }
  if (typeof text !== 'string') {
    return { exitCode: 1, output: ['Ошибка: не удалось прочитать файл'] };
  }
  let parsedFile;
  try {
    parsedFile = JSON.parse(text);
  } catch {
    return { exitCode: 1, output: ['Ошибка: не удалось прочитать файл: некорректный JSON'] };
  }
  if (parsedFile && parsedFile.format === 'claude-backup-encrypted') {
    return { exitCode: 1, output: ['Ошибка: файл зашифрован паролем — проверка без пароля невозможна'] };
  }
  const res = service.openBackup(text);
  if (!res.ok) return { exitCode: 1, output: ['Ошибка: ' + sanitizeText(res.error, 500)] };

  const lines = [];
  const counts = summarizeManifest(res.manifest);
  const createdAt = safeCreatedAt(res.manifest.createdAt);
  const manifestVersion = Number.isInteger(res.manifest.formatVersion) ? res.manifest.formatVersion : 1;
  lines.push('Файл: ' + displayPath);
  lines.push('Формат: v' + manifestVersion + (createdAt ? ', создан ' + createdAt : ''));
  lines.push('Состав: ' + formatCounts(counts));
  let bad = false;
  if (res.integrity && res.integrity.present) {
    if (res.integrity.valid) {
      lines.push('Контрольная сумма SHA-256: совпадает');
    } else {
      bad = true;
      lines.push('Контрольная сумма SHA-256: НЕ СОВПАДАЕТ — файл мог быть изменён или повреждён');
      lines.push('  ожидалось: ' + sanitizeText(res.integrity.expected, 128));
      lines.push('  получено:  ' + sanitizeText(res.integrity.actual, 128));
    }
  } else if (manifestVersion >= 2) {
    bad = true;
    lines.push('Контрольная сумма SHA-256: отсутствует (файл формата v' + manifestVersion + ')');
  } else {
    lines.push('Контрольная сумма: отсутствует (файл формата v1 или создан сторонним инструментом)');
  }
  for (const w of res.warnings || []) {
    if (!/Контрольная сумма не совпадает/.test(w)) lines.push('Предупреждение: ' + sanitizeText(w, 500));
  }
  lines.push(bad ? 'Проверка не пройдена' : 'Проверка пройдена');
  return { exitCode: bad ? 1 : 0, output: lines };
}

module.exports = { parseHeadlessArgs, runHeadless, buildSelection, summarizeManifest, HELP_TEXT, sanitizeText };
