'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { StringDecoder } = require('node:string_decoder');

const execFileAsync = promisify(execFile);
const MIN_SUPPORTED_CLI = '2.1.351';
const MAX_OUTPUT_CHARS = 4 * 1024 * 1024;
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const OUTPUT_TRUNCATED_NOTE = '\n[вывод обрезан: превышен лимит ' + MAX_OUTPUT_CHARS + ' символов]';
const MAX_WHERE_BUFFER = 1024 * 1024;
// Characters that cmd.exe may expand, split or reinterpret even inside double quotes.
// Manifest validation already rejects these in CLI arguments; this is defense in depth.
const UNSAFE_CMD_CHARS = /[\x00-\x1f"!%^&|<>]/;
const UNSAFE_PATH_CHARS = /[\x00-\x1f\x7f]/;

function systemRoot(env = process.env) {
  const root = (env && (env.SystemRoot || env.SYSTEMROOT || env.windir)) || process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir || 'C:\\Windows';
  if (typeof root !== 'string' || !/^[A-Za-z]:[\\/]/.test(root) || UNSAFE_PATH_CHARS.test(root)) return 'C:\\Windows';
  return root;
}

function isLocalAbsoluteWindowsPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false;
  if (!/^[A-Za-z]:[\\/]/.test(value) || UNSAFE_PATH_CHARS.test(value)) return false;
  // Никаких пустых сегментов, '.' и '..' — путь не должен уводить за пределы каталога.
  const segments = value.slice(3).split(/[\\/]/);
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return false;
  }
  return true;
}

async function defaultWhere(env = process.env) {
  if (process.platform !== 'win32') return '';
  try {
    const sys32 = path.join(systemRoot(env), 'System32');
    const whereExe = path.join(sys32, 'where.exe');
    const { stdout } = await execFileAsync(whereExe, ['claude'], {
      cwd: sys32,
      windowsHide: true,
      timeout: 10000,
      maxBuffer: MAX_WHERE_BUFFER,
    });
    return stdout || '';
  } catch {
    return '';
  }
}

function kindFor(p) {
  return /\.(cmd|bat)$/i.test(p) ? 'cmd' : 'exe';
}

async function locateClaudeCli({ env = process.env, whereFn = defaultWhere } = {}) {
  let output = '';
  try {
    output = await whereFn();
  } catch {
    output = '';
  }
  // Only trust absolute local drive paths: where.exe may also report relative or
  // network/device entries, and those must never be executed.
  const lines = String(output || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => isLocalAbsoluteWindowsPath(l));
  if (lines.length > 0) {
    const exe = lines.find((l) => /\.exe$/i.test(l));
    const cmd = lines.find((l) => /\.(cmd|bat)$/i.test(l));
    const picked = exe || cmd || lines[0];
    return { found: true, path: picked, kind: kindFor(picked) };
  }

  const candidates = [];
  if (env && typeof env.USERPROFILE === 'string' && isLocalAbsoluteWindowsPath(env.USERPROFILE)) {
    candidates.push(path.join(env.USERPROFILE, '.local', 'bin', 'claude.exe'));
    candidates.push(path.join(env.USERPROFILE, '.local', 'bin', 'claude.cmd'));
  }
  if (env && typeof env.APPDATA === 'string' && isLocalAbsoluteWindowsPath(env.APPDATA)) {
    candidates.push(path.join(env.APPDATA, 'npm', 'claude.cmd'));
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return { found: true, path: candidate, kind: kindFor(candidate) };
      }
    } catch {}
  }
  return { found: false, path: null, kind: null };
}

function resolveComSpec() {
  const cs = process.env.ComSpec;
  if (typeof cs === 'string' && isLocalAbsoluteWindowsPath(cs) && /(^|[\\/])cmd\.exe$/i.test(cs)) return cs;
  if (process.platform === 'win32') {
    return path.join(systemRoot(), 'System32', 'cmd.exe');
  }
  return 'cmd.exe';
}

function buildSpawnSpec(cliPath, kind, args) {
  if (kind === 'exe') {
    return { command: cliPath, args: args.slice() };
  }
  const quoted = [cliPath, ...args].map((a) => '"' + String(a).replace(/"/g, '""') + '"').join(' ');
  return {
    command: resolveComSpec(),
    args: ['/d', '/s', '/c', '"chcp 65001>nul & ' + quoted + '"'],
    verbatim: true,
  };
}

function killTree(child) {
  if (!child) return;
  if (process.platform === 'win32' && typeof child.pid === 'number' && child.pid > 0) {
    try {
      const taskkill = path.join(systemRoot(), 'System32', 'taskkill.exe');
      const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try { child.kill(); } catch {}
      });
      if (typeof killer.unref === 'function') killer.unref();
      return;
    } catch {
      try { child.kill(); } catch {}
      return;
    }
  }
  try {
    child.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
  } catch {}
}

