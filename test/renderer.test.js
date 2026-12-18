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
