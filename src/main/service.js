'use strict';

const { scanClaude } = require('./scanner');
const { createManifest, serializeManifest, parseManifest, validateManifest } = require('./manifest');
const { planRestore, executePlan } = require('./restorer');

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

  async function createBackupText(selection) {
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
    return {
      text: serializeManifest(manifest),
      fileName: 'claude-backup-' + current.toISOString().slice(0, 10) + '.json',
    };
  }

  function openBackup(text) {
    return parseManifest(text);
  }

  async function restore(manifest, restoreOptions = {}, onEvent) {
    const check = validateManifest(manifest);
    if (!check.ok) return { ok: false, error: check.error };

    let cli;
    try {
      cli = await options.detectCli();
    } catch {
      cli = { found: false };
    }
    const inventory = scan();
    const overwriteSkills = Boolean(restoreOptions && restoreOptions.overwriteSkills);
    const plan = planRestore(manifest, { inventory, cli }, { overwriteSkills });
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
      onEvent,
    });
    return { ...report, warnings: plan.warnings };
  }

  return { scan, detectCli, createBackupText, openBackup, restore };
}

module.exports = { createService };
