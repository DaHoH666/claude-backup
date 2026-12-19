'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { ENCRYPTED_FORMAT, isPlainObject, describeValue } = require('./manifest');

const scryptAsync = promisify(crypto.scrypt);

const ENCRYPTED_VERSION = 1;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 1024;
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;
const IV_LEN = 12;
const TAG_LEN = 16;
const SALT_LEN = 16;
const MAX_CIPHERTEXT_BYTES = 200 * 1024 * 1024;
const MAX_ENCRYPTED_TEXT_BYTES = 200 * 1024 * 1024;
const SCRYPT_OPTIONS = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 128 * 1024 * 1024 };
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function validatePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Введите пароль';
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return 'Пароль должен быть не короче ' + MIN_PASSWORD_LENGTH + ' символов';
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return 'Пароль слишком длинный';
  }
  return null;
}

function isEncryptedBackup(obj) {
  return isPlainObject(obj) && obj.format === ENCRYPTED_FORMAT;
}

function decodeField(value, expectedMin, expectedMax, exact) {
  if (typeof value !== 'string' || value.length === 0 || !BASE64_RE.test(value) || value.length % 4 !== 0) {
    return null;
  }
  const buf = Buffer.from(value, 'base64');
  if (exact !== undefined && buf.length !== exact) return null;
  if (buf.length < expectedMin || buf.length > expectedMax) return null;
  return buf;
}

// Only the exact parameters this app writes are accepted. Anything else is
// rejected before touching scrypt, so a crafted file can neither burn 32x CPU
// nor be misreported as "wrong password" when OpenSSL refuses the parameters.
function validateEncryptedBackup(obj) {
  if (!isEncryptedBackup(obj)) return 'Файл не является зашифрованным бэкапом Claude Backup';
  if (obj.formatVersion !== ENCRYPTED_VERSION) {
    return 'Неподдерживаемая версия зашифрованного формата: ' + describeValue(obj.formatVersion);
  }
  if (obj.kdf !== 'scrypt') return 'Неподдерживаемая функция шифрования';
  if (obj.cipher !== 'aes-256-gcm') return 'Неподдерживаемый алгоритм шифрования';
  const p = obj.kdfParams;
  if (!isPlainObject(p)) return 'Файл бэкапа повреждён: отсутствуют параметры шифрования';
  if (p.N !== SCRYPT_N) return 'Файл бэкапа повреждён: неподдерживаемый параметр scrypt N';
  if (p.r !== SCRYPT_R) return 'Файл бэкапа повреждён: неподдерживаемый параметр scrypt r';
  if (p.p !== SCRYPT_P) return 'Файл бэкапа повреждён: неподдерживаемый параметр scrypt p';
  if (p.keyLen !== KEY_LEN) return 'Файл бэкапа повреждён: некорректная длина ключа';
  if (!decodeField(p.salt, 8, 64)) return 'Файл бэкапа повреждён: некорректная соль';
  if (!decodeField(obj.iv, IV_LEN, IV_LEN, IV_LEN)) return 'Файл бэкапа повреждён: некорректный вектор';
  if (!decodeField(obj.authTag, TAG_LEN, TAG_LEN, TAG_LEN)) return 'Файл бэкапа повреждён: некорректный тег';
  if (!decodeField(obj.ciphertext, 1, MAX_CIPHERTEXT_BYTES)) {
    return 'Файл бэкапа повреждён: отсутствуют зашифрованные данные';
  }
  return null;
}

function assertEncryptInput(plainText, password) {
  const passwordError = validatePassword(password);
  if (passwordError) {
    const err = new Error(passwordError);
    err.code = 'INVALID_PASSWORD';
    throw err;
  }
  if (typeof plainText !== 'string') throw new Error('Ожидался текст бэкапа');
}

function sealBackup(plainText, salt, iv, key) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    format: ENCRYPTED_FORMAT,
    formatVersion: ENCRYPTED_VERSION,
    kdf: 'scrypt',
    kdfParams: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, keyLen: KEY_LEN, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function encryptBackup(plainText, password) {
  assertEncryptInput(plainText, password);
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.scryptSync(password, salt, KEY_LEN, SCRYPT_OPTIONS);
  return sealBackup(plainText, salt, iv, key);
}

async function encryptBackupAsync(plainText, password) {
  assertEncryptInput(plainText, password);
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = await scryptAsync(password, salt, KEY_LEN, SCRYPT_OPTIONS);
  return sealBackup(plainText, salt, iv, key);
}

function serializeEncryptedBackup(wrapper) {
  return JSON.stringify(wrapper, null, 2) + '\n';
}

function prepareDecrypt(input, password) {
  let wrapper = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > MAX_ENCRYPTED_TEXT_BYTES) {
      return { error: 'Файл бэкапа слишком большой' };
    }
    try {
      wrapper = JSON.parse(input);
    } catch {
      return { error: 'Не удалось прочитать зашифрованный файл' };
    }
  }
  const shapeError = validateEncryptedBackup(wrapper);
  if (shapeError) return { error: shapeError };
  if (typeof password !== 'string' || password.length === 0) {
    return { error: 'Введите пароль' };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { error: 'Пароль слишком длинный' };
  }
  const p = wrapper.kdfParams;
  return {
    password,
    salt: Buffer.from(p.salt, 'base64'),
    iv: Buffer.from(wrapper.iv, 'base64'),
    authTag: Buffer.from(wrapper.authTag, 'base64'),
    ciphertext: Buffer.from(wrapper.ciphertext, 'base64'),
  };
}

function openWithKey(prep, key) {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, prep.iv);
    decipher.setAuthTag(prep.authTag);
    const plain = Buffer.concat([decipher.update(prep.ciphertext), decipher.final()]);
    return { ok: true, text: plain.toString('utf8') };
  } catch {
    return { ok: false, error: 'Неверный пароль или файл повреждён' };
  }
}

function decryptBackup(input, password) {
  const prep = prepareDecrypt(input, password);
  if (prep.error) return { ok: false, error: prep.error };
  let key;
  try {
    key = crypto.scryptSync(prep.password, prep.salt, KEY_LEN, SCRYPT_OPTIONS);
  } catch {
    return { ok: false, error: 'Неверный пароль или файл повреждён' };
  }
  return openWithKey(prep, key);
}

async function decryptBackupAsync(input, password) {
  const prep = prepareDecrypt(input, password);
  if (prep.error) return { ok: false, error: prep.error };
  let key;
  try {
    key = await scryptAsync(prep.password, prep.salt, KEY_LEN, SCRYPT_OPTIONS);
  } catch {
    return { ok: false, error: 'Неверный пароль или файл повреждён' };
  }
  return openWithKey(prep, key);
}

module.exports = {
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  ENCRYPTED_VERSION,
  SCRYPT_N,
  SCRYPT_R,
  SCRYPT_P,
  KEY_LEN,
  MAX_CIPHERTEXT_BYTES,
  validatePassword,
  isEncryptedBackup,
  validateEncryptedBackup,
  encryptBackup,
  encryptBackupAsync,
  serializeEncryptedBackup,
  decryptBackup,
  decryptBackupAsync,
};
