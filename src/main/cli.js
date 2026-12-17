'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const MIN_SUPPORTED_CLI = '2.1.351';

async function defaultWhere() {
  try {
    const { stdout } = await execFileAsync('where.exe', ['claude']);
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
  const lines = String(output || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 0) {
    const exe = lines.find((l) => /\.exe$/i.test(l));
    const cmd = lines.find((l) => /\.(cmd|bat)$/i.test(l));
    const picked = exe || cmd || lines[0];
    return { found: true, path: picked, kind: kindFor(picked) };
  }

  const candidates = [];
  if (env && env.USERPROFILE) {
    candidates.push(path.join(env.USERPROFILE, '.local', 'bin', 'claude.exe'));
    candidates.push(path.join(env.USERPROFILE, '.local', 'bin', 'claude.cmd'));
  }
  if (env && env.APPDATA) {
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

function buildSpawnSpec(cliPath, kind, args) {
  if (kind === 'exe') {
    return { command: cliPath, args: args.slice() };
  }
  const quoted = [cliPath, ...args].map((a) => '"' + String(a).replace(/"/g, '""') + '"').join(' ');
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', '"' + quoted + '"'],
  };
}

function runClaude(cliInfo, args, { input, cwd, timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    const spec = buildSpawnSpec(cliInfo.path, cliInfo.kind, args);
    let child;
    try {
      child = spawn(spec.command, spec.args, { shell: false, windowsHide: true, cwd: cwd || os.homedir() });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: err && err.message ? err.message : String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ code: -1, stdout, stderr: stderr + '\nТаймаут выполнения команды' });
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      finish({ code: -1, stdout: '', stderr: err && err.message ? err.message : String(err) });
    });
    child.on('close', (code) => {
      finish({ code: code ?? -1, stdout, stderr });
    });
    try {
      if (input !== undefined) child.stdin.end(input);
      else child.stdin.end();
    } catch {}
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
  locateClaudeCli,
  buildSpawnSpec,
  runClaude,
  getClaudeVersion,
  compareVersions,
  isCliVersionSupported,
  detectClaudeCli,
};
