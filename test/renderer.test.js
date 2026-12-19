'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/renderer/app.js');

test('formatScanWarnings перечисляет предупреждения сканирования', () => {
  const text = app.formatScanWarnings([
    'Скилл s: пропущен симлинк link.txt',
    'Не удалось прочитать x',
  ]);
  assert.match(text, /Предупреждения сканирования/);
  assert.ok(text.includes('Скилл s: пропущен симлинк link.txt'));
  assert.ok(text.includes('Не удалось прочитать x'));
});

test('renderBackupWarnings показывает предупреждения с классом warn', () => {
  const el = { className: 'result', textContent: '' };
  const shown = app.renderBackupWarnings(el, ['первое', 'второе']);
  assert.equal(shown, true);
  assert.equal(el.className, 'result warn');
  assert.ok(el.textContent.includes('первое'));
  assert.ok(el.textContent.includes('второе'));
});

test('glassSpot переводит позицию курсора в проценты внутри панели', () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };
  assert.deepEqual(app.glassSpot(150, 75, rect), { x: 25, y: 25 });
});

test('glassSpot ограничивает блик пределами панели и терпит пустой прямоугольник', () => {
  const rect = { left: 0, top: 0, width: 100, height: 50 };
  assert.deepEqual(app.glassSpot(-40, 90, rect), { x: 0, y: 100 });
  assert.deepEqual(app.glassSpot(200, -10, rect), { x: 100, y: 0 });
  assert.deepEqual(app.glassSpot(10, 10, { left: 0, top: 0, width: 0, height: 0 }), { x: 50, y: 0 });
});

test('renderBackupWarnings ничего не делает без предупреждений', () => {
  const el = { className: 'result', textContent: 'Бэкап сохранён' };
  const shown = app.renderBackupWarnings(el, []);
  assert.equal(shown, false);
  assert.equal(el.className, 'result');
  assert.equal(el.textContent, 'Бэкап сохранён');
});

test('previewStatusMeta: подписи статусов плана восстановления', () => {
  assert.deepEqual(app.previewStatusMeta({ status: 'install' }), { text: 'будет установлено', cls: 'badge-on' });
  assert.deepEqual(app.previewStatusMeta({ status: 'install', replaces: true }), { text: 'замена', cls: 'badge-warn' });
  assert.deepEqual(app.previewStatusMeta({ status: 'skip', exists: true }), { text: 'уже есть — пропуск', cls: 'badge-muted' });
  assert.deepEqual(app.previewStatusMeta({ status: 'skip' }), { text: 'пропуск', cls: 'badge-muted' });
  assert.deepEqual(app.previewStatusMeta({ status: 'conflict' }), { text: 'конфликт', cls: 'badge-off' });
  assert.deepEqual(app.previewStatusMeta({ status: 'unknown' }), { text: 'unknown', cls: 'badge-muted' });
  assert.deepEqual(app.previewStatusMeta(null), { text: '', cls: 'badge-muted' });
  assert.deepEqual(app.previewStatusMeta(undefined), { text: '', cls: 'badge-muted' });
});

test('buildIntegrityMessage: совпадает, не совпадает, отсутствует, расшифрован', () => {
  const exp = 'a'.repeat(64);
  const act = 'b'.repeat(64);

  const good = app.buildIntegrityMessage({ integrity: { present: true, valid: true, expected: exp, actual: exp }, warnings: [] }, false);
  assert.equal(good.state, 'ok');
  assert.equal(good.text, 'Контрольная сумма SHA-256 совпадает — файл не изменялся');

  const bad = app.buildIntegrityMessage(
    { integrity: { present: true, valid: false, expected: exp, actual: act }, warnings: ['Контрольная сумма не совпадает: файл мог быть изменён или повреждён'] },
    false
  );
  assert.equal(bad.state, 'error');
  assert.ok(bad.text.includes('контрольная сумма SHA-256 не совпадает'));
  assert.ok(bad.text.includes('Ожидалось: ' + exp));
  assert.ok(bad.text.includes('Получено:  ' + act));
  assert.equal((bad.text.match(/не совпадает/g) || []).length, 1);

  const absent = app.buildIntegrityMessage({ integrity: { present: false, valid: null, expected: null, actual: null }, warnings: [] }, false);
  assert.equal(absent.state, 'warn');
  assert.ok(absent.text.includes('Контрольная сумма отсутствует'));
  assert.ok(absent.text.includes('целостность файла не подтверждена'));

  const extraWarn = app.buildIntegrityMessage(
    { integrity: { present: true, valid: true, expected: exp, actual: exp }, warnings: ['Версия Claude Code CLI ниже проверенной'] },
    false
  );
  assert.equal(extraWarn.state, 'warn');
  assert.ok(extraWarn.text.includes('совпадает'));
  assert.ok(extraWarn.text.includes('Версия Claude Code CLI ниже проверенной'));

  const enc = app.buildIntegrityMessage({ integrity: { present: true, valid: true, expected: exp, actual: exp }, warnings: [] }, true);
  assert.equal(enc.state, 'ok');
  assert.ok(enc.text.includes('Файл расшифрован паролем'));

  const empty = app.buildIntegrityMessage({}, false);
  assert.equal(empty.state, 'warn');
  assert.ok(empty.text.includes('отсутствует'));
});

