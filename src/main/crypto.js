'use strict';

const crypto = require('node:crypto');
const { ENCRYPTED_FORMAT, isPlainObject } = require('./manifest');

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
const MAX_SCRYPT_N = 1048576;
const MAX_SCRYPT_R = 32;
const MAX_SCRYPT_P = 16;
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

function validateEncryptedBackup(obj) {
  if (!isEncryptedBackup(obj)) return 'Файл не является зашифрованным бэкапом Claude Backup';
  if (obj.formatVersion !== ENCRYPTED_VERSION) {
    return 'Неподдерживаемая версия зашифрованного формата: ' + obj.formatVersion;
  }
  if (obj.kdf !== 'scrypt') return 'Неподдерживаемая функция шифрования';
  if (obj.cipher !== 'aes-256-gcm') return 'Неподдерживаемый алгоритм шифрования';
  const p = obj.kdfParams;
  if (!isPlainObject(p)) return 'Файл бэкапа повреждён: отсутствуют параметры шифрования';
  if (!Number.isInteger(p.N) || p.N < 16384 || p.N > MAX_SCRYPT_N || (p.N & (p.N - 1)) !== 0) {
    return 'Файл бэкапа повреждён: некорректный параметр scrypt N';
  }
  if (!Number.isInteger(p.r) || p.r < 1 || p.r > MAX_SCRYPT_R) {
    return 'Файл бэкапа повреждён: некорректный параметр scrypt r';
  }
  if (p.N * p.r > 524288) return 'Файл бэкапа повреждён: слишком большие параметры шифрования';
  if (!Number.isInteger(p.p) || p.p < 1 || p.p > MAX_SCRYPT_P) {
    return 'Файл бэкапа повреждён: некорректный параметр scrypt p';
  }
  if (p.keyLen !== KEY_LEN) return 'Файл бэкапа повреждён: некорректная длина ключа';
  if (!decodeField(p.salt, 8, 64)) return 'Файл бэкапа повреждён: некорректная соль';
  if (!decodeField(obj.iv, IV_LEN, IV_LEN, IV_LEN)) return 'Файл бэкапа повреждён: некорректный вектор';
  if (!decodeField(obj.authTag, TAG_LEN, TAG_LEN, TAG_LEN)) return 'Файл бэкапа повреждён: некорректный тег';
  const data = decodeField(obj.ciphertext, 1, 200 * 1024 * 1024);
  if (!data) return 'Файл бэкапа повреждён: отсутствуют зашифрованные данные';
  return null;
}

function encryptBackup(plainText, password) {
  const passwordError = validatePassword(password);
  if (passwordError) {
    const err = new Error(passwordError);
    err.code = 'INVALID_PASSWORD';
    throw err;
  }
  if (typeof plainText !== 'string') throw new Error('Ожидался текст бэкапа');
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.scryptSync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 128 * 1024 * 1024,
  });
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

function serializeEncryptedBackup(wrapper) {
  return JSON.stringify(wrapper, null, 2) + '\n';
}

function decryptBackup(input, password) {
  let wrapper = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > 200 * 1024 * 1024) {
      return { ok: false, error: 'Файл бэкапа слишком большой' };
    }
    try {
      wrapper = JSON.parse(input);
    } catch {
      return { ok: false, error: 'Не удалось прочитать зашифрованный файл' };
    }
  }
  const shapeError = validateEncryptedBackup(wrapper);
  if (shapeError) return { ok: false, error: shapeError };
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false, error: 'Введите пароль' };
  }
  try {
    const p = wrapper.kdfParams;
    const salt = Buffer.from(p.salt, 'base64');
    const iv = Buffer.from(wrapper.iv, 'base64');
    const authTag = Buffer.from(wrapper.authTag, 'base64');
    const ciphertext = Buffer.from(wrapper.ciphertext, 'base64');
    const key = crypto.scryptSync(password, salt, KEY_LEN, {
      N: p.N,
      r: p.r,
      p: p.p,
      maxmem: 256 * 1024 * 1024,
    });
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { ok: true, text: plain.toString('utf8') };
  } catch {
    return { ok: false, error: 'Неверный пароль или файл повреждён' };
  }
}

module.exports = {
  MIN_PASSWORD_LENGTH,
  ENCRYPTED_VERSION,
  validatePassword,
  isEncryptedBackup,
  validateEncryptedBackup,
  encryptBackup,
  serializeEncryptedBackup,
  decryptBackup,
};
