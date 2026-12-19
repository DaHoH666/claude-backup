'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const c = require('../src/main/crypto');
const { parseManifest } = require('../src/main/manifest');
const { createService } = require('../src/main/service');

const PASSWORD = 'correct-horse-battery';

test('validatePassword проверяет длину и тип пароля', () => {
  assert.equal(c.validatePassword(''), 'Введите пароль');
  assert.equal(c.validatePassword(null), 'Введите пароль');
  assert.match(c.validatePassword('short'), /не короче 8/);
  assert.equal(c.validatePassword('12345678'), null);
  assert.equal(c.validatePassword('x'.repeat(1025)), 'Пароль слишком длинный');
});

test('encryptBackup/decryptBackup: зашифрованный бэкап расшифровывается тем же паролем', () => {
  const plain = '{"format":"claude-backup","formatVersion":2,"secret":"данные"}';
  const wrapper = c.encryptBackup(plain, PASSWORD);
  assert.equal(wrapper.format, 'claude-backup-encrypted');
  assert.equal(wrapper.formatVersion, 1);
  assert.equal(wrapper.kdf, 'scrypt');
  assert.equal(wrapper.cipher, 'aes-256-gcm');
  assert.deepEqual(Object.keys(wrapper.kdfParams).sort(), ['N', 'keyLen', 'p', 'r', 'salt']);
  assert.equal(c.validateEncryptedBackup(wrapper), null);
  const text = c.serializeEncryptedBackup(wrapper);
  assert.equal(text.includes('"secret"'), false);
  const dec = c.decryptBackup(text, PASSWORD);
  assert.deepEqual(dec, { ok: true, text: plain });
});

test('decryptBackup: неверный пароль и повреждённые данные отклоняются', () => {
  const wrapper = c.encryptBackup('# привет', PASSWORD);
  assert.equal(c.decryptBackup(wrapper, 'wrong-password').ok, false);
  assert.match(c.decryptBackup(wrapper, 'wrong-password').error, /Неверный пароль/);
  assert.match(c.decryptBackup(wrapper, '').error, /Введите пароль/);

  const badTag = { ...wrapper, authTag: Buffer.alloc(16, 7).toString('base64') };
  const r1 = c.decryptBackup(badTag, PASSWORD);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /Неверный пароль или файл повреждён/);

  const badData = { ...wrapper, ciphertext: Buffer.from('изменено!').toString('base64') };
  assert.equal(c.decryptBackup(badData, PASSWORD).ok, false);

  assert.match(c.decryptBackup('{oops', PASSWORD).error, /Не удалось прочитать/);
  assert.match(c.decryptBackup({ ...wrapper, format: 'other' }, PASSWORD).error, /не является зашифрованным/);
});

test('validateEncryptedBackup отклоняет опасные параметры scrypt и битые поля', () => {
  const wrapper = c.encryptBackup('x', PASSWORD);
  const bad = [
    { ...wrapper, formatVersion: 2 },
    { ...wrapper, kdf: 'pbkdf2' },
    { ...wrapper, cipher: 'aes-128-cbc' },
    { ...wrapper, kdfParams: { ...wrapper.kdfParams, N: 1000 } },
    { ...wrapper, kdfParams: { ...wrapper.kdfParams, N: 32768 * 32 } },
    { ...wrapper, kdfParams: { ...wrapper.kdfParams, r: 0 } },
    { ...wrapper, kdfParams: { ...wrapper.kdfParams, r: 32, N: 1048576 } },
    { ...wrapper, kdfParams: { ...wrapper.kdfParams, p: 0 } },
    { ...wrapper, kdfParams: { ...wrapper.kdfParams, keyLen: 16 } },
    { ...wrapper, kdfParams: { ...wrapper.kdfParams, salt: 'AAAA' } },
    { ...wrapper, iv: Buffer.alloc(8).toString('base64') },
    { ...wrapper, authTag: Buffer.alloc(12).toString('base64') },
    { ...wrapper, ciphertext: '' },
    { ...wrapper, ciphertext: '!!!' },
  ];
  for (const w of bad) {
    const err = c.validateEncryptedBackup(w);
    assert.equal(typeof err, 'string', JSON.stringify(w.kdfParams || w.iv));
  }
});

test('encryptBackup требует корректный пароль', () => {
  assert.throws(() => c.encryptBackup('x', 'short'), (err) => err.code === 'INVALID_PASSWORD');
});