test('validateEncryptForm проверяет пароль только при включённом шифровании', () => {
  assert.deepEqual(app.validateEncryptForm(false, '', ''), { ok: true, password: null });
  assert.deepEqual(app.validateEncryptForm(false, 'x', 'y'), { ok: true, password: null });
  assert.deepEqual(app.validateEncryptForm(true, 'short', 'short'), { ok: false, error: 'Пароль должен быть не короче 8 символов' });
  assert.deepEqual(app.validateEncryptForm(true, '', ''), { ok: false, error: 'Пароль должен быть не короче 8 символов' });
  assert.deepEqual(app.validateEncryptForm(true, 'x'.repeat(1025), 'x'.repeat(1025)), { ok: false, error: 'Слишком длинный пароль' });
  assert.deepEqual(app.validateEncryptForm(true, 'password1', 'password2'), { ok: false, error: 'Пароли не совпадают' });
  assert.deepEqual(app.validateEncryptForm(true, 'password1', 'password1'), { ok: true, password: 'password1' });
});

test('formatRestoreReport: успешный отчёт, ошибки проверки, отмена и полный отказ', () => {
  const now = new Date('2026-12-18T10:00:00.000Z');
  const okReport = {
    ok: true,
    cancelled: false,
    summary: { ok: 2, skipped: 1, failed: 0, cancelled: 0 },
    items: [
      { key: 'skill:a', label: 'Скилл a', status: 'ok', message: '' },
      { key: 'plugin:b', label: 'Плагин b', status: 'skipped', message: 'уже установлен' },
      { key: 'mcp:c', label: 'MCP-сервер c', status: 'ok', message: '' },
    ],
    verification: [{ label: 'Проверка скилла a', ok: true, detail: 'SKILL.md на месте' }],
    warnings: ['Версия CLI ниже проверенной'],
  };
  const text = app.formatRestoreReport(okReport, now);
  const lines = text.split('\n');
  assert.equal(lines[0], 'Claude Backup — отчёт о восстановлении');
  assert.equal(lines[1], 'Дата: ' + now.toLocaleString('ru-RU'));
  assert.equal(lines[2], 'Восстановлено: 2 · Пропущено: 1 · Ошибок: 0');
  assert.equal(lines[3], 'Итог: успешно');
  assert.ok(lines.includes('  [ok] Скилл a'));
  assert.ok(lines.includes('  [пропущено] Плагин b — уже установлен'));
  assert.ok(lines.includes('  [ok] MCP-сервер c'));
  assert.ok(lines.includes('Проверка:'));
  assert.ok(lines.includes('  [ok] Проверка скилла a: SKILL.md на месте'));
  assert.ok(lines.includes('Предупреждения:'));
  assert.ok(lines.includes('  - Версия CLI ниже проверенной'));

  const failedReport = {
    ok: false,
    cancelled: false,
    summary: { ok: 1, skipped: 0, failed: 1, cancelled: 0 },
    items: [
      { key: 'mcp:c', label: 'MCP-сервер c', status: 'failed', message: 'MCP-сервер с таким именем уже настроен с другим определением' },
      { key: 'skill:a', label: 'Скилл a', status: 'ok', message: '' },
    ],
    verification: [{ label: 'Проверка MCP c', ok: false, detail: 'MCP-сервер не найден или определение отличается' }],
    warnings: [],
  };
  const failed = app.formatRestoreReport(failedReport, now);
  assert.ok(failed.includes('Восстановлено: 1 · Пропущено: 0 · Ошибок: 1'));
  assert.ok(failed.includes('Итог: есть ошибки'));
  assert.ok(failed.includes('  [ошибка] MCP-сервер c — MCP-сервер с таким именем уже настроен с другим определением'));
  assert.ok(failed.includes('  [ошибка] Проверка MCP c: MCP-сервер не найден или определение отличается'));
  assert.equal(failed.includes('Предупреждения:'), false);

  const cancelledReport = {
    ok: false,
    cancelled: true,
    summary: { ok: 1, skipped: 0, failed: 0, cancelled: 2 },
    items: [
      { key: 'agents:a', label: 'Агент a', status: 'ok', message: '' },
      { key: 'agents:b', label: 'Агент b', status: 'cancelled', message: 'отменено пользователем' },
      { key: 'mcp:c', label: 'MCP-сервер c', status: 'cancelled', message: 'отменено пользователем' },
    ],
    verification: [],
    warnings: [],
  };
  const cancelled = app.formatRestoreReport(cancelledReport, now);
  assert.ok(cancelled.includes('Восстановлено: 1 · Пропущено: 0 · Ошибок: 0 · Отменено: 2'));
  assert.ok(cancelled.includes('Итог: отменено пользователем'));
  assert.ok(cancelled.includes('  [отменено] Агент b'));
  assert.ok(cancelled.includes('  [отменено] MCP-сервер c'));
  assert.equal(cancelled.includes('Проверка:'), false);

  const emptySteps = app.formatRestoreReport({ ok: true, summary: { ok: 0, skipped: 0, failed: 0 }, items: [], verification: [] }, now);
  assert.ok(emptySteps.includes('  (шагов не было)'));

  assert.equal(app.formatRestoreReport({ ok: false, error: 'Claude Code CLI не найден' }, now), 'Восстановление не выполнено: Claude Code CLI не найден');
  assert.equal(app.formatRestoreReport(null, now), 'Восстановление не выполнено: неизвестная ошибка');
});