function runClaude(cliInfo, args, { input, cwd, timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    const cliPath = cliInfo && typeof cliInfo.path === 'string' ? cliInfo.path : '';
    const kind = cliInfo && cliInfo.kind === 'cmd' ? 'cmd' : 'exe';
    const argList = Array.isArray(args) ? args.map((a) => String(a)) : [];
    if (kind === 'cmd') {
      // The .cmd shim is executed through cmd.exe; reject anything that could break
      // out of the hand-quoted command line instead of trying to escape it.
      const unsafe = !cliPath || !isLocalAbsoluteWindowsPath(cliPath) || UNSAFE_CMD_CHARS.test(cliPath)
        || argList.some((a) => UNSAFE_CMD_CHARS.test(a));
      if (unsafe) {
        resolve({ code: -1, stdout: '', stderr: 'Недопустимые символы в аргументах команды' });
        return;
      }
    }
    let inputText;
    if (input !== undefined) {
      inputText = Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
      if (Buffer.byteLength(inputText, 'utf8') > MAX_INPUT_BYTES) {
        resolve({ code: -1, stdout: '', stderr: 'Слишком большой объём входных данных (лимит ' + MAX_INPUT_BYTES + ' байт)' });
        return;
      }
    }
    const spec = buildSpawnSpec(cliInfo.path, cliInfo.kind, argList);
    let child;
    try {
      child = spawn(spec.command, spec.args, {
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: spec.verbatim === true,
        cwd: cwd || os.homedir(),
      });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: err && err.message ? err.message : String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    let settled = false;
    let timedOut = false;
    let timer = null;
    let forceTimer = null;

    const appendPiece = (which, piece) => {
      if (!piece) return;
      const current = which === 'stdout' ? stdout : stderr;
      if (current.length >= MAX_OUTPUT_CHARS) {
        if (which === 'stdout') stdoutTruncated = true; else stderrTruncated = true;
        return;
      }
      const room = MAX_OUTPUT_CHARS - current.length;
      if (piece.length > room) {
        if (which === 'stdout') { stdout += piece.slice(0, room); stdoutTruncated = true; }
        else { stderr += piece.slice(0, room); stderrTruncated = true; }
      } else if (which === 'stdout') {
        stdout += piece;
      } else {
        stderr += piece;
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      const finalStdout = result.stdout + (stdoutTruncated && !result.stdout.endsWith(OUTPUT_TRUNCATED_NOTE) ? OUTPUT_TRUNCATED_NOTE : '');
      const finalStderr = result.stderr + (stderrTruncated ? OUTPUT_TRUNCATED_NOTE : '');
      resolve({ code: result.code, stdout: finalStdout, stderr: finalStderr });
    };

    timer = setTimeout(() => {
      timedOut = true;
      try { if (child.stdin) child.stdin.destroy(); } catch {}
      killTree(child);
      finish({ code: -1, stdout, stderr: stderr + '\nТаймаут выполнения команды' });
      // Release handles so a lingering descendant cannot keep the caller alive.
      try { if (child.unref) child.unref(); } catch {}
      try { if (child.stdout) child.stdout.destroy(); } catch {}
      try { if (child.stderr) child.stderr.destroy(); } catch {}
    }, timeoutMs);

    if (child.stdout) {
      child.stdout.on('data', (d) => appendPiece('stdout', outDecoder.write(d)));
      child.stdout.on('end', () => appendPiece('stdout', outDecoder.end()));
    }
    if (child.stderr) {
      child.stderr.on('data', (d) => appendPiece('stderr', errDecoder.write(d)));
      child.stderr.on('end', () => appendPiece('stderr', errDecoder.end()));
    }
    child.on('error', (err) => {
      finish({ code: -1, stdout: '', stderr: err && err.message ? err.message : String(err) });
    });
    child.on('close', (code) => {
      if (timedOut) {
        finish({ code: -1, stdout, stderr: stderr + '\nТаймаут выполнения команды' });
        return;
      }
      finish({ code: code ?? -1, stdout, stderr });
    });
    if (child.stdin) {
      // EPIPE is expected when the child exits before reading stdin.
      child.stdin.on('error', () => {});
      try {
        if (inputText !== undefined) child.stdin.end(inputText, () => {});
        else child.stdin.end();
      } catch {}
    }
  });
}

async function getClaudeVersion(cliInfo, run = runClaude) {
  let res;
  try {
    res = await run(cliInfo, ['--version']);
  } catch {
    return null;
  }
  if (!res || res.code !== 0) return null;
  const m = /(\d+\.\d+\.\d+)/.exec(String(res.stdout || ''));
  return m ? m[1] : null;
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

function isCliVersionSupported(version, min = MIN_SUPPORTED_CLI) {
  return typeof version === 'string' && /^\d+\.\d+\.\d+/.test(version) && compareVersions(version, min) >= 0;
}

async function detectClaudeCli({ locate = locateClaudeCli, getVersion = getClaudeVersion } = {}) {
  let loc;
  try {
    loc = await locate();
  } catch {
    loc = { found: false, path: null, kind: null };
  }
  if (!loc || !loc.found) {
    return { found: false, path: null, kind: null, version: null, supported: false, minSupported: MIN_SUPPORTED_CLI };
  }
  let version = null;
  try {
    version = await getVersion(loc);
  } catch {
    version = null;
  }
  if (typeof version !== 'string') version = null;
  return {
    found: true,
    path: loc.path,
    kind: loc.kind,
    version,
    supported: isCliVersionSupported(version),
    minSupported: MIN_SUPPORTED_CLI,
  };
}

module.exports = {
  MIN_SUPPORTED_CLI,
  MAX_OUTPUT_CHARS,
  MAX_INPUT_BYTES,
  defaultWhere,
  locateClaudeCli,
  buildSpawnSpec,
  runClaude,
  getClaudeVersion,
  compareVersions,
  isCliVersionSupported,
  detectClaudeCli,
};
