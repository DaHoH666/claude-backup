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