test('buildIntegrityMessage: бэкап v2 без контрольной суммы и дедупликация предупреждений', () => {
  const v2 = app.buildIntegrityMessage(
    {
      manifest: { formatVersion: 2 },
      integrity: { present: false, valid: null, expected: null, actual: null },
      warnings: ['Контрольная сумма отсутствует: целостность файла не подтверждена'],
    },
    false
  );
  assert.equal(v2.state, 'warn');
  assert.equal(v2.text, 'Контрольная сумма отсутствует: целостность файла не подтверждена');

  const v1 = app.buildIntegrityMessage(
    {
      manifest: { formatVersion: 1 },
      integrity: { present: false, valid: null, expected: null, actual: null },
      warnings: ['Контрольная сумма отсутствует (бэкап старого формата) — целостность файла не подтверждена'],
    },
    false
  );
  assert.equal(v1.state, 'warn');
  assert.equal(
    v1.text,
    'Контрольная сумма отсутствует (бэкап старого формата) — целостность файла не подтверждена'
  );

  const withExtra = app.buildIntegrityMessage(
    {
      manifest: { formatVersion: 2 },
      integrity: { present: true, valid: false, expected: 'a', actual: 'b' },
      warnings: [
        'Контрольная сумма не совпадает: файл мог быть изменён или повреждён',
        'Версия Claude Code CLI ниже проверенной',
      ],
    },
    true
  );
  assert.equal(withExtra.state, 'error');
  assert.equal((withExtra.text.match(/не совпадает/g) || []).length, 1);
  assert.ok(withExtra.text.includes('Версия Claude Code CLI ниже проверенной'));
  assert.ok(withExtra.text.includes('Файл расшифрован паролем'));
});

test('savedChecked: сохраняет выбор пользователя при повторном сканировании', () => {
  assert.equal(app.savedChecked(null, 'skills', 'a', true), true);
  assert.equal(app.savedChecked(null, 'claudeMd', '', false), false);

  const saved = new Map([
    ['skills\u0000a', false],
    ['skills\u0000b', true],
    ['claudeMd\u0000', true],
    ['other\u0000a', false],
  ]);
  assert.equal(app.savedChecked(saved, 'skills', 'a', true), false);
  assert.equal(app.savedChecked(saved, 'skills', 'b', false), true);
  assert.equal(app.savedChecked(saved, 'claudeMd', '', false), true);
  assert.equal(app.savedChecked(saved, 'skills', 'c', true), true);
  assert.equal(app.savedChecked(saved, 'skills', 'c', false), false);
  assert.equal(app.savedChecked(saved, 'mcp', 'a', true), true);
});

