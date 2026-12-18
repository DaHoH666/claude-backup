'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MAX_BACKUP_BYTES } = require('./manifest');

const HELP_TEXT = [
  'Claude Backup — резервное копирование настроек Claude Code',
  '',
  'Использование:',
  '  Claude Backup.exe --backup <файл> [--all]   создать бэкап без открытия окна',
  '  Claude Backup.exe --verify <файл>           проверить целостность файла бэкапа',
  '  Claude Backup.exe --help                    показать эту справку',
  '',
  'Без --all сохраняются скиллы, плагины и MCP-серверы (как в v1).',
  'С --all дополнительно сохраняются агенты, команды, стили вывода,',
  'CLAUDE.md и проектные MCP-серверы.',
  'Восстановление из бэкапа доступно только в окне приложения.',
].join('\n');

function parseHeadlessArgs(argv) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  let mode = null;
  let file = null;
  let all = false;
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
    return { mode: 'error', error: 'Неизвестный аргумент: ' + arg };
  }
  if (help) return { mode: 'help' };
  if (mode === null) {
    if (all) return { mode: 'error', error: 'Флаг --all используется только вместе с --backup' };
    return { mode: 'none' };
  }
  if (mode === 'verify' && all) return { mode: 'error', error: 'Флаг --all используется только с --backup' };
  return { mode, file, all };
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

  if (parsed.mode === 'backup') {
    try {
      const inventory = service.scan();
      const selection = buildSelection(inventory, parsed.all);
      const { text } = await service.createBackupText(selection);
      fsImpl.writeFileSync(filePath, text, 'utf8');
      const bytes = Buffer.byteLength(text, 'utf8');
      let counts = null;
      try {
        const parsedBack = JSON.parse(text);
        counts = summarizeManifest(parsedBack);
      } catch {
        counts = null;
      }
      const lines = ['Бэкап сохранён: ' + filePath + ' (' + bytes + ' байт)'];
      if (counts) lines.push('Состав: ' + formatCounts(counts));
      if (inventory.warnings && inventory.warnings.length > 0) {
        lines.push('Предупреждения сканирования:');
        for (const w of inventory.warnings) lines.push('  - ' + w);
      }
      return { exitCode: 0, output: lines };
    } catch (err) {
      return { exitCode: 1, output: ['Ошибка: не удалось создать бэкап: ' + (err && err.message ? err.message : String(err))] };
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
    return { exitCode: 1, output: ['Ошибка: не удалось прочитать файл: ' + (err && err.message ? err.message : String(err))] };
  }
  let parsedFile;
  try {
    parsedFile = JSON.parse(text);
  } catch (err) {
    return { exitCode: 1, output: ['Ошибка: не удалось прочитать файл: ' + err.message] };
  }
  if (parsedFile && parsedFile.format === 'claude-backup-encrypted') {
    return { exitCode: 1, output: ['Ошибка: файл зашифрован паролем — проверка без пароля невозможна'] };
  }
  const res = service.openBackup(text);
  if (!res.ok) return { exitCode: 1, output: ['Ошибка: ' + res.error] };

  const lines = [];
  const counts = summarizeManifest(res.manifest);
  lines.push('Файл: ' + filePath);
  lines.push('Формат: v' + res.manifest.formatVersion + (res.manifest.createdAt ? ', создан ' + res.manifest.createdAt : ''));
  lines.push('Состав: ' + formatCounts(counts));
  let bad = false;
  if (res.integrity && res.integrity.present) {
    if (res.integrity.valid) {
      lines.push('Контрольная сумма SHA-256: совпадает');
    } else {
      bad = true;
      lines.push('Контрольная сумма SHA-256: НЕ СОВПАДАЕТ — файл мог быть изменён или повреждён');
      lines.push('  ожидалось: ' + res.integrity.expected);
      lines.push('  получено:  ' + res.integrity.actual);
    }
  } else {
    lines.push('Контрольная сумма: отсутствует (файл формата v1 или создан сторонним инструментом)');
  }
  for (const w of res.warnings || []) {
    if (!/Контрольная сумма не совпадает/.test(w)) lines.push('Предупреждение: ' + w);
  }
  lines.push(bad ? 'Проверка не пройдена' : 'Проверка пройдена');
  return { exitCode: bad ? 1 : 0, output: lines };
}

module.exports = { parseHeadlessArgs, runHeadless, buildSelection, summarizeManifest, HELP_TEXT };