test('parseManifest распознаёт зашифрованный файл и не путает его с повреждённым', () => {
  const wrapper = c.encryptBackup('{}', PASSWORD);
  const res = parseManifest(c.serializeEncryptedBackup(wrapper));
  assert.equal(res.ok, false);
  assert.equal(res.encrypted, true);
  assert.match(res.error, /зашифрован паролем/);
});

test('encryptBackupAsync/decryptBackupAsync: асинхронный scrypt даёт совместимый формат', async () => {
  const plain = '{"format":"claude-backup","formatVersion":2,"данные":"значение"}';
  const wrapper = await c.encryptBackupAsync(plain, PASSWORD);
  assert.equal(wrapper.kdf, 'scrypt');
  assert.equal(wrapper.kdfParams.N, c.SCRYPT_N);
  assert.equal(c.validateEncryptedBackup(wrapper), null);
  assert.deepEqual(c.decryptBackup(c.serializeEncryptedBackup(wrapper), PASSWORD), { ok: true, text: plain });
  assert.deepEqual(await c.decryptBackupAsync(JSON.stringify(wrapper), PASSWORD), { ok: true, text: plain });
  const wrong = await c.decryptBackupAsync(JSON.stringify(wrapper), 'wrong-password');
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /Неверный пароль/);
  const sync = c.encryptBackup(plain, PASSWORD);
  assert.deepEqual(await c.decryptBackupAsync(sync, PASSWORD), { ok: true, text: plain });
  await assert.rejects(() => c.encryptBackupAsync('x', 'short'), (err) => err.code === 'INVALID_PASSWORD');
});

test('decryptBackup отклоняет параметры scrypt до вызова KDF с точной причиной', () => {
  const wrapper = c.encryptBackup('x', PASSWORD);
  assert.match(c.decryptBackup({ ...wrapper, kdfParams: { ...wrapper.kdfParams, N: 32768 * 32 } }, PASSWORD).error, /неподдерживаемый параметр scrypt N/);
  assert.match(c.decryptBackup({ ...wrapper, kdfParams: { ...wrapper.kdfParams, r: 16 } }, PASSWORD).error, /неподдерживаемый параметр scrypt r/);
  assert.match(c.decryptBackup({ ...wrapper, kdfParams: { ...wrapper.kdfParams, p: 2 } }, PASSWORD).error, /неподдерживаемый параметр scrypt p/);
  assert.match(c.decryptBackup({ ...wrapper, kdfParams: { ...wrapper.kdfParams, N: '32768' } }, PASSWORD).error, /неподдерживаемый параметр scrypt N/);
  assert.match(c.decryptBackup({ ...wrapper, ciphertext: 'AAAA' }, PASSWORD).error, /Неверный пароль или файл повреждён/);
  assert.match(c.decryptBackup('x'.repeat(100), PASSWORD).error, /Не удалось прочитать/);
});

test('сервис: createBackupText с паролем, openBackup и unlockBackup', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-crypto-svc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const claudeDir = path.join(root, '.claude');
  fs.mkdirSync(path.join(claudeDir, 'skills', 'docx'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), '# docx');
  const service = createService({
    claudeDir,
    claudeJsonPath: path.join(root, '.claude.json'),
    appVersion: '1.2.0',
    hostname: 'PC-TEST',
    detectCli: async () => ({ found: false }),
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
    now: () => new Date('2026-12-18T10:00:00.000Z'),
  });
  const plain = await service.createBackupText({ skillNames: ['docx'], pluginIds: [], mcpNames: [] });
  assert.equal(plain.encrypted, false);
  const enc = await service.createBackupText({ skillNames: ['docx'], pluginIds: [], mcpNames: [] }, { password: PASSWORD });
  assert.equal(enc.encrypted, true);
  assert.equal(enc.fileName, 'claude-backup-2026-12-18.json');
  assert.equal(JSON.parse(enc.text).format, 'claude-backup-encrypted');

  const opened = service.openBackup(enc.text);
  assert.equal(opened.ok, false);
  assert.equal(opened.encrypted, true);

  const wrong = await service.unlockBackup(enc.text, 'nope-nope-nope');
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /Неверный пароль/);

  const right = await service.unlockBackup(enc.text, PASSWORD);
  assert.equal(right.ok, true);
  assert.equal(right.manifest.formatVersion, 2);
  assert.equal(right.manifest.skills[0].name, 'docx');
  assert.equal(right.integrity.present, true);
  assert.equal(right.integrity.valid, true);

  await assert.rejects(
    () => service.createBackupText({}, { password: 'short' }),
    (err) => err.code === 'INVALID_PASSWORD'
  );
});