test('stripLogControls: удаляет ANSI-последовательности и заменяет управляющие символы', () => {
  assert.equal(app.stripLogControls('a\u001b[31mred\u001b[0m b'), 'a red  b');
  assert.equal(app.stripLogControls('line1\nline2\u0000\tend'), 'line1 line2  end');
  assert.equal(app.stripLogControls('обычный текст'), 'обычный текст');
  assert.equal(app.stripLogControls(123), '123');
});

test('formatRestoreReport: имя файла из снимка на момент запуска и без управляющих символов', () => {
  const now = new Date('2026-12-19T12:00:00.000Z');
  const report = { ok: true, summary: { ok: 0, skipped: 0, failed: 0 }, items: [], verification: [], warnings: [] };
  const text = app.formatRestoreReport(report, now, 'backup\u001b[31m evil\u0007.json');
  const lines = text.split('\n');
  assert.equal(lines[0], 'Claude Backup — отчёт о восстановлении');
  assert.equal(lines[2], 'Файл: backup  evil .json');
  assert.equal(/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text), false);

  const empty = app.formatRestoreReport(report, now, '');
  assert.equal(empty.includes('Файл:'), false);
  const omitted = app.formatRestoreReport(report, now);
  assert.equal(omitted.includes('Файл:'), false);
});

test('renderer: статическая проверка отсутствия небезопасных DOM-паттернов', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..', 'src', 'renderer');
  const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const forbidden = [
    /\binnerHTML\b/,
    /\bouterHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write(?:ln)?\b/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\bsetTimeout\s*\(\s*['"`]/,
    /\bsetInterval\s*\(\s*['"`]/,
    /\bsetAttribute\s*\(\s*['"`]\s*on[a-z]+/i,
    /\bjavascript\s*:/i,
  ];
  for (const re of forbidden) {
    assert.equal(re.test(appSource), false, `app.js содержит запрещённый паттерн ${re}`);
    assert.equal(re.test(html), false, `index.html содержит запрещённый паттерн ${re}`);
  }
  // Только внешний скрипт с тем же origin, никаких инлайн-скриптов и обработчиков.
  const scripts = html.match(/<script\b[^>]*>/gi) || [];
  assert.ok(scripts.length >= 1, 'index.html должен подключать app.js');
  for (const tag of scripts) {
    assert.match(tag, /\bsrc="app\.js"/, tag);
    assert.equal(/\bon[a-z]+\s*=/i.test(tag), false, tag);
  }
  assert.equal(/<script\b[^>]*>[^<\s]/i.test(html), false, 'инлайн-скрипты запрещены');
  const inlineEvent = /<[a-z][^>]*\s+on(?:click|load|error|input|change|submit|keydown|keyup|keypress|mouseover|mouseout|focus|blur|drop|dragover|dragleave)\s*=/i;
  assert.equal(inlineEvent.test(html), false, 'инлайн-обработчики событий запрещены');
  // Строгий CSP без unsafe-inline / unsafe-eval и без удалённых источников.
  const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, 'CSP meta обязателен');
  const csp = cspMatch[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.equal(/unsafe-inline|unsafe-eval|https?:|\*/.test(csp), false, csp);
  assert.equal(/\sstyle\s*=\s*["']/i.test(html), false, 'инлайн-стили запрещены');
  assert.equal(/href\s*=\s*["']javascript:/i.test(html), false);
});

test('настройка «Перезаписывать все существующие скиллы» влияет на план и восстановление (CB-07)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..', 'src', 'renderer');
  const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /<span class="check-label">Перезаписывать все существующие скиллы<\/span>/);
  assert.match(html, /<input type="checkbox" id="opt-overwrite">/);
  // Изменение чекбокса пересобирает предпросмотр плана.
  assert.match(appSource, /byId\('opt-overwrite'\)\.addEventListener\('change', \(\) => requestPreview\(\)\)/);
  // Флаг передаётся и в предпросмотр, и в само восстановление.
  const uses = appSource.match(/overwriteSkills: byId\('opt-overwrite'\)\.checked === true/g) || [];
  assert.ok(uses.length >= 2, 'overwriteSkills должен читаться в collectPreviewOptions и collectRestoreOptions');
  const previewFn = appSource.slice(appSource.indexOf('function collectPreviewOptions'), appSource.indexOf('async function requestPreview'));
  const restoreFn = appSource.slice(appSource.indexOf('function collectRestoreOptions'), appSource.indexOf('async function onRestore'));
  assert.match(previewFn, /overwriteSkills: byId\('opt-overwrite'\)\.checked === true/);
  assert.match(restoreFn, /overwriteSkills: byId\('opt-overwrite'\)\.checked === true/);
});
