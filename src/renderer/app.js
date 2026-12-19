'use strict';

(function () {
  let cliOk = false;
  let inventory = null;
  let openedId = null;
  let currentManifest = null;
  let currentFileName = '';
  let appInfo = null;
  let reportText = '';
  let releaseUrl = '';
  let restoring = false;
  let dragDepth = 0;
  let previewSeq = 0;
  let previewing = false;
  let planReady = false;
  let openSeq = 0;
  let unlockSeq = 0;
  let pendingUnlockId = null;
  let integrityState = { state: '', text: '' };
  let planWarnings = [];
  let lastError = null;
  const overwriteChecks = new Map();
  const replaceChecks = new Map();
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

  function stripLogControls(value) {
    return String(value)
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, ' ')
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  }

  function rememberError(err, route) {
    if (!err) return;
    if (typeof err === 'object') {
      lastError = {
        code: typeof err.code === 'string' ? stripLogControls(err.code).trim().slice(0, 80) : 'ERROR',
        status: Number.isInteger(err.status) ? err.status : null,
        route: route || 'renderer',
        message: stripLogControls(err.message || err.error || String(err)).slice(0, 300),
      };
    } else {
      lastError = { code: 'ERROR', route: route || 'renderer', message: stripLogControls(err).slice(0, 300) };
    }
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
    byId('btn-restore').disabled = !(cliOk && currentManifest && openedId && planReady) || restoring || previewing;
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

  function createSelectableGroup(title) {
    const group = createGroup(title);
    const controls = document.createElement('div');
    controls.className = 'group-controls';
    const counter = document.createElement('span');
    counter.className = 'group-count';
    const btnAll = document.createElement('button');
    btnAll.type = 'button';
    btnAll.className = 'mini-btn';
    btnAll.textContent = 'Выбрать все';
    const btnNone = document.createElement('button');
    btnNone.type = 'button';
    btnNone.className = 'mini-btn';
    btnNone.textContent = 'Снять все';
    controls.appendChild(counter);
    controls.appendChild(btnAll);
    controls.appendChild(btnNone);
    group.appendChild(controls);
    const boxes = [];
    const update = () => {
      const checked = boxes.filter((b) => b.checked).length;
      counter.textContent = 'Выбрано ' + checked + ' из ' + boxes.length;
    };
    btnAll.addEventListener('click', () => {
      for (const b of boxes) b.checked = true;
      update();
    });
    btnNone.addEventListener('click', () => {
      for (const b of boxes) b.checked = false;
      update();
    });
    group._register = (box) => {
      boxes.push(box);
      box.addEventListener('change', update);
      update();
    };
    return group;
  }

  function createCheckItem(kind, name, checked = true) {
    const item = document.createElement('label');
    item.className = 'item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = checked;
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

  function addGroupItem(group, box) {
    group.appendChild(box);
    if (typeof group._register === 'function') group._register(box);
  }

  function savedChecked(saved, kind, name, fallback) {
    if (!saved) return fallback;
    const key = kind + '\u0000' + name;
    return saved.has(key) ? saved.get(key) === true : fallback;
  }

  function snapshotBackupChecks() {
    const map = new Map();
    if (typeof document === 'undefined') return map;
    for (const box of document.querySelectorAll('#backup-groups input[type="checkbox"]')) {
      map.set(box.dataset.kind + '\u0000' + box.dataset.name, box.checked === true);
    }
    return map;
  }

  function renderBackupGroups(inv, saved) {
    const container = byId('backup-groups');
    container.replaceChildren();
    const skills = Array.isArray(inv && inv.skills) ? inv.skills : [];
    const plugins = Array.isArray(inv && inv.plugins) ? inv.plugins : [];
    const mcpServers =
      inv && inv.mcpServers && typeof inv.mcpServers === 'object' && !Array.isArray(inv.mcpServers)
        ? inv.mcpServers
        : {};
    const mcpEntries = Object.entries(mcpServers);
    const agents = Array.isArray(inv && inv.agents) ? inv.agents : [];
    const commands = Array.isArray(inv && inv.commands) ? inv.commands : [];
    const outputStyles = Array.isArray(inv && inv.outputStyles) ? inv.outputStyles : [];
    const claudeMd = inv && inv.claudeMd && Array.isArray(inv.claudeMd.files) && inv.claudeMd.files.length > 0 ? inv.claudeMd : null;
    const projectMcp = Array.isArray(inv && inv.projectMcpServers) ? inv.projectMcpServers : [];

    if (skills.length > 0) {
      const group = createSelectableGroup('Отдельные скиллы (' + skills.length + ')');
      for (const skill of skills) {
        const { item, box, label } = createCheckItem('skill', skill.name, savedChecked(saved, 'skill', skill.name, true));
        const count = Array.isArray(skill.files) ? skill.files.length : 0;
        label.textContent = skill.name + ' · файлов: ' + count;
        addGroupItem(group, item);
        void box;
      }
      container.appendChild(group);
    }

    if (plugins.length > 0) {
      const group = createSelectableGroup('Плагины (' + plugins.length + ')');
      for (const plugin of plugins) {
        const { item, label } = createCheckItem('plugin', plugin.id, savedChecked(saved, 'plugin', plugin.id, true));
        label.textContent = plugin.id;
        item.appendChild(
          plugin.scope === 'user'
            ? createBadge('user', 'badge-user')
            : createBadge('проект → user', 'badge-project')
        );
        item.appendChild(plugin.enabled ? createBadge('вкл', 'badge-on') : createBadge('выкл', 'badge-off'));
        addGroupItem(group, item);
      }
      container.appendChild(group);
    }

    if (mcpEntries.length > 0) {
      const group = createSelectableGroup('MCP-серверы (' + mcpEntries.length + ')');
      for (const [name, def] of mcpEntries) {
        const { item, label } = createCheckItem('mcp', name, savedChecked(saved, 'mcp', name, true));
        let text = name;
        if (def && typeof def === 'object') {
          const detail = [];
          if (typeof def.type === 'string') detail.push(def.type);
          if (typeof def.url === 'string') detail.push(def.url);
          if (detail.length > 0) text += ' · ' + detail.join(' ');
        }
        label.textContent = text;
        addGroupItem(group, item);
      }
      const note = document.createElement('div');
      note.className = 'item-note';
      note.textContent = 'Конфигурация сохраняется как есть и может содержать секреты';
      group.appendChild(note);
      container.appendChild(group);
    }

    if (agents.length > 0) {
      const group = createSelectableGroup('Агенты (' + agents.length + ')');
      for (const agent of agents) {
        const { item, label } = createCheckItem('agent', agent.name, savedChecked(saved, 'agent', agent.name, true));
        label.textContent = agent.name + '.md';
        addGroupItem(group, item);
      }
      container.appendChild(group);
    }

    if (commands.length > 0) {
      const group = createSelectableGroup('Команды (' + commands.length + ')');
      for (const cmd of commands) {
        const { item, label } = createCheckItem('command', cmd.name, savedChecked(saved, 'command', cmd.name, true));
        label.textContent = '/' + cmd.name;
        addGroupItem(group, item);
      }
      container.appendChild(group);
    }

    if (outputStyles.length > 0) {
      const group = createSelectableGroup('Стили вывода (' + outputStyles.length + ')');
      for (const style of outputStyles) {
        const { item, label } = createCheckItem('outputStyle', style.name, savedChecked(saved, 'outputStyle', style.name, true));
        label.textContent = style.name;
        addGroupItem(group, item);
      }
      container.appendChild(group);
    }

    if (claudeMd) {
      const group = createSelectableGroup('Глобальный CLAUDE.md (1)');
      const { item, label } = createCheckItem('claudeMd', 'CLAUDE.md', savedChecked(saved, 'claudeMd', 'CLAUDE.md', false));
      label.textContent = 'CLAUDE.md';
      item.appendChild(createBadge('может содержать личное', 'badge-project'));
      addGroupItem(group, item);
      const note = document.createElement('div');
      note.className = 'item-note';
      note.textContent = 'Глобальный CLAUDE.md может содержать личные инструкции и данные — проверьте файл перед передачей. По умолчанию не выбран.';
      group.appendChild(note);
      container.appendChild(group);
    }

    if (projectMcp.length > 0) {
      const byProject = new Map();
      for (const entry of projectMcp) {
        const list = byProject.get(entry.projectPath) || [];
        list.push(entry);
        byProject.set(entry.projectPath, list);
      }
      const group = createSelectableGroup('Проектные MCP-серверы (' + byProject.size + ')');
      for (const [projectPath, entries] of byProject) {
        const { item, label } = createCheckItem('projectMcp', projectPath, savedChecked(saved, 'projectMcp', projectPath, true));
        const parts = [];
        for (const entry of entries) {
          const sourceLabel = entry.source === 'mcp-json' ? '.mcp.json' : 'local';
          for (const name of Object.keys(entry.servers || {})) parts.push(name + ' (' + sourceLabel + ')');
        }
        label.textContent = projectPath + ' · ' + parts.join(', ');
        addGroupItem(group, item);
      }
      const note = document.createElement('div');
      note.className = 'item-note';
      note.textContent = 'Проектные MCP сохраняются как есть и могут содержать секреты. Восстанавливаются только в существующих папках проектов.';
      group.appendChild(note);
      container.appendChild(group);
    }

    byId('btn-save').disabled = container.querySelectorAll('input[type="checkbox"]').length === 0;
  }

  async function loadBackup() {
    const saved = inventory ? snapshotBackupChecks() : null;
    let inv;
    try {
      inv = await window.claudeBackup.scan();
    } catch (err) {
      inventory = null;
      setResult(byId('backup-result'), 'error', err && err.message ? err.message : String(err));
      return;
    }
    if (!inv || inv.ok === false) {
      inventory = null;
      setResult(byId('backup-result'), 'error', (inv && inv.error) || 'Не удалось просканировать окружение');
      return;
    }
    inventory = inv;
    renderBackupGroups(inv, saved);
    renderBackupWarnings(byId('backup-result'), inv && inv.warnings);
  }

  function collectSelection() {
    const selection = {
      skillNames: [],
      pluginIds: [],
      mcpNames: [],
      agentNames: [],
      commandNames: [],
      outputStyleNames: [],
      includeClaudeMd: false,
      projectMcpPaths: [],
    };
    const boxes = document.querySelectorAll('#backup-groups input[type="checkbox"]:checked');
    for (const box of boxes) {
      const kind = box.dataset.kind;
      const name = box.dataset.name;
      if (kind === 'skill') selection.skillNames.push(name);
      else if (kind === 'plugin') selection.pluginIds.push(name);
      else if (kind === 'mcp') selection.mcpNames.push(name);
      else if (kind === 'agent') selection.agentNames.push(name);
      else if (kind === 'command') selection.commandNames.push(name);
      else if (kind === 'outputStyle') selection.outputStyleNames.push(name);
      else if (kind === 'claudeMd') selection.includeClaudeMd = true;
      else if (kind === 'projectMcp') selection.projectMcpPaths.push(name);
    }
    return selection;
  }

  function validateEncryptForm(enabled, password, password2) {
    if (!enabled) return { ok: true, password: null };
    if (typeof password !== 'string' || password.length < 8) {
      return { ok: false, error: 'Пароль должен быть не короче 8 символов' };
    }
    if (password.length > 1024) return { ok: false, error: 'Слишком длинный пароль' };
    if (password !== password2) return { ok: false, error: 'Пароли не совпадают' };
    return { ok: true, password };
  }

  async function onSave() {
    const btn = byId('btn-save');
    const resultEl = byId('backup-result');
    const enabled = byId('opt-encrypt').checked;
    const form = validateEncryptForm(enabled, byId('encrypt-password').value, byId('encrypt-password2').value);
    if (!form.ok) {
      setResult(resultEl, 'error', form.error);
      rememberError({ code: 'INVALID_PASSWORD', message: form.error }, 'save');
      return;
    }
    btn.disabled = true;
    try {
      const res = await window.claudeBackup.saveBackup(collectSelection(), { password: form.password });
      if (!res || res.canceled) return;
      if (res.ok === false) {
        setResult(resultEl, 'error', res.error || 'Не удалось сохранить бэкап');
        rememberError({ code: res.code || 'SAVE_FAILED', message: res.error || 'Не удалось сохранить бэкап' }, 'save');
      } else {
        setResult(
          resultEl,
          'ok',
          'Бэкап сохранён: ' + res.path + ' (' + res.bytes + ' байт)' + (res.encrypted ? ' · зашифрован паролем' : '')
        );
        byId('encrypt-password').value = '';
        byId('encrypt-password2').value = '';
      }
    } catch (err) {
      setResult(resultEl, 'error', err && err.message ? err.message : String(err));
      rememberError(err, 'save');
    } finally {
      btn.disabled = document.querySelectorAll('#backup-groups input[type="checkbox"]').length === 0;
    }
  }

  function buildIntegrityMessage(opened, encrypted) {
    const integrity = opened && opened.integrity ? opened.integrity : null;
    const warnings = Array.isArray(opened && opened.warnings) ? opened.warnings.slice() : [];
    const lines = [];
    let state = 'ok';
    if (integrity && integrity.present) {
      if (integrity.valid) {
        lines.push('Контрольная сумма SHA-256 совпадает — файл не изменялся');
      } else {
        state = 'error';
        lines.push('ВНИМАНИЕ: контрольная сумма SHA-256 не совпадает — файл мог быть изменён или повреждён');
        lines.push('Ожидалось: ' + integrity.expected);
        lines.push('Получено:  ' + integrity.actual);
      }
    } else {
      state = 'warn';
      const version =
        opened && opened.manifest && Number.isInteger(opened.manifest.formatVersion)
          ? opened.manifest.formatVersion
          : null;
      if (version !== null && version >= 2) {
        lines.push('Контрольная сумма отсутствует: целостность файла не подтверждена');
      } else {
        lines.push('Контрольная сумма отсутствует (бэкап старого формата) — целостность файла не подтверждена');
      }
    }
    for (const w of warnings) {
      const text = String(w);
      if (/Контрольная сумма не совпадает/.test(text)) continue;
      if (/Контрольная сумма отсутствует/.test(text)) continue;
      lines.push(text);
      if (state === 'ok') state = 'warn';
    }
    if (encrypted) lines.push('Файл расшифрован паролем');
    return { state, text: lines.join('\n') };
  }

  function renderIntegrity() {
    const el = byId('restore-integrity');
    if (!integrityState.text && planWarnings.length === 0) {
      setResult(el, '', '');
      return;
    }
    const lines = [];
    if (integrityState.text) lines.push(integrityState.text);
    for (const w of planWarnings) lines.push('План восстановления: ' + w);
    let state = integrityState.state || 'ok';
    if (planWarnings.length > 0 && state === 'ok') state = 'warn';
    setResult(el, state, lines.join('\n'));
  }

  function renderRestorePreview(manifest, fileName) {
    const summaryEl = byId('restore-summary');
    const skills = Array.isArray(manifest.skills) ? manifest.skills : [];
    const plugins = Array.isArray(manifest.plugins) ? manifest.plugins : [];
    const marketplaces = Array.isArray(manifest.marketplaces) ? manifest.marketplaces : [];
    const mcpServers =
      manifest.mcpServers && typeof manifest.mcpServers === 'object' && !Array.isArray(manifest.mcpServers)
        ? manifest.mcpServers
        : {};
    const mcpNames = Object.keys(mcpServers);
    const agents = Array.isArray(manifest.agents) ? manifest.agents : [];
    const commands = Array.isArray(manifest.commands) ? manifest.commands : [];
    const outputStyles = Array.isArray(manifest.outputStyles) ? manifest.outputStyles : [];
    const projectMcp = Array.isArray(manifest.projectMcpServers) ? manifest.projectMcpServers : [];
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
    if (agents.length > 0) counts.push(agents.length + ' ' + plural(agents.length, 'агент', 'агента', 'агентов'));
    if (commands.length > 0) counts.push(commands.length + ' ' + plural(commands.length, 'команда', 'команды', 'команд'));
    if (outputStyles.length > 0) counts.push(outputStyles.length + ' ' + plural(outputStyles.length, 'стиль', 'стиля', 'стилей'));
    if (manifest.claudeMd) counts.push('CLAUDE.md');
    if (projectMcp.length > 0) counts.push('проектных MCP: ' + projectMcp.length);
    setSummary(
      summaryEl,
      '',
      (fileName ? 'Файл ' + fileName + ' · ' : '') +
        'Создан ' + formatDate(manifest.createdAt) + ' · машина ' + hostname + ' · ' + counts.join(', ')
    );
  }

  function previewStatusMeta(step) {
    if (!step || typeof step !== 'object') return { text: '', cls: 'badge-muted' };
    if (step.status === 'install') {
      if (step.replaces) return { text: 'замена', cls: 'badge-warn' };
      return { text: 'будет установлено', cls: 'badge-on' };
    }
    if (step.status === 'skip') {
      return { text: step.exists ? 'уже есть — пропуск' : 'пропуск', cls: 'badge-muted' };
    }
    if (step.status === 'conflict') {
      return { text: 'конфликт', cls: 'badge-off' };
    }
    return { text: String(step.status || ''), cls: 'badge-muted' };
  }

  const PLAN_GROUPS = [
    ['marketplace:', 'Маркетплейсы'],
    ['plugin:', 'Плагины'],
    ['enable:', 'Плагины'],
    ['skill:', 'Скиллы'],
    ['agents:', 'Агенты'],
    ['commands:', 'Команды'],
    ['output-styles:', 'Стили вывода'],
    ['claudeMd', 'CLAUDE.md'],
    ['mcp:', 'MCP-серверы'],
    ['project-mcp:', 'Проектные MCP'],
  ];

  function planGroupTitle(key) {
    for (const [prefix, title] of PLAN_GROUPS) {
      if (key === prefix || key.startsWith(prefix)) return title;
    }
    return 'Прочее';
  }

  function createInlineCheckbox(role, key, labelText, name, stateMap) {
    const wrap = document.createElement('label');
    wrap.className = 'checkbox inline-checkbox';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.role = role;
    box.dataset.key = key;
    if (name !== undefined) box.dataset.name = name;
    if (stateMap && stateMap.has(key)) box.checked = stateMap.get(key) === true;
    if (stateMap) {
      box.addEventListener('change', () => stateMap.set(key, box.checked === true));
    }
    const check = document.createElement('span');
    check.className = 'check-box';
    check.setAttribute('aria-hidden', 'true');
    check.appendChild(createCheckIcon());
    const label = document.createElement('span');
    label.className = 'check-label';
    label.textContent = labelText;
    wrap.appendChild(box);
    wrap.appendChild(check);
    wrap.appendChild(label);
    return wrap;
  }

  function renderPlan(steps, warnings) {
    const listEl = byId('restore-list');
    listEl.replaceChildren();
    planWarnings = Array.isArray(warnings) ? warnings.slice() : [];
    renderIntegrity();
    if (!Array.isArray(steps)) {
      updateRestoreButton();
      return;
    }
    const order = [];
    const byTitle = new Map();
    for (const step of steps) {
      const title = planGroupTitle(step.key || '');
      if (!byTitle.has(title)) {
        byTitle.set(title, []);
        order.push(title);
      }
      byTitle.get(title).push(step);
    }
    for (const title of order) {
      const groupSteps = byTitle.get(title);
      const group = createGroup(title + ' (' + groupSteps.length + ')');
      for (const step of groupSteps) {
        const item = document.createElement('div');
        item.className = 'item plan-item';
        const label = document.createElement('span');
        label.className = 'item-label';
        label.textContent = step.label || step.key || '';
        if (step.reason) {
          const reason = document.createElement('span');
          reason.className = 'item-reason';
          reason.textContent = ' — ' + step.reason;
          label.appendChild(reason);
        }
        const meta = previewStatusMeta(step);
        item.appendChild(label);
        item.appendChild(createBadge(meta.text, meta.cls));
        if (step.status === 'skip' && step.exists && step.overwritable) {
          item.appendChild(createInlineCheckbox('overwrite', step.key, 'Заменить', undefined, overwriteChecks));
        } else if (step.status === 'conflict' && step.replaceable) {
          item.appendChild(createInlineCheckbox('replace-mcp', step.key, 'Заменить MCP-сервер', step.name || '', replaceChecks));
        }
        group.appendChild(item);
      }
      listEl.appendChild(group);
    }
    updateRestoreButton();
  }

  function collectPreviewOptions() {
    return {
      overwriteSkills: byId('opt-overwrite').checked === true,
      restoreProjectMcp: byId('opt-project-mcp').checked === true,
    };
  }

  async function requestPreview() {
    if (restoring) return;
    if (!currentManifest || !openedId) {
      previewing = false;
      planReady = false;
      renderPlan([], []);
      updateRestoreButton();
      return;
    }
    const seq = ++previewSeq;
    previewing = true;
    planReady = false;
    updateRestoreButton();
    let res;
    try {
      res = await window.claudeBackup.previewRestore(openedId, collectPreviewOptions());
    } catch (err) {
      if (seq !== previewSeq) return;
      res = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    if (seq !== previewSeq) return;
    previewing = false;
    if (!res || !res.ok) {
      planWarnings = [];
      planReady = false;
      renderIntegrity();
      const listEl = byId('restore-list');
      listEl.replaceChildren();
      if (res && res.code === 'STALE_BACKUP') {
        openedId = null;
        currentManifest = null;
        setSummary(
          byId('restore-summary'),
          'error',
          res.error || 'Открытый бэкап устарел — откройте файл заново'
        );
      } else {
        setSummary(byId('restore-summary'), 'error', (res && res.error) || 'Не удалось построить план восстановления');
      }
      rememberError(res || { code: 'PREVIEW_FAILED', message: 'Не удалось построить план восстановления' }, 'preview');
      updateRestoreButton();
      return;
    }
    planReady = true;
    renderPlan(res.steps, res.warnings);
  }

  function clearOpenedBackup() {
    openedId = null;
    currentManifest = null;
    currentFileName = '';
    planReady = false;
    previewing = false;
    previewSeq += 1;
    planWarnings = [];
    overwriteChecks.clear();
    replaceChecks.clear();
    byId('restore-list').replaceChildren();
    renderIntegrity();
  }

  function resetRestoreState() {
    clearOpenedBackup();
    currentFileName = '';
    integrityState = { state: '', text: '' };
    byId('restore-log').textContent = '';
    setResult(byId('restore-report'), '', '');
    setResult(byId('restore-integrity'), '', '');
    setSummary(byId('restore-summary'), '', '');
    byId('report-actions').classList.add('hidden');
    setResult(byId('report-status'), '', '');
    byId('btn-cancel').classList.add('hidden');
    byId('opt-project-mcp').checked = false;
    byId('opt-overwrite').checked = false;
    reportText = '';
    updateRestoreButton();
  }

  function acceptOpenedBackup(res, encrypted) {
    openedId = typeof res.id === 'string' && res.id ? res.id : null;
    currentManifest = res.manifest;
    currentFileName = res.fileName || '';
    integrityState = buildIntegrityMessage(res, encrypted);
    planWarnings = [];
    overwriteChecks.clear();
    replaceChecks.clear();
    planReady = false;
    reportText = '';
    byId('report-actions').classList.add('hidden');
    setResult(byId('report-status'), '', '');
    setResult(byId('restore-report'), '', '');
    byId('restore-log').textContent = '';
    byId('btn-cancel').classList.add('hidden');
    byId('restore-list').replaceChildren();
    renderIntegrity();
    renderRestorePreview(res.manifest, currentFileName);
    updateRestoreButton();
    requestPreview();
  }

  function openUnlockDialog(res) {
    switchTab('restore');
    resetRestoreState();
    unlockSeq += 1;
    pendingUnlockId = typeof res.unlockId === 'string' && res.unlockId ? res.unlockId : null;
    byId('unlock-file').textContent =
      'Файл «' + (res.fileName || 'бэкапа') + '» зашифрован паролем. Введите пароль, чтобы открыть его.';
    const input = byId('unlock-password');
    input.value = '';
    setResult(byId('unlock-error'), '', '');
    byId('unlock-overlay').classList.remove('hidden');
    byId('btn-unlock').disabled = false;
    if (typeof input.focus === 'function') input.focus();
  }

  function closeUnlockDialog() {
    unlockSeq += 1;
    pendingUnlockId = null;
    byId('unlock-overlay').classList.add('hidden');
    byId('unlock-password').value = '';
    setResult(byId('unlock-error'), '', '');
    byId('btn-unlock').disabled = false;
  }

  async function onUnlock() {
    const btn = byId('btn-unlock');
    const input = byId('unlock-password');
    const errorEl = byId('unlock-error');
    const password = input.value;
    const id = pendingUnlockId;
    if (!id) {
      setResult(errorEl, 'error', 'Открытие устарело — откройте файл заново');
      return;
    }
    if (!password) {
      setResult(errorEl, 'error', 'Введите пароль');
      return;
    }
    const seq = ++unlockSeq;
    btn.disabled = true;
    try {
      const res = await window.claudeBackup.unlockBackup(id, password);
      if (seq !== unlockSeq || pendingUnlockId !== id) return;
      if (!res || !res.ok) {
        if (res && (res.code === 'UNLOCK_STALE' || res.code === 'UNLOCK_CANCELLED')) {
          closeUnlockDialog();
          handleOpenError(res.error || 'Открытие устарело — откройте файл заново');
          return;
        }
        setResult(errorEl, 'error', (res && res.error) || 'Не удалось расшифровать файл');
        input.value = '';
        if (typeof input.focus === 'function') input.focus();
        rememberError({ code: res && res.code ? res.code : 'UNLOCK_FAILED', message: (res && res.error) || 'Не удалось расшифровать файл' }, 'unlock');
        return;
      }
      closeUnlockDialog();
      acceptOpenedBackup(res, true);
    } catch (err) {
      if (seq !== unlockSeq || pendingUnlockId !== id) return;
      setResult(errorEl, 'error', err && err.message ? err.message : String(err));
    } finally {
      if (seq === unlockSeq) btn.disabled = false;
    }
  }

  function cancelUnlock() {
    const id = pendingUnlockId;
    closeUnlockDialog();
    if (id && window.claudeBackup.cancelUnlock) {
      try {
        const pending = window.claudeBackup.cancelUnlock(id);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch {
        // ignore
      }
    }
  }

  function handleOpenError(text) {
    resetRestoreState();
    setSummary(byId('restore-summary'), 'error', text || 'Не удалось открыть файл бэкапа');
    rememberError({ code: 'OPEN_FAILED', message: text || 'Не удалось открыть файл бэкапа' }, 'open');
  }

  function handleOpenResult(res, fromDrop) {
    if (!res || res.canceled) return;
    if (fromDrop) switchTab('restore');
    if (res.encrypted) {
      openUnlockDialog(res);
      return;
    }
    if (!byId('unlock-overlay').classList.contains('hidden')) closeUnlockDialog();
    if (!res.ok) {
      handleOpenError(res.error);
      return;
    }
    acceptOpenedBackup(res, false);
  }

  async function onOpen() {
    const btn = byId('btn-open');
    const seq = ++openSeq;
    btn.disabled = true;
    try {
      const res = await window.claudeBackup.openBackup();
      if (seq !== openSeq) return;
      handleOpenResult(res, false);
    } catch (err) {
      if (seq !== openSeq) return;
      handleOpenError(err && err.message ? err.message : String(err));
    } finally {
      if (seq === openSeq) btn.disabled = restoring;
    }
  }

  async function onOpenDroppedFile(file) {
    if (restoring) return;
    switchTab('restore');
    const seq = ++openSeq;
    let res;
    try {
      res = await window.claudeBackup.openDroppedFile(file);
    } catch (err) {
      if (seq !== openSeq) return;
      handleOpenError(err && err.message ? err.message : String(err));
      return;
    }
    if (seq !== openSeq) return;
    handleOpenResult(res, true);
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
      else if (ev.status === 'cancelled') appendLine(logEl, '  [отменено] ' + label);
      else appendLine(logEl, '  [ошибка] ' + label + message);
    } else if (ev.type === 'cancelled') {
      appendLine(logEl, '— отмена: оставшиеся шаги не выполняются —');
    } else if (ev.type === 'verify') {
      const verification = Array.isArray(ev.verification) ? ev.verification : [];
      for (const v of verification) {
        const detail = v && v.ok ? 'ok' : (v && v.detail) || 'ошибка';
        appendLine(logEl, '  [проверка] ' + ((v && v.label) || '') + ': ' + detail);
      }
    }
  }

  function formatRestoreReport(report, now, fileName) {
    if (!report || (report.ok === false && report.error)) {
      return 'Восстановление не выполнено: ' + ((report && report.error) || 'неизвестная ошибка');
    }
    const summary = report.summary || { ok: 0, skipped: 0, failed: 0 };
    const lines = [];
    lines.push('Claude Backup — отчёт о восстановлении');
    const date = now instanceof Date ? now : new Date();
    lines.push('Дата: ' + date.toLocaleString('ru-RU'));
    const shownFileName = typeof fileName === 'string' ? fileName : currentFileName;
    if (shownFileName) lines.push('Файл: ' + stripLogControls(shownFileName));
    lines.push(
      'Восстановлено: ' + (summary.ok || 0) +
        ' · Пропущено: ' + (summary.skipped || 0) +
        ' · Ошибок: ' + (summary.failed || 0) +
        (summary.cancelled ? ' · Отменено: ' + summary.cancelled : '')
    );
    lines.push(
      'Итог: ' +
        (report.cancelled ? 'отменено пользователем' : report.ok ? 'успешно' : 'есть ошибки')
    );
    lines.push('');
    lines.push('Шаги:');
    const items = Array.isArray(report.items) ? report.items : [];
    if (items.length === 0) lines.push('  (шагов не было)');
    for (const item of items) {
      const message = item.message ? ' — ' + item.message : '';
      if (item.status === 'ok') lines.push('  [ok] ' + item.label);
      else if (item.status === 'skipped') lines.push('  [пропущено] ' + item.label + message);
      else if (item.status === 'cancelled') lines.push('  [отменено] ' + item.label);
      else lines.push('  [ошибка] ' + item.label + message);
    }
    const verification = Array.isArray(report.verification) ? report.verification : [];
    if (verification.length > 0) {
      lines.push('');
      lines.push('Проверка:');
      for (const v of verification) {
        lines.push('  [' + (v && v.ok ? 'ok' : 'ошибка') + '] ' + ((v && v.label) || '') + (v && v.detail ? ': ' + v.detail : ''));
      }
    }
    const warnings = Array.isArray(report.warnings) ? report.warnings : [];
    if (warnings.length > 0) {
      lines.push('');
      lines.push('Предупреждения:');
      for (const w of warnings) lines.push('  - ' + w);
    }
    return lines.join('\n');
  }

  function renderRestoreReport(reportEl, report, fileName) {
    if (!report || (report.ok === false && report.error)) {
      setResult(reportEl, 'error', (report && report.error) || 'Не удалось выполнить восстановление');
      reportText = formatRestoreReport(report, undefined, fileName);
      if (report && report.error) rememberError({ code: 'RESTORE_FAILED', message: report.error }, 'restore');
      return;
    }
    const summary = report.summary || { ok: 0, skipped: 0, failed: 0 };
    const failedChecks = Array.isArray(report.verification)
      ? report.verification.filter((v) => v && v.ok === false)
      : [];
    reportText = formatRestoreReport(report, undefined, fileName);
    const healthy = !report.cancelled && (summary.failed || 0) === 0 && failedChecks.length === 0 && report.ok !== false;
    const state = healthy ? 'ok' : report.cancelled ? 'warn' : 'error';
    setResult(reportEl, state, reportText);
  }

  function collectRestoreOptions() {
    const overwriteKeys = [];
    const replaceMcpKeys = [];
    for (const box of document.querySelectorAll('#restore-list input[data-role="overwrite"]:checked')) {
      if (box.dataset.key) overwriteKeys.push(box.dataset.key);
    }
    for (const box of document.querySelectorAll('#restore-list input[data-role="replace-mcp"]:checked')) {
      if (box.dataset.key) replaceMcpKeys.push(box.dataset.key);
    }
    return {
      overwriteSkills: byId('opt-overwrite').checked === true,
      overwriteKeys,
      replaceMcpKeys,
      restoreProjectMcp: byId('opt-project-mcp').checked === true,
    };
  }

  async function onRestore() {
    if (!currentManifest || !openedId || !cliOk || restoring) return;
    if (previewing || !planReady) return;
    const restoreBtn = byId('btn-restore');
    const openBtn = byId('btn-open');
    const cancelBtn = byId('btn-cancel');
    const logEl = byId('restore-log');
    const reportEl = byId('restore-report');
    const id = openedId;
    const fileNameSnapshot = currentFileName;
    const options = collectRestoreOptions();
    restoring = true;
    restoreBtn.disabled = true;
    openBtn.disabled = true;
    cancelBtn.classList.remove('hidden');
    cancelBtn.disabled = false;
    cancelBtn.textContent = 'Отменить восстановление';
    byId('report-actions').classList.add('hidden');
    setResult(byId('report-status'), '', '');
    logEl.textContent = '';
    setResult(reportEl, '', '');
    stepLabels.clear();
    let off = null;
    try {
      off = window.claudeBackup.onProgress((ev) => appendEvent(ev));
      const report = await window.claudeBackup.restore(id, options);
      if (off) {
        off();
        off = null;
      }
      if (report && report.canceled && !report.items) {
        reportText = '';
        setResult(reportEl, '', '');
      } else {
        renderRestoreReport(reportEl, report, fileNameSnapshot);
        if (reportText) byId('report-actions').classList.remove('hidden');
      }
    } catch (err) {
      if (off) {
        off();
        off = null;
      }
      setResult(reportEl, 'error', err && err.message ? err.message : String(err));
      rememberError(err, 'restore');
    } finally {
      if (off) {
        try {
          off();
        } catch {
          // ignore
        }
      }
      restoring = false;
      openBtn.disabled = false;
      cancelBtn.classList.add('hidden');
      overwriteChecks.clear();
      replaceChecks.clear();
      updateRestoreButton();
      loadBackup();
      requestPreview();
    }
  }

  async function onCancelRestore() {
    if (!restoring) return;
    const cancelBtn = byId('btn-cancel');
    cancelBtn.disabled = true;
    cancelBtn.textContent = 'Отмена…';
    try {
      await window.claudeBackup.cancelRestore();
    } catch {
      // ignore
    }
  }

  async function onCopyReport() {
    const statusEl = byId('report-status');
    if (!reportText) return;
    try {
      const res = await window.claudeBackup.copyText(reportText);
      if (res && res.ok) setResult(statusEl, 'ok', 'Отчёт скопирован в буфер обмена');
      else setResult(statusEl, 'error', (res && res.error) || 'Не удалось скопировать отчёт');
    } catch (err) {
      setResult(statusEl, 'error', err && err.message ? err.message : String(err));
    }
  }

  async function onSaveReport() {
    const statusEl = byId('report-status');
    if (!reportText) return;
    try {
      const res = await window.claudeBackup.saveReport(reportText);
      if (!res || res.canceled) return;
      if (res.ok === false) setResult(statusEl, 'error', res.error || 'Не удалось сохранить отчёт');
      else setResult(statusEl, 'ok', 'Отчёт сохранён: ' + res.path);
    } catch (err) {
      setResult(statusEl, 'error', err && err.message ? err.message : String(err));
    }
  }

  function openAbout() {
    byId('about-overlay').classList.remove('hidden');
    setResult(byId('about-update-result'), '', '');
    setResult(byId('about-diag-status'), '', '');
    byId('btn-open-release').classList.add('hidden');
    releaseUrl = '';
    byId('btn-about-close').focus();
  }

  function closeAbout() {
    byId('about-overlay').classList.add('hidden');
  }

  async function onAboutLink(link) {
    if (!appInfo) return;
    const map = { repo: appInfo.repoUrl, releases: appInfo.releasesUrl, issues: appInfo.issuesUrl };
    const url = map[link];
    if (!url) return;
    try {
      const res = await window.claudeBackup.openExternal(url);
      if (res && res.ok === false) setResult(byId('about-update-result'), 'error', res.error || 'Ссылка не разрешена');
    } catch {
      // ignore
    }
  }

  async function onCheckUpdates() {
    const btn = byId('btn-check-updates');
    const el = byId('about-update-result');
    const openBtn = byId('btn-open-release');
    btn.disabled = true;
    openBtn.classList.add('hidden');
    setResult(el, '', 'Проверка обновлений…');
    try {
      const res = await window.claudeBackup.checkUpdates();
      if (!res || !res.ok) {
        setResult(el, 'error', (res && res.error) || 'Не удалось проверить обновления');
        return;
      }
      if (res.hasUpdate) {
        const published = res.publishedAt ? ' · опубликована ' + formatDate(res.publishedAt) : '';
        setResult(el, 'warn', 'Доступна новая версия ' + res.latest + ' (у вас ' + res.current + ')' + published);
        releaseUrl = res.url || appInfo && appInfo.releasesUrl;
        openBtn.classList.remove('hidden');
      } else {
        setResult(el, 'ok', 'У вас последняя версия: ' + res.current);
      }
    } catch (err) {
      setResult(el, 'error', err && err.message ? err.message : String(err));
    } finally {
      btn.disabled = false;
    }
  }

  async function onOpenRelease() {
    if (!releaseUrl) return;
    const res = await window.claudeBackup.openExternal(releaseUrl);
    if (res && res.ok === false) setResult(byId('about-update-result'), 'error', res.error || 'Ссылка не разрешена');
  }

  async function onCopyDiagnostics() {
    const btn = byId('btn-copy-diagnostics');
    const el = byId('about-diag-status');
    btn.disabled = true;
    try {
      const res = await window.claudeBackup.getDiagnostics({
        lastError,
      });
      if (!res || !res.ok) {
        setResult(el, 'error', (res && res.error) || 'Не удалось собрать диагностику');
        return;
      }
      const copy = await window.claudeBackup.copyText(res.text);
      if (copy && copy.ok) setResult(el, 'ok', 'Диагностика скопирована в буфер обмена');
      else setResult(el, 'error', (copy && copy.error) || 'Не удалось скопировать диагностику');
    } catch (err) {
      setResult(el, 'error', err && err.message ? err.message : String(err));
    } finally {
      btn.disabled = false;
    }
  }

  async function loadAppInfo() {
    try {
      const info = await window.claudeBackup.getInfo();
      if (info && info.ok) {
        appInfo = info;
        byId('app-version').textContent = 'Claude Backup ' + info.version + ' · формат v' + info.formatVersion;
        byId('about-version').textContent =
          'Версия ' + info.version + ' · формат бэкапа v' + info.formatVersion + ' · ' + info.platform + ' ' + info.arch;
      }
    } catch {
      // keep default text
    }
  }

  function initDragAndDrop() {
    const overlay = byId('drop-overlay');
    const hasFiles = (event) =>
      event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      overlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) overlay.classList.add('hidden');
    });
    window.addEventListener('drop', (event) => {
      event.preventDefault();
      dragDepth = 0;
      overlay.classList.add('hidden');
      if (restoring) return;
      const files = event.dataTransfer && event.dataTransfer.files;
      if (!files || files.length === 0) return;
      onOpenDroppedFile(files[0]);
    });
  }

  function initEncryptToggle() {
    const toggle = byId('opt-encrypt');
    const fields = byId('encrypt-fields');
    toggle.addEventListener('change', () => {
      fields.classList.toggle('hidden', !toggle.checked);
      if (toggle.checked) byId('encrypt-password').focus();
      else {
        byId('encrypt-password').value = '';
        byId('encrypt-password2').value = '';
      }
    });
  }

  function init() {
    const tabs = document.querySelectorAll('.tab');
    for (const btn of tabs) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }
    byId('btn-save').addEventListener('click', onSave);
    byId('btn-open').addEventListener('click', onOpen);
    byId('btn-restore').addEventListener('click', onRestore);
    byId('btn-cancel').addEventListener('click', onCancelRestore);
    byId('btn-copy-report').addEventListener('click', onCopyReport);
    byId('btn-save-report').addEventListener('click', onSaveReport);
    byId('btn-about').addEventListener('click', openAbout);
    byId('btn-about-close').addEventListener('click', closeAbout);
    byId('btn-check-updates').addEventListener('click', onCheckUpdates);
    byId('btn-open-release').addEventListener('click', onOpenRelease);
    byId('btn-copy-diagnostics').addEventListener('click', onCopyDiagnostics);
    for (const btn of document.querySelectorAll('[data-link]')) {
      btn.addEventListener('click', () => onAboutLink(btn.dataset.link));
    }
    byId('btn-unlock').addEventListener('click', onUnlock);
    byId('btn-unlock-cancel').addEventListener('click', cancelUnlock);
    byId('unlock-password').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onUnlock();
      }
    });
    byId('opt-project-mcp').addEventListener('change', () => requestPreview());
    byId('opt-overwrite').addEventListener('change', () => requestPreview());
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!byId('about-overlay').classList.contains('hidden')) closeAbout();
      else if (!byId('unlock-overlay').classList.contains('hidden')) cancelUnlock();
    });
    initEncryptToggle();
    initDragAndDrop();
    initLiquidGlass();
    refreshCli();
    loadBackup();
    loadAppInfo();
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      formatScanWarnings,
      renderBackupWarnings,
      glassSpot,
      formatRestoreReport,
      previewStatusMeta,
      buildIntegrityMessage,
      validateEncryptForm,
      savedChecked,
      stripLogControls,
    };
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', init);
  }
})();
