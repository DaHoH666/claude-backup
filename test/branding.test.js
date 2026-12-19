'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function readPngSize(buf) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'должна быть сигнатура PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test('branding: логотип и иконки присутствуют и валидны', () => {
  const svg = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'assets', 'logo.svg'), 'utf8');
  assert.match(svg, /<svg[^>]*viewBox="0 0 512 512"/);
  const icon = readPngSize(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'assets', 'icon.png')));
  assert.deepEqual(icon, { width: 256, height: 256 });
  const buildIcon = readPngSize(fs.readFileSync(path.join(ROOT, 'build', 'icon.png')));
  assert.deepEqual(buildIcon, { width: 256, height: 256 });
  const logo512 = readPngSize(fs.readFileSync(path.join(ROOT, 'assets', 'logo-512.png')));
  assert.deepEqual(logo512, { width: 512, height: 512 });

  const ico = fs.readFileSync(path.join(ROOT, 'build', 'icon.ico'));
  assert.equal(ico.readUInt16LE(0), 0, 'резервное поле ICO');
  assert.equal(ico.readUInt16LE(2), 1, 'тип ICO — иконка');
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 5, 'в ICO должно быть несколько размеров');
  const sizes = [];
  for (let i = 0; i < count; i += 1) {
    const entry = 6 + i * 16;
    const w = ico[entry] === 0 ? 256 : ico[entry];
    const h = ico[entry + 1] === 0 ? 256 : ico[entry + 1];
    const bpp = ico.readUInt16LE(entry + 6);
    const bytes = ico.readUInt32LE(entry + 8);
    sizes.push(w);
    assert.equal(h, w, 'высота кадра ICO совпадает с шириной');
    assert.ok([0, 1, 4, 8, 24, 32].includes(bpp), `bpp=${bpp}`);
    const offset = ico.readUInt32LE(entry + 12);
    assert.equal(ico.subarray(offset, offset + 8).toString('hex'), '89504e470d0a1a0a', 'кадр ICO должен быть PNG');
    assert.ok(offset + bytes <= ico.length, 'кадр ICO не выходит за границы файла');
    const png = { width: ico.readUInt32BE(offset + 16), height: ico.readUInt32BE(offset + 20) };
    assert.deepEqual(png, { width: w, height: h }, `PNG-кадр ${w}px должен иметь те же размеры`);
  }
  assert.ok(sizes.includes(16) && sizes.includes(32) && sizes.includes(256), 'размеры 16/32/256 в ICO');
  assert.equal(new Set(sizes).size, sizes.length, 'размеры в ICO не повторяются');
});

test('branding: анимированный логотип встроен в шапку интерфейса', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<span class="brand-mark"[^>]*>\s*<img src="assets\/logo-animated\.svg"[^>]*width="40" height="40"/);
});

test('branding: анимированный логотип перенесён в интерфейс и совпадает с assets/logo-animated.svg', () => {
  const source = fs.readFileSync(path.join(ROOT, 'assets', 'logo-animated.svg'), 'utf8');
  const renderer = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'assets', 'logo-animated.svg'), 'utf8');
  assert.equal(renderer, source, 'копия в рендерере должна совпадать с мастер-файлом');
  assert.match(renderer, /<svg[^>]*viewBox="0 0 512 512"/);
  assert.match(renderer, /@keyframes\s+[\w-]+\s*\{/);
  assert.match(renderer, /animation\s*:/);
  assert.match(renderer, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'render-icons.js'), 'utf8');
  assert.match(script, /logo-animated\.svg/);
  assert.match(script, /renderer', 'assets', 'logo-animated\.svg'/);
});

test('branding: package.json задаёт иконку Windows', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.build.win.icon, 'build/icon.ico');
  assert.ok(pkg.build.directories.buildResources === undefined || typeof pkg.build.directories.buildResources === 'string');
});
