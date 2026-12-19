'use strict';

const { scanClaude } = require('./scanner');
const { createManifest, serializeManifest, parseManifest, validateManifest, MAX_BACKUP_BYTES } = require('./manifest');
const { planRestore, executePlan } = require('./restorer');
const { encryptBackupAsync, serializeEncryptedBackup, decryptBackupAsync, validatePassword } = require('./crypto');

// Restore keys are composed from validated names and project paths, so the
// limits are well above anything a valid manifest can produce; nothing a user
// can tick in the UI is ever dropped.
const MAX_RESTORE_KEY_ITEMS = 20000;
const MAX_RESTORE_KEY_LENGTH = 2048;

function normalizeStringList(value, maxItems = MAX_RESTORE_KEY_ITEMS, maxLength = MAX_RESTORE_KEY_LENGTH) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value.slice(0, maxItems)) {
    if (typeof item === 'string' && item.length > 0 && item.length <= maxLength) out.push(item);
  }
  return out;
}

function normalizeRestoreOptions(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    overwriteSkills: o.overwriteSkills === true,
    overwriteKeys: normalizeStringList(o.overwriteKeys),
    replaceMcpKeys: normalizeStringList(o.replaceMcpKeys),
    restoreProjectMcp: o.restoreProjectMcp === true,
  };
}

function publicStep(step) {
  const out = { action: step.action, key: step.key, label: step.label };
  for (const field of ['reason', 'op', 'exists', 'overwritable', 'replaceable', 'projectMissing', 'replaces', 'overwrite', 'name']) {
    if (step[field] !== undefined) out[field] = step[field];
  }
  if (step.action === 'run' || step.action === 'fail' || step.action === 'skip') {
    out.status = step.action === 'run' ? 'install' : step.action === 'skip' ? 'skip' : 'conflict';
  } else {
    out.status = 'install';
  }
  if (step.action === 'run' && step.op) out.kind = step.op === 'mcp-add' || step.op === 'mcp-replace' ? 'mcp' : step.op === 'mcp-add-project' ? 'project-mcp' : 'cli';
  return out;
}

function backupTooLargeError(size) {
  const err = new Error(
    'Бэкап слишком большой: файл ' + size + ' байт превышает лимит ' + MAX_BACKUP_BYTES + ' байт'
  );
  err.code = 'BACKUP_TOO_LARGE';
  return err;
}

function createService(options) {
  const { claudeDir, claudeJsonPath, appVersion, hostname } = options;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  let cachedRunner = null;
  let cachedRunnerKey = null;

  function scan() {
    return scanClaude(claudeDir, { claudeJsonPath });
  }

  async function detectCli() {
    return options.detectCli();
  }

  async function createBackupText(selection, opts = {}) {
    const inventory = scan();
    let claudeVersion = null;
    try {
      const cli = await options.detectCli();
      if (cli && cli.found && typeof cli.version === 'string') claudeVersion = cli.version;
    } catch {
      claudeVersion = null;
    }
    const current = now();
    const manifest = createManifest(inventory, selection, {
      appVersion,
      hostname,
      platform: process.platform,
      claudeVersion,
      now: current,
    });
    const check = validateManifest(manifest);
    if (!check.ok) {
      throw new Error(check.error);
    }
    const plain = serializeManifest(manifest);
    const plainBytes = Buffer.byteLength(plain, 'utf8');
    if (plainBytes > MAX_BACKUP_BYTES) throw backupTooLargeError(plainBytes);
    const password = opts && typeof opts.password === 'string' && opts.password !== '' ? opts.password : null;
    if (password !== null) {
      const pwdError = validatePassword(password);
      if (pwdError) {
        const err = new Error(pwdError);
        err.code = 'INVALID_PASSWORD';
        throw err;
      }
      const wrapper = await encryptBackupAsync(plain, password);
      const text = serializeEncryptedBackup(wrapper);
      const textBytes = Buffer.byteLength(text, 'utf8');
      if (textBytes > MAX_BACKUP_BYTES) throw backupTooLargeError(textBytes);
      return {
        text,
        fileName: 'claude-backup-' + current.toISOString().slice(0, 10) + '.json',
        encrypted: true,
      };
    }
    return {
      text: plain,
      fileName: 'claude-backup-' + current.toISOString().slice(0, 10) + '.json',
      encrypted: false,
    };
  }

  function openBackup(text) {
    return parseManifest(text);
  }

  async function unlockBackup(text, password) {
    const dec = await decryptBackupAsync(text, password);
    if (!dec.ok) return { ok: false, ...(dec.code ? { code: dec.code } : {}), error: dec.error };
    return parseManifest(dec.text);
  }

  async function previewRestore(manifest, restoreOptions = {}) {
    const check = validateManifest(manifest);
    if (!check.ok) return { ok: false, error: check.error };
    let cli;
    try {
      cli = await options.detectCli();
    } catch {
      cli = { found: false };
    }
    const inventory = scan();
    const plan = planRestore(
      manifest,
      { inventory, cli, claudeDir, claudeJsonPath },
      normalizeRestoreOptions(restoreOptions)
    );
    if (!plan.ok) return { ok: false, error: plan.error };
    return { ok: true, steps: plan.steps.map(publicStep), warnings: plan.warnings };
  }

  async function restore(manifest, restoreOptions = {}, onEvent, extra = {}) {
    const check = validateManifest(manifest);
    if (!check.ok) return { ok: false, error: check.error };

    let cli;
    try {
      cli = await options.detectCli();
    } catch {
      cli = { found: false };
    }
    const inventory = scan();
    const opts = normalizeRestoreOptions(restoreOptions);
    const plan = planRestore(manifest, { inventory, cli, claudeDir, claudeJsonPath }, opts);
    if (!plan.ok) return { ok: false, error: plan.error };

    const runnerKey = (cli && cli.path ? String(cli.path) : '') + '|' + (cli && cli.kind ? String(cli.kind) : '');
    if (!cachedRunner || cachedRunnerKey !== runnerKey) {
      cachedRunner = options.createRunner(cli);
      cachedRunnerKey = runnerKey;
    }

    const report = await executePlan(plan, manifest, {
      runClaude: cachedRunner,
      claudeDir,
      claudeJsonPath,
      restoreProjectMcp: opts.restoreProjectMcp,
      onEvent,
      shouldCancel: extra && typeof extra.shouldCancel === 'function' ? extra.shouldCancel : undefined,
    });
    return { ...report, warnings: plan.warnings };
  }

  return { scan, detectCli, createBackupText, openBackup, unlockBackup, previewRestore, restore };
}

module.exports = { createService, normalizeRestoreOptions, MAX_RESTORE_KEY_ITEMS, MAX_RESTORE_KEY_LENGTH };
