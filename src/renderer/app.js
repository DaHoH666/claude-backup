'use strict';

(function () {
  let cliOk = false;
  let inventory = null;
  let currentManifest = null;
  const stepLabels = new Map();

  const byId = (id) => document.getElementById(id);

  function clearClasses(el, classes) {
    for (const cls of classes) el.classList.remove(cls);
  }

  function setResult(el, state, text) {
    el.className = 'result' + (state ? ' ' + state : '');
    el.textContent = text;
  }

  function setSummary(el, state, text) {
    el.className = 'summary' + (state ? ' ' + state : '');
    el.textContent = text;
  }

  function formatScanWarnings(warnings) {
    const list = Array.isArray(warnings) ? warnings.map((w) => String(w)) : [];
    return 'Предупреждения сканирования:\n' + list.join('\n');
  }

  function glassSpot(x, y, rect) {
    const width = rect && rect.width > 0 ? rect.width : 0;
    const height = rect && rect.height > 0 ? rect.height : 0;
    if (!width || !height) return { x: 50, y: 0 };
    const px = ((x - rect.left) / width) * 100;
    const py = ((y - rect.top) / height) * 100;
    const clamp = (v) => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;
    return { x: clamp(px), y: clamp(py) };
  }

  const GLASS_SELECTOR = '.rail, .group, .summary, .result, .log';

  function initLiquidGlass() {
    let pending = null;
    let raf = 0;
    const apply = () => {
      raf = 0;
      if (!pending) return;
      const { target, x, y } = pending;
      pending = null;
      if (!target || !target.isConnected) return;
      const rect = target.getBoundingClientRect();
      const spot = glassSpot(x, y, rect);
      target.style.setProperty('--mx', spot.x + '%');
      target.style.setProperty('--my', spot.y + '%');
    };
    document.addEventListener('pointermove', (event) => {
      const target = event.target && event.target.closest ? event.target.closest(GLASS_SELECTOR) : null;
      if (!target) return;
      pending = { target, x: event.clientX, y: event.clientY };
      if (!raf && typeof window.requestAnimationFrame === 'function') {
        raf = window.requestAnimationFrame(apply);
      }
    });
  }

  function createCheckIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M3.5 8.5l3 3 6-7');
    svg.appendChild(path);
    return svg;
  }

  function renderBackupWarnings(el, warnings) {
    const list = Array.isArray(warnings)
      ? warnings.filter((w) => typeof w === 'string' && w !== '')
      : [];
    if (list.length === 0) return false;
    setResult(el, 'warn', formatScanWarnings(list));
    return true;
  }

  function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return few;
    return many;
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value ? String(value) : '—';
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    return dd + '.' + mm + '.' + date.getFullYear();
  }

  function switchTab(name) {
    const target = name === 'restore' ? 'restore' : 'backup';
    const tabs = document.querySelectorAll('.tab');
    for (const btn of tabs) {
      btn.classList.toggle('active', btn.dataset.tab === target);
    }
    byId('tab-backup').classList.toggle('hidden', target !== 'backup');
    byId('tab-restore').classList.toggle('hidden', target !== 'restore');
  }

  function updateRestoreButton() {
    byId('btn-restore').disabled = !(cliOk && currentManifest);
  }

  async function refreshCli() {
    const el = byId('cli-status');
    let info = null;
    try {
      info = await window.claudeBackup.detectCli();
    } catch {
      info = null;
    }
    clearClasses(el, ['ok', 'warn', 'bad']);
    if (info && info.found && info.supported) {
      el.textContent = 'Claude Code ' + info.version + ' найден';
      el.classList.add('ok');
      cliOk = true;
    } else if (info && info.found) {
      el.textContent =
        'Claude Code ' + (info.version ?? '') + ' — версия старше проверенной ' + (info.minSupported || '');
      el.classList.add('warn');
      cliOk = true;
    } else {
      el.textContent = 'Claude Code не найден';
      el.classList.add('bad');
      cliOk = false;
    }
    updateRestoreButton();
  }

  function createGroup(title) {
    const group = document.createElement('div');
    group.className = 'group';
    const heading = document.createElement('h2');
    heading.className = 'group-title';
    heading.textContent = title;
    group.appendChild(heading);
    return group;
  }

  function createCheckItem(kind, name) {
    const item = document.createElement('label');
    item.className = 'item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    box.dataset.kind = kind;
    box.dataset.name = name;
    const check = document.createElement('span');
    check.className = 'check-box';
    check.setAttribute('aria-hidden', 'true');
    check.appendChild(createCheckIcon());
    const label = document.createElement('span');
    label.className = 'item-label';
    item.appendChild(box);
    item.appendChild(check);
    item.appendChild(label);
    return { item, box, label };
  }

  function createBadge(text, classes) {
    const badge = document.createElement('span');
    badge.className = 'badge ' + classes;
    badge.textContent = text;
    return badge;
  }

  function renderBackupGroups(inv) {
    const container = byId('backup-groups');
    container.replaceChildren();
    const skills = Array.isArray(inv && inv.skills) ? inv.skills : [];
    const plugins = Array.isArray(inv && inv.plugins) ? inv.plugins : [];
    const mcpServers =
      inv && inv.mcpServers && typeof inv.mcpServers === 'object' && !Array.isArray(inv.mcpServers)
        ? inv.mcpServers
        : {};
    const mcpEntries = Object.entries(mcpServers);

    const skillsGroup = createGroup('Отдельные скиллы (' + skills.length + ')');
    for (const skill of skills) {
      const { item, label } = createCheckItem('skill', skill.name);
      const count = Array.isArray(skill.files) ? skill.files.length : 0;
      label.textContent = skill.name + ' · файлов: ' + count;
      skillsGroup.appendChild(item);
    }
    container.appendChild(skillsGroup);

    const pluginsGroup = createGroup('Плагины (' + plugins.length + ')');
    for (const plugin of plugins) {
      const { item, label } = createCheckItem('plugin', plugin.id);
      label.textContent = plugin.id;
      item.appendChild(
        plugin.scope === 'user'
          ? createBadge('user', 'badge-user')
          : createBadge('проект → user', 'badge-project')
      );
      item.appendChild(plugin.enabled ? createBadge('вкл', 'badge-on') : createBadge('выкл', 'badge-off'));
      pluginsGroup.appendChild(item);
    }
    container.appendChild(pluginsGroup);

    if (mcpEntries.length > 0) {
      const mcpGroup = createGroup('MCP-серверы (' + mcpEntries.length + ')');
      for (const [name, def] of mcpEntries) {
        const { item, label } = createCheckItem('mcp', name);
        let text = name;
        if (def && typeof def === 'object') {
          const detail = [];
          if (typeof def.type === 'string') detail.push(def.type);
          if (typeof def.url === 'string') detail.push(def.url);
          if (detail.length > 0) text += ' · ' + detail.join(' ');
        }
        label.textContent = text;
        mcpGroup.appendChild(item);
      }
      const note = document.createElement('div');
      note.className = 'item-note';
      note.textContent = 'Конфигурация сохраняется как есть и может содержать секреты';
      mcpGroup.appendChild(note);
      container.appendChild(mcpGroup);
    }

    byId('btn-save').disabled = container.querySelectorAll('input[type="checkbox"]').length === 0;
  }

  async function loadBackup() {
    let inv;
    try {
      inv = await window.claudeBackup.scan();
    } catch (err) {
      inventory = null;
      setResult(byId('backup-result'), 'error', err && err.message ? err.message : String(err));
      return;
    }
    inventory = inv;
    renderBackupGroups(inv);
    renderBackupWarnings(byId('backup-result'), inv && inv.warnings);
  }

  function collectSelection() {
    const selection = { skillNames: [], pluginIds: [], mcpNames: [] };
    const boxes = document.querySelectorAll('#backup-groups input[type="checkbox"]:checked');
    for (const box of boxes) {
      const kind = box.dataset.kind;
      const name = box.dataset.name;
      if (kind === 'skill') selection.skillNames.push(name);
      else if (kind === 'plugin') selection.pluginIds.push(name);
      else if (kind === 'mcp') selection.mcpNames.push(name);
    }
    return selection;
  }

  async function onSave() {
    const btn = byId('btn-save');
    const resultEl = byId('backup-result');
    btn.disabled = true;
    try {
      const res = await window.claudeBackup.saveBackup(collectSelection());
      if (!res || res.canceled) return;
      if (res.ok === false) {
        setResult(resultEl, 'error', res.error || 'Не удалось сохранить бэкап');
      } else {
        setResult(resultEl, 'ok', 'Бэкап сохранён: ' + res.path + ' (' + res.bytes + ' байт)');
      }
    } catch (err) {
      setResult(resultEl, 'error', err && err.message ? err.message : String(err));
    } finally {
      btn.disabled = document.querySelectorAll('#backup-groups input[type="checkbox"]').length === 0;
    }
  }

  function renderRestorePreview(manifest) {
    const summaryEl = byId('restore-summary');
    const listEl = byId('restore-list');
    const skills = Array.isArray(manifest.skills) ? manifest.skills : [];
    const plugins = Array.isArray(manifest.plugins) ? manifest.plugins : [];
    const marketplaces = Array.isArray(manifest.marketplaces) ? manifest.marketplaces : [];
    const mcpServers =
      manifest.mcpServers && typeof manifest.mcpServers === 'object' && !Array.isArray(manifest.mcpServers)
        ? manifest.mcpServers
        : {};
    const mcpNames = Object.keys(mcpServers);
    const hostname =
      manifest.source && typeof manifest.source.hostname === 'string' && manifest.source.hostname
        ? manifest.source.hostname
        : '—';
    const counts = [
      skills.length + ' ' + plural(skills.length, 'скилл', 'скилла', 'скиллов'),
      plugins.length + ' ' + plural(plugins.length, 'плагин', 'плагина', 'плагинов'),
      marketplaces.length +
        ' ' +
        plural(marketplaces.length, 'маркетплейс', 'маркетплейса', 'маркетплейсов'),
      mcpNames.length + ' MCP',
    ];
    setSummary(
      summaryEl,
      '',
      'Создан ' + formatDate(manifest.createdAt) + ' · машина ' + hostname + ' · ' + counts.join(', ')
    );

    listEl.replaceChildren();

    if (skills.length > 0) {
      const group = createGroup('Скиллы (' + skills.length + ')');
      for (const skill of skills) {
        const item = document.createElement('div');
        item.className = 'item';
        const label = document.createElement('span');
        label.className = 'item-label';
        label.textContent = skill.name;
        item.appendChild(label);
        group.appendChild(item);
      }
      listEl.appendChild(group);
    }

    if (plugins.length > 0) {
      const group = createGroup('Плагины (' + plugins.length + ')');
      for (const plugin of plugins) {
        const item = document.createElement('div');
        item.className = 'item';
        const label = document.createElement('span');
        label.className = 'item-label';
        label.textContent = plugin.id;
        item.appendChild(label);
        item.appendChild(
          plugin.enabled ? createBadge('вкл', 'badge-on') : createBadge('выкл', 'badge-off')
        );
        group.appendChild(item);
      }
      listEl.appendChild(group);
    }

    if (marketplaces.length > 0) {
      const group = createGroup('Маркетплейсы (' + marketplaces.length + ')');
      for (const mk of marketplaces) {
        const item = document.createElement('div');
        item.className = 'item';
        const label = document.createElement('span');
        label.className = 'item-label';
        label.textContent = mk.name;
        item.appendChild(label);
        group.appendChild(item);
      }
      listEl.appendChild(group);
    }

    if (mcpNames.length > 0) {
      const group = createGroup('MCP-серверы (' + mcpNames.length + ')');
      for (const name of mcpNames) {
        const item = document.createElement('div');
        item.className = 'item';
        const label = document.createElement('span');
        label.className = 'item-label';
        label.textContent = name;
        item.appendChild(label);
        group.appendChild(item);
      }
      listEl.appendChild(group);
    }

    updateRestoreButton();
  }

  async function onOpen() {
    const btn = byId('btn-open');
    const summaryEl = byId('restore-summary');
    const listEl = byId('restore-list');
    btn.disabled = true;
    try {
      const res = await window.claudeBackup.openBackup();
      if (!res || res.canceled) return;
      if (!res.ok) {
        currentManifest = null;
        listEl.replaceChildren();
        setSummary(summaryEl, 'error', res.error || 'Не удалось открыть файл бэкапа');
        updateRestoreButton();
        return;
      }
      currentManifest = res.manifest;
      renderRestorePreview(res.manifest);
    } catch (err) {
      currentManifest = null;
      listEl.replaceChildren();
      setSummary(summaryEl, 'error', err && err.message ? err.message : String(err));
      updateRestoreButton();
    } finally {
      btn.disabled = false;
    }
  }

  function appendLine(logEl, text) {
    logEl.appendChild(document.createTextNode(text + '\n'));
    logEl.scrollTop = logEl.scrollHeight;
  }

  function appendEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    const logEl = byId('restore-log');
    if (ev.type === 'step-start') {
      stepLabels.set(ev.key, ev.label || ev.key || '');
      appendLine(logEl, '→ ' + (ev.label || ''));
    } else if (ev.type === 'log') {
      appendLine(logEl, '  $ ' + (ev.text || ''));
    } else if (ev.type === 'step-end') {
      const label = stepLabels.get(ev.key) || ev.key || '';
      const message = ev.message ? ' — ' + ev.message : '';
      if (ev.status === 'ok') appendLine(logEl, '  [ok] ' + label);
      else if (ev.status === 'skipped') appendLine(logEl, '  [пропущено] ' + label + message);
      else appendLine(logEl, '  [ошибка] ' + label + message);
    } else if (ev.type === 'verify') {
      const verification = Array.isArray(ev.verification) ? ev.verification : [];
      for (const v of verification) {
        const detail = v && v.ok ? 'ok' : (v && v.detail) || 'ошибка';
        appendLine(logEl, '  [проверка] ' + ((v && v.label) || '') + ': ' + detail);
      }
    }
  }

  function renderRestoreReport(reportEl, report) {
    if (!report || (report.ok === false && report.error)) {
      setResult(reportEl, 'error', (report && report.error) || 'Не удалось выполнить восстановление');
      return;
    }
    const summary = report.summary || { ok: 0, skipped: 0, failed: 0 };
    const lines = [
      'Восстановлено: ' + summary.ok + ' · Пропущено: ' + summary.skipped + ' · Ошибок: ' + summary.failed,
    ];
    const failedChecks = Array.isArray(report.verification)
      ? report.verification.filter((v) => v && v.ok === false)
      : [];
    if (failedChecks.length > 0) {
      lines.push(
        'Проверка не пройдена: ' +
          failedChecks.map((v) => (v.label || '') + (v.detail ? ' (' + v.detail + ')' : '')).join('; ')
      );
    }
    if (Array.isArray(report.warnings)) {
      for (const warning of report.warnings) lines.push(String(warning));
    }
    const healthy = summary.failed === 0 && report.ok !== false;
    setResult(reportEl, healthy ? 'ok' : 'error', lines.join('\n'));
  }

  async function onRestore() {
    if (!currentManifest || !cliOk) return;
    const restoreBtn = byId('btn-restore');
    const openBtn = byId('btn-open');
    const logEl = byId('restore-log');
    const reportEl = byId('restore-report');
    restoreBtn.disabled = true;
    openBtn.disabled = true;
    logEl.textContent = '';
    setResult(reportEl, '', '');
    stepLabels.clear();
    let off = null;
    try {
      off = window.claudeBackup.onProgress((ev) => appendEvent(ev));
      const report = await window.claudeBackup.restore(currentManifest, {
        overwriteSkills: byId('opt-overwrite').checked,
      });
      if (off) {
        off();
        off = null;
      }
      renderRestoreReport(reportEl, report);
    } catch (err) {
      if (off) {
        off();
        off = null;
      }
      setResult(reportEl, 'error', err && err.message ? err.message : String(err));
    } finally {
      if (off) {
        try {
          off();
        } catch {
          // ignore
        }
      }
      openBtn.disabled = false;
      updateRestoreButton();
      loadBackup();
    }
  }

  function init() {
    const tabs = document.querySelectorAll('.tab');
    for (const btn of tabs) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }
    byId('btn-save').addEventListener('click', onSave);
    byId('btn-open').addEventListener('click', onOpen);
    byId('btn-restore').addEventListener('click', onRestore);
    initLiquidGlass();
    refreshCli();
    loadBackup();
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { formatScanWarnings, renderBackupWarnings, glassSpot };
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', init);
  }
})();
