(() => {
  'use strict';
  const api = document.body.dataset.apiPath;
  const $ = id => document.getElementById(id);
  const statuses = {EXTRACTED:'已提取',CONVERTED:'已换算',CROSS_CHECKED:'已交叉核验',DEFAULTED:'默认值',DERIVED_REVIEW:'待人工核对',MISSING:'资料缺失',CONFLICT:'来源冲突',MANUAL_CONFIRMED:'已应用',EDITED:'已修改',READY:'已就绪',REVIEW_REQUIRED:'待核对'};
  const warnings = {UNIT_UNKNOWN:'原始单位不明，请核对后输入标准单位数值',SOURCE_CONFLICT:'不同来源的数值存在差异',WEIGHT_SCOPE_DIFFERENCE:'商品重量与物流重量口径不同，请确认',READING_REVIEW_REQUIRED:'已根据商品名自动生成读音，可核对或修改',CROSS_CHECK_UNAVAILABLE:'缺少可验证的交叉来源',INVALID_NUMBER:'原始数字格式异常'};
  warnings.NAME_CHANGED_READING_REVIEW = '商品名称已修改，请重新核对两个读音字段';
  warnings.PRICE_COMPONENT_MISSING = '请核对原単価、マージン和パッケージ，并填写合计';
  warnings.ALPHANUMERIC_READING_REVIEW = '英文与数字已保留半角原样，请核对读音';
  warnings.READING_UNRESOLVED = '商品名中仍有无法转换的内容，请填写半角カナ';
  warnings.NON_ASCII_ENGLISH = '此字段需半角英文，仍有中文或日文时请人工修改';
  warnings.DIMENSION_OVER_1M = '⚠ 尺寸超过 1m（100cm），请再次确认检品报告是否输入有误（如单位或小数点错误）';
  const readyStatuses = new Set(['EXTRACTED','CONVERTED','CROSS_CHECKED','DEFAULTED','MANUAL_CONFIRMED']);
  const embedMode = new URLSearchParams(location.search).get('embed') === '1' && window.parent !== window;
  const ALLOWED_EMBED_ORIGINS = new Set(['https://new-product-pro.pages.dev', 'https://seria-scm-shanghai.github.io']);
  let embedParentOrigin = '*';
  let embedRequestId = '';
  let embedExpectedJan = '';
  let accessCode = '';
  let settings, batch, activeJan, filter = 'all', selectedFiles = [], working = false, previewTimer = null;

  function allowedParentOrigin(origin) {
    if (!origin) return false;
    if (ALLOWED_EMBED_ORIGINS.has(origin)) return true;
    return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  }
  function postToParent(payload, transfer = []) {
    if (!embedMode) return;
    window.parent.postMessage(payload, embedParentOrigin || '*', transfer);
  }

  function element(tag, className, text) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (text !== undefined) item.textContent = text;
    return item;
  }
  function message(text, error = false) {
    const box = $('message');
    box.hidden = !text;
    box.className = 'message' + (error ? ' error' : '');
    box.textContent = text || '';
  }
  async function request(path, options) {
    const headers = new Headers(options?.headers);
    headers.set('X-Pilot-Access', accessCode);
    const response = await fetch(api + path, {cache:'no-store',...options,headers});
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const detail = data?.detail;
      const info = typeof detail === 'string' ? detail : detail?.message || (Array.isArray(detail) ? '输入格式有误，请检查后重试' : '请求失败，请稍后重试');
      const issues = detail?.errors?.map(item => item.message).filter(Boolean).join('；');
      const error = new Error(issues ? info + ' · ' + issues : info);
      error.status = response.status;
      throw error;
    }
    return response;
  }
  function permitted(name) { return Boolean(settings?.permissions?.includes(name)); }
  function record() { return batch?.records.find(r => r.jan === activeJan); }
  function displayValue(item) {
    const key = item.field_key;
    return key === '仕入先' || key.includes('材質') ? item.csv_value : item.value;
  }
  function editable(key) { return !['商品コード','仕入先'].includes(key) && permitted('business.edit'); }
  function busy(value) {
    working = value;
    document.body.classList.toggle('busy', value);
    $('preview').disabled = value || !permitted('file.import') || !selectedFiles.length;
    if (!previewTimer) $('preview').textContent = value ? '正在处理…' : '生成预览';
    $('export-zip').disabled = value || !batch || !permitted('file.export');
    if ($('embed-cancel')) $('embed-cancel').disabled = value;
    $('files').disabled = value || !permitted('file.import');
    $('record').disabled = value;
    $('normalize-names').disabled = value || !batch || !editable('商品名称');
    for (const item of $('fields').querySelectorAll('input,textarea,select,.mat-picker-trigger')) item.disabled = value || !editable(item.dataset.key);
  }
  const _smallKana = {'ァ':'ア','ィ':'イ','ゥ':'ウ','ェ':'エ','ォ':'オ'};
  function normMatSearch(str) {
    return String(str || '').normalize('NFKC').toLowerCase().replace(/[ァィゥェォ]/g, ch => _smallKana[ch]).replace(/[ー・\s]+/g, '');
  }
  function materialList() {
    if (!settings?._matList) {
      settings._matList = (settings?.material_options || []).map(opt => ({
        code: opt.code,
        ja: opt.ja,
        zh: opt.zh || '',
        label: opt.code + ' ' + opt.ja + (opt.zh ? '（' + opt.zh + '）' : ''),
        search: normMatSearch(opt.code + ' ' + opt.ja + ' ' + (opt.zh || '')),
      }));
      settings._matByCode = Object.fromEntries(settings._matList.map(opt => [opt.code, opt]));
    }
    return settings._matList;
  }
  let activeMatPanel = null;
  function closeMatPanel() {
    if (!activeMatPanel) return;
    activeMatPanel.cleanup();
    activeMatPanel = null;
  }
  function openMatPanel(trigger, currentVal, onSelect) {
    if (activeMatPanel && activeMatPanel.trigger === trigger) { closeMatPanel(); return; }
    closeMatPanel();
    const list = materialList();
    const panel = element('div', 'mat-picker-panel');
    const searchWrap = element('div', 'mat-picker-search-wrap');
    const search = element('input', 'mat-picker-search');
    search.type = 'search';
    search.placeholder = '搜索编号 / 日文 / 中文（如 004、PP、塩化ビニール、聚丙烯）';
    searchWrap.append(search);
    const listBox = element('div', 'mat-picker-list');
    listBox.setAttribute('role', 'listbox');
    panel.append(searchWrap, listBox);
    document.body.append(panel);

    const rect = trigger.getBoundingClientRect();
    const panelWidth = Math.max(rect.width, 340);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    panel.style.width = Math.min(panelWidth, window.innerWidth - 16) + 'px';
    panel.style.left = left + 'px';
    if (spaceBelow < 240 && spaceAbove > spaceBelow) {
      panel.style.bottom = (window.innerHeight - rect.top + 4) + 'px';
      panel.style.maxHeight = Math.min(310, spaceAbove - 8) + 'px';
    } else {
      panel.style.top = (rect.bottom + 4) + 'px';
      panel.style.maxHeight = Math.min(310, Math.max(160, spaceBelow - 4)) + 'px';
    }

    let rendered = [];
    let activeIdx = -1;
    function highlight(idx) {
      if (!rendered.length) { activeIdx = -1; return; }
      activeIdx = (idx + rendered.length) % rendered.length;
      rendered.forEach((btn, i) => btn.classList.toggle('is-active', i === activeIdx));
      rendered[activeIdx]?.scrollIntoView({block: 'nearest'});
    }
    function renderOptions(query) {
      const tokens = String(query || '').trim().split(/\s+/).map(normMatSearch).filter(Boolean);
      const matched = tokens.length ? list.filter(opt => tokens.every(t => opt.search.includes(t))) : list;
      listBox.replaceChildren();
      rendered = [];
      activeIdx = -1;
      if (!tokens.length) {
        const emptyBtn = element('button', 'mat-picker-opt' + (!currentVal ? ' is-selected' : ''));
        emptyBtn.type = 'button';
        emptyBtn.setAttribute('role', 'option');
        emptyBtn.textContent = '（留空）';
        emptyBtn.onclick = () => { onSelect(''); closeMatPanel(); trigger.focus(); };
        listBox.append(emptyBtn);
        rendered.push(emptyBtn);
      }
      for (const opt of matched) {
        const btn = element('button', 'mat-picker-opt' + (opt.code === currentVal ? ' is-selected' : ''));
        btn.type = 'button';
        btn.setAttribute('role', 'option');
        btn.append(element('span', 'mat-picker-code', opt.code), element('span', '', opt.ja));
        if (opt.zh) btn.append(element('span', 'mat-picker-zh', '（' + opt.zh + '）'));
        btn.onclick = () => { onSelect(opt.code); closeMatPanel(); trigger.focus(); };
        listBox.append(btn);
        rendered.push(btn);
      }
      if (!rendered.length) {
        listBox.append(element('div', 'mat-picker-empty', '未找到匹配材质'));
      } else {
        const selIdx = rendered.findIndex(b => b.classList.contains('is-selected'));
        highlight(selIdx >= 0 ? selIdx : 0);
      }
    }
    renderOptions('');
    search.oninput = () => renderOptions(search.value);
    search.onkeydown = event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); highlight(activeIdx + 1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); highlight(activeIdx - 1); }
      else if (event.key === 'Enter') { event.preventDefault(); rendered[activeIdx]?.click(); }
      else if (event.key === 'Escape') { event.preventDefault(); closeMatPanel(); trigger.focus(); }
    };
    const onDocDown = event => { if (!panel.contains(event.target) && !trigger.contains(event.target)) closeMatPanel(); };
    const onScroll = event => { if (!panel.contains(event.target)) closeMatPanel(); };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', closeMatPanel);
    activeMatPanel = {
      trigger,
      cleanup() {
        document.removeEventListener('mousedown', onDocDown);
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', closeMatPanel);
        panel.remove();
      },
    };
    search.focus();
  }
  async function action(task) {
    if (working) return;
    busy(true);
    try { await task(); } catch (error) { message(error.message, true); }
    finally { busy(false); }
  }
  function setFiles(files) {
    const combined = [...selectedFiles, ...files];
    selectedFiles = combined.filter((file, i) => combined.findIndex(other => other.name === file.name && other.size === file.size && other.lastModified === file.lastModified) === i);
    $('selected-files').replaceChildren();
    selectedFiles.forEach((file, index) => {
      const chip = element('span', 'file-chip', file.name + ' · ' + (file.size / 1024).toFixed(0) + ' KB');
      const remove = element('button', '', '×');
      remove.type = 'button'; remove.setAttribute('aria-label', '移除 ' + file.name);
      remove.onclick = () => { selectedFiles.splice(index, 1); setFiles([]); };
      chip.append(remove); $('selected-files').append(chip);
    });
    busy(working);
  }
  function badge(status) {
    return element('span','status' + (readyStatuses.has(status) || status === 'READY' ? ' good' : status === 'CONFLICT' ? ' conflict' : ''),statuses[status] || status);
  }
  function setFilter(next) {
    filter = next;
    document.querySelectorAll('[data-filter]').forEach(button => button.classList.toggle('selected',button.dataset.filter === filter));
  }
  function matches(item, editedValue) {
    return filter === 'all' || (filter === 'pending' && (editedValue !== undefined || !readyStatuses.has(item.status))) ||
      (filter === 'conflict' && item.status === 'CONFLICT') || (filter === 'missing' && !(editedValue ?? displayValue(item)));
  }
  function renderFields() {
    closeMatPanel();
    const current = record();
    const edits = current.edits ??= {};
    $('fields').replaceChildren();
    for (const key of settings.columns) {
      const item = current.fields[key];
      if (!matches(item, edits[key])) continue;
      const row = element('tr');
      if (key === '単価') row.classList.add('price-row');
      if (key === 'マージン') row.classList.add('margin-row');
      if (key.startsWith('インナーサイズ')) row.classList.add('inner-size');
      if (key === 'インナー重量(Kg)') row.classList.add('inner-weight');
      if (key.startsWith('カートンサイズ')) row.classList.add('carton-size');
      if (key === 'NET(Kg)') row.classList.add('net-weight');
      const hasDimAlert = item.status !== 'MANUAL_CONFIRMED' && item.warnings.includes('DIMENSION_OVER_1M');
      if (hasDimAlert) row.classList.add('dimension-alert');
      const name = element('td','field-name');
      const savedBadge = badge(item.status);
      const editedBadge = badge('EDITED');
      function showEditStatus() {
        savedBadge.hidden = Object.hasOwn(edits,key);
        editedBadge.hidden = !savedBadge.hidden;
      }
      name.append(element('strong','',key + (item.required ? ' *' : '')),savedBadge,editedBadge);
      const valueCell = element('td','value-cell');
      const raw = displayValue(item);
      let input;
      let initialValue = raw;
      const options = key === '工場' ? current.factory_options : settings.dropdowns[key];
      const isMaterialPicker = key.includes('材質') && Array.isArray(settings.material_options) && settings.material_options.length > 0;
      if (isMaterialPicker) {
        materialList();
        let currentValue = edits[key] ?? initialValue;
        const trigger = element('button', 'mat-picker-trigger field-value');
        trigger.type = 'button';
        trigger.dataset.key = key;
        trigger.setAttribute('aria-label', key + ' 选择材质');
        const textSpan = element('span', 'mat-picker-text');
        const caret = element('span', 'mat-picker-caret', '▾');
        trigger.append(textSpan, caret);
        function syncMatTrigger() {
          const opt = settings._matByCode?.[currentValue];
          textSpan.textContent = opt ? opt.label : (currentValue || '（留空）');
          trigger.classList.toggle('is-empty', !currentValue);
        }
        syncMatTrigger();
        showEditStatus();
        trigger.disabled = !editable(key);
        trigger.title = '点击展开可检索材质列表（支持编号、日文、中文及模糊拼写）';
        trigger.onclick = () => {
          if (trigger.disabled) return;
          openMatPanel(trigger, currentValue, nextCode => {
            currentValue = nextCode;
            syncMatTrigger();
            if (currentValue === initialValue) delete edits[key];
            else edits[key] = currentValue;
            showEditStatus();
          });
        };
        valueCell.append(trigger);
        input = { value: currentValue };
      } else {
      if (options) {
        input = element('select');
        input.append(new Option(key === '工場' ? '请选择工厂' : '（留空）',''));
        for (const [code, label] of Object.entries(options)) input.append(new Option(code + ' · ' + label,code));
        if (item.value && !Object.hasOwn(options,item.value)) input.append(new Option(item.value,item.value));
      } else if (key === '詳細コメント１' || key === 'アソート情報' || /[\r\n]/.test(raw)) {
        input = element('textarea'); input.rows = /[\r\n]/.test(edits[key] ?? raw) ? 2 : 1;
      } else { input = element('input'); input.type = key === '販売開始予定日' ? 'date' : 'text'; }
      if (key !== '仕入先') input.classList.add('field-value');
      input.dataset.key = key;
      input.value = raw;
      if (input.type === 'date' && raw && !input.value) {
        input.type = 'text';
        input.value = raw;
      }
      // Compare against the rendered baseline, including browser newline normalization.
      initialValue = input.value;
      input.value = edits[key] ?? initialValue;
      showEditStatus();
      input.disabled = !editable(key); input.setAttribute('aria-label',key + ' 拟填值');
      if (item.target_unit) input.setAttribute('title','标准单位：' + item.target_unit + '；只填写数字');
      valueCell.append(input);
      if (key.includes('材質')) input.title = '每栏填写一个材质名称或 MAT_CD';
      }
      const sourceCell = element('td','source-cell');
      const first = item.sources[0];
      const labelText = (() => {
        if (key === '単価') {
          const match = first?.formula && first.formula.match(/=\s*(.+)$/);
          if (match) return '単価=' + match[1].replace(/\s*\+\s*/g, '+').trim();
          const parts = (item.sources || []).slice(0, 3).map(s => (s?.raw_value ?? '').trim());
          if (parts.length && parts.some(Boolean)) return '単価=' + parts.map(v => v || '空').join('+');
          return '—';
        }
        if (key.includes('材質') && first?.raw_value) return first.raw_value;
        return options?.[input.value] || item.review_value || first?.raw_value || '—';
      })();
      const label = element('strong','review-label',labelText);
      sourceCell.append(label);
      const details = element('details'); details.append(element('summary','','查看来源'));
      for (const source of item.sources) {
        const evidence = element('div','source-evidence');
        evidence.append(element('div','',source.file_name + ' · ' + source.sheet + '!' + source.cell),element('div','','原值：' + (source.raw_value || '（空）') + ' · 单位：' + (source.raw_unit || '未标注')),element('div','',source.formula || 'identity'),element('code','','SHA-256 ' + source.sha256));
        if (source.source_formula) evidence.append(element('div','','原公式：' + source.source_formula));
        for (const unit of source.unit_sources || []) evidence.append(element('div','','单位证据：' + unit.sheet + '!' + unit.cell + ' = ' + unit.raw_value));
        details.append(evidence);
      }
      if (first) sourceCell.append(details);
      if (item.status !== 'MANUAL_CONFIRMED') for (const warning of item.warnings) sourceCell.append(element('div', warning === 'DIMENSION_OVER_1M' ? 'value-note alert-warn' : 'value-note', warnings[warning] || warning));
      if (!isMaterialPicker) {
        input.oninput = () => {
          autoResizeTextarea(input);
          if (!editable(key)) return;
          if (input.value === initialValue) delete edits[key];
          else edits[key] = input.value;
          showEditStatus();
        };
        input.onchange = () => {
          if (options) label.textContent = options[input.value] || '—';
          input.oninput();
        };
      }
      row.append(name,valueCell,sourceCell); $('fields').append(row);
      if (!isMaterialPicker) autoResizeTextarea(input);
    }
    if (!$('fields').children.length) { const row = element('tr'); const cell = element('td','placeholder','没有符合此筛选的字段'); cell.colSpan = 3; row.append(cell); $('fields').append(row); }
  }
  function updateProductPhoto(current) {
    const btn = $('product-photo-btn');
    const img = $('product-photo-img');
    if (!btn || !img) return;
    const jan = String(current?.jan || '').trim();
    let url = '';
    if (jan && settings?.photo_base_url) url = settings.photo_base_url.replace(/\/+$/, '') + '/' + encodeURIComponent(jan) + '.jpg';
    else if (jan && settings?.photo_mode === 'local') url = api + '/photos/' + encodeURIComponent(jan);
    if (!url) { btn.hidden = true; img.removeAttribute('src'); return; }
    btn.hidden = true;
    img.onload = () => { if (record()?.jan === jan) { btn.hidden = false; syncStickyOffset(); } };
    img.onerror = () => { btn.hidden = true; };
    img.src = url;
    btn.onclick = () => {
      const dialog = $('photo-lightbox');
      const fullImg = $('photo-lightbox-img');
      const titleEl = $('photo-lightbox-title');
      if (!dialog || !fullImg) return;
      if (titleEl) titleEl.textContent = jan + (current.fields?.['商品名称']?.value ? ' · ' + current.fields['商品名称'].value : '');
      fullImg.src = url;
      dialog.onclick = ev => { if (ev.target === dialog) dialog.close(); };
      const closeBtn = $('photo-lightbox-close');
      if (closeBtn) closeBtn.onclick = () => dialog.close();
      if (typeof dialog.showModal === 'function') dialog.showModal();
    };
  }
  function render() {
    $('empty').hidden = Boolean(batch); $('review').hidden = !batch;
    if (!batch) return;
    const current = record();
    $('batch-number').textContent = batch.records.length + ' 个商品';
    $('product-title').textContent = current.fields['商品名称'].value || '待补充商品名称';
    updateProductPhoto(current);
    batch.status = batch.records.every(r => r.ready) ? 'READY' : 'REVIEW_REQUIRED';
    const status = badge(batch.status); $('batch-status').className = status.className; $('batch-status').textContent = status.textContent;
    $('record').replaceChildren(...batch.records.map(r => new Option(r.jan + (r.ready ? ' · 已就绪' : ' · 待核对'),r.jan)));
    $('record').value = activeJan;
    $('ready-count').textContent = Object.values(current.fields).filter(f => readyStatuses.has(f.status)).length;
    $('pending-count').textContent = current.pending_fields.length;
    $('conflict-count').textContent = Object.values(current.fields).filter(f => f.status === 'CONFLICT').length;
    $('source-files').replaceChildren();
    for (const file of batch.files.filter(f => f.jan === activeJan)) {
      const box = element('div','source-file');
      box.append(element('strong','','检品报告 · ' + file.file_name),element('div','',file.template_version),element('code','','SHA-256 ' + file.sha256)); $('source-files').append(box);
    }
    $('record-errors').hidden = !current.errors.length; $('record-errors').textContent = current.errors.map(e => e.message).join('；');
    const dimAlerts = settings.columns
      .map(key => current.fields[key])
      .filter(f => f && f.status !== 'MANUAL_CONFIRMED' && f.warnings.includes('DIMENSION_OVER_1M'))
      .map(f => `${f.field_key}（${f.value}${f.target_unit || ''}）`);
    const warnBox = $('record-warnings');
    if (warnBox) {
      warnBox.hidden = !dimAlerts.length;
      warnBox.textContent = dimAlerts.length
        ? '⚠ 尺寸异常警示：以下字段超过 1m（100cm）：' + dimAlerts.join('、') + '。请再次确认检品报告是否输入有误！'
        : '';
    }
    renderFields(); busy(working);
    syncStickyOffset();
  }
  function autoResizeTextarea(el) {
    if (!el || el.tagName !== 'TEXTAREA') return;
    el.style.height = 'auto';
    el.style.height = Math.max(27, el.scrollHeight + 2) + 'px';
  }
  function syncStickyOffset() {
    const header = document.querySelector('.review-header');
    if (header) document.documentElement.style.setProperty('--sticky-header-h', header.offsetHeight + 'px');
    for (const ta of $('fields').querySelectorAll('textarea')) autoResizeTextarea(ta);
  }
  window.addEventListener('resize', syncStickyOffset);
  function workingCopy(item) {
    return {supplier_code:item.supplier_code,all_materials:item.all_materials || [],fields:Object.fromEntries(Object.entries(item.fields).map(([key,field]) => [key,{value:field.value,status:field.status,manual_confirmed:field.history.some(h => h.action === 'MANUAL_CONFIRMED'),source_raw:field.sources?.[0]?.raw_value || ''}]))};
  }
  function updateRecord(updated, current = record()) {
    for (const [key,item] of Object.entries(updated.fields)) {
      const original = current.fields[key];
      const sources = original.sources;
      const regenerated = item.history.some(h => ['DERIVED_CANDIDATE','NAME_CHANGED_REVIEW_REQUIRED'].includes(h.action));
      const baseWarnings = original.warnings.filter(w => w !== 'DIMENSION_OVER_1M');
      const previousWarnings = regenerated ? baseWarnings.filter(w => !['READING_REVIEW_REQUIRED','ALPHANUMERIC_READING_REVIEW','READING_UNRESOLVED','NAME_CHANGED_READING_REVIEW'].includes(w)) : baseWarnings;
      const warnings = [...new Set([...previousWarnings,...item.warnings])];
      Object.assign(original,item,{sources,warnings});
    }
    for (const key of ['ready','status','errors','pending_fields','factory_options','all_materials']) if (updated[key] !== undefined) current[key] = updated[key];
  }
  async function applyEdits(current) {
    const changes = current.edits;
    if (!changes || !Object.keys(changes).length) return;
    try {
      const updated = await (await request('/records/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...workingCopy(current),changes})})).json();
      updateRecord(updated,current);
      current.edits = {};
    } catch (error) {
      activeJan = current.jan;
      setFilter('all');
      throw new Error(current.jan + ' · ' + error.message);
    }
  }
  function exportBaseName() {
    if (batch.records.length === 1) {
      const item = batch.records[0];
      const source = batch.files.find(file => file.jan === item.jan)?.file_name || '';
      const sourcePrefix = source.split('【')[0].trim();
      const management = item.management_number || (source.includes('【') ? sourcePrefix : '');
      const product = item.fields['商品名称'].value;
      const filename = management + '【新商品登録資料】' + item.jan + product;
      return filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').trim().slice(0, 180);
    }
    return '複数商品【新商品登録資料】';
  }
  function collectExportIssues(records) {
    const issues = [];
    for (const current of records) {
      const alerts = [];
      for (const err of current.errors || []) {
        if (err?.message) alerts.push(err.message);
      }
      const missing = [];
      for (const key of settings.columns) {
        const item = current.fields[key];
        if (!item) continue;
        if (item.status !== 'MANUAL_CONFIRMED' && item.warnings.includes('DIMENSION_OVER_1M')) {
          alerts.push(`${key}（${item.value}${item.target_unit || ''}，超过1m）`);
        }
        if (item.status === 'CONFLICT') {
          alerts.push(`${key}（来源冲突）`);
        }
        const val = String(displayValue(item) ?? '').trim();
        if (!val) missing.push(key);
      }
      if (alerts.length || missing.length) {
        issues.push({
          jan: current.jan,
          name: current.fields['商品名称']?.value || '',
          alerts: [...new Set(alerts)],
          missing,
        });
      }
    }
    return issues;
  }
  function confirmExportWithIssues(issues) {
    const dialog = $('export-confirm-dialog');
    if (!dialog || typeof dialog.showModal !== 'function') {
      const text = issues.map(item => {
        const lines = [item.jan + (item.name ? '（' + item.name + '）' : '')];
        if (item.alerts.length) lines.push('错误/警示：' + item.alerts.join('；'));
        if (item.missing.length) lines.push(`未填写（${item.missing.length}项）：` + item.missing.join('、'));
        return lines.join('\n');
      }).join('\n\n');
      return Promise.resolve(window.confirm('检测到以下错误或未填写项，是否仍然继续导出？\n\n' + text));
    }
    const body = $('export-confirm-body');
    body.replaceChildren();
    for (const item of issues) {
      const box = element('div', 'confirm-record');
      box.append(element('div', 'confirm-record-title', item.jan + (item.name ? ' · ' + item.name : '')));
      if (item.alerts.length) {
        box.append(element('div', 'confirm-issue-err', '错误 / 警示：' + item.alerts.join('；')));
      }
      if (item.missing.length) {
        box.append(element('div', 'confirm-issue-miss', `未填写（${item.missing.length}项）：` + item.missing.join('、')));
      }
      body.append(box);
    }
    return new Promise(resolve => {
      const yesBtn = $('export-confirm-yes');
      const noBtn = $('export-confirm-no');
      const finish = answer => {
        yesBtn.onclick = null;
        noBtn.onclick = null;
        dialog.oncancel = null;
        if (dialog.open) dialog.close();
        resolve(answer);
      };
      yesBtn.onclick = () => finish(true);
      noBtn.onclick = () => finish(false);
      dialog.oncancel = event => { event.preventDefault(); finish(false); };
      dialog.showModal();
    });
  }
  async function downloadZip() {
    try {
      for (const current of batch.records) await applyEdits(current);
    } finally {
      render();
    }
    const issues = collectExportIssues(batch.records);
    if (issues.length) {
      const confirmed = await confirmExportWithIssues(issues);
      if (!confirmed) {
        message('已取消导出，可补充或修正后再试。');
        return;
      }
    }
    const baseName = exportBaseName();
    const response = await request('/export.zip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({records:batch.records.map(workingCopy),filename:baseName,force:true})});
    const blob = await response.blob();
    if (embedMode) {
      const zipBytes = await blob.arrayBuffer();
      const first = batch.records[0];
      postToParent({
        type: 'scm-reg:confirmed',
        requestId: embedRequestId,
        filename: baseName + '.zip',
        zipBytes,
        jan: first?.jan || '',
        managementNumber: first?.management_number || '',
        productName: first?.fields?.['商品名称']?.value || '',
      }, [zipBytes]);
      message('已生成登录资料压缩包并回传，正在自动上传…');
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.href = url;
    link.download = baseName + '.zip';
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url),1000);
    message('登录资料压缩包（Excel + CSV）已下载。');
  }
  $('files').onchange = event => { setFiles([...event.target.files]); event.target.value = ''; };
  const zone = $('dropzone');
  zone.onkeydown = event => { if (['Enter',' '].includes(event.key)) { event.preventDefault(); $('files').click(); } };
  zone.ondragover = event => { event.preventDefault(); zone.classList.add('dragging'); };
  zone.ondragleave = () => zone.classList.remove('dragging');
  zone.ondrop = event => { event.preventDefault(); zone.classList.remove('dragging'); if (!working && permitted('file.import')) setFiles([...event.dataTransfer.files]); };
  function startPreviewCountdown(files) {
    stopPreviewCountdown();
    const totalMb = files.reduce((n, f) => n + f.size, 0) / (1024 * 1024);
    let remaining = Math.max(6, Math.min(45, files.length * 5 + Math.ceil(totalMb * 2)));
    const tick = () => {
      if (remaining > 0) {
        $('preview').textContent = `生成中 (${remaining}s)`;
        message(`正在生成预览（共 ${files.length} 份文件），预计剩余 ${remaining} 秒…`);
        remaining -= 1;
      } else {
        $('preview').textContent = '生成中 (即将完成…)';
        message(`正在生成预览（共 ${files.length} 份文件），即将完成…`);
      }
    };
    tick();
    previewTimer = setInterval(tick, 1000);
  }
  function stopPreviewCountdown() {
    if (previewTimer) {
      clearInterval(previewTimer);
      previewTimer = null;
    }
  }
  $('preview').onclick = () => action(async () => {
    const mb = 1024 * 1024;
    if (selectedFiles.length > settings.max_files || selectedFiles.some(file =>
      !file.name.toLowerCase().endsWith('.xlsx') || file.size > settings.max_file_mb * mb
    ) || selectedFiles.reduce((size, file) => size + file.size, 0) > settings.max_total_mb * mb) {
      throw new Error('请上传最多 20 份 .xlsx，单份最多 5 MB，合计最多 60 MB。');
    }
    const groups = [];
    let group = [];
    let size = 0;
    for (const file of selectedFiles) {
      if (size + file.size > settings.max_request_mb * mb && group.length) {
        groups.push(group);
        group = [];
        size = 0;
      }
      group.push(file);
      size += file.size;
    }
    if (group.length) groups.push(group);
    const previews = [];
    const records = [];
    const jans = new Set();
    startPreviewCountdown(selectedFiles);
    try {
      for (const files of groups) {
        const data = new FormData();
        files.forEach(file => data.append('files', file));
        const preview = await (await request('/imports/preview', {method:'POST', body:data})).json();
        previews.push(...preview.files);
        for (const item of preview.records) {
          if (jans.has(item.jan)) throw new Error('同一批有重复的 JAN ' + item.jan + '，请分开上传。');
          jans.add(item.jan);
          records.push(item);
        }
      }
    } finally {
      stopPreviewCountdown();
    }
    batch = {files: previews, records};
    activeJan = records[0].jan;
    setFilter('all');
    selectedFiles = []; setFiles([]);
    render(); message('');
  });
  $('record').onchange = () => { activeJan = $('record').value; render(); };
  document.querySelectorAll('[data-filter]').forEach(button => button.onclick = () => { if (working) return; setFilter(button.dataset.filter); renderFields(); });
  $('normalize-names').onclick = () => action(async () => {
    const current = record();
    try {
      await applyEdits(current);
      const updated = await (await request('/records/normalize-names',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(workingCopy(current))})).json();
      updateRecord(updated,current);
    } finally {
      render();
    }
    message('已根据商品名自动生成读音并统一英文半角，可核对或修改。');
  });
  $('export-zip').onclick = () => action(downloadZip);
  async function enter(code) {
    if (!api) throw new Error('云端接口尚未配置。');
    accessCode = code.trim();
    try { settings = await (await request('/settings')).json(); }
    catch (error) { accessCode = ''; throw error; }
    $('pilot-code').value = '';
    $('pilot-login').hidden = true;
    $('pilot-upload').hidden = embedMode;
    $('pilot-workspace').hidden = false;
    message('');
    if (embedMode) {
      document.body.classList.add('embed-mode');
      $('export-zip').textContent = '确认无误 · 一并上传';
      if ($('embed-cancel')) $('embed-cancel').hidden = false;
      postToParent({ type: 'scm-reg:ready' });
    }
  }
  if ($('embed-cancel')) {
    $('embed-cancel').onclick = () => {
      postToParent({ type: 'scm-reg:cancel', requestId: embedRequestId });
    };
  }
  if (embedMode) {
    window.addEventListener('message', event => {
      if (!allowedParentOrigin(event.origin)) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      embedParentOrigin = event.origin;
      if (msg.type === 'scm-reg:load' && msg.fileBytes) {
        embedRequestId = String(msg.requestId || '');
        embedExpectedJan = String(msg.expectedJan || '').trim();
        const fileName = String(msg.fileName || 'inspection.xlsx');
        const file = new File([msg.fileBytes], fileName, {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        action(async () => {
          const data = new FormData();
          data.append('files', file);
          startPreviewCountdown([file]);
          try {
            const preview = await (await request('/imports/preview', { method: 'POST', body: data })).json();
            batch = { files: preview.files, records: preview.records };
            activeJan = preview.records[0].jan;
            if (embedExpectedJan && activeJan && activeJan !== embedExpectedJan) {
              preview.records[0].errors.unshift({
                code: 'JAN_MISMATCH_WITH_PRODUCT',
                field: '商品コード',
                message: `检品报告 JAN（${activeJan}）与当前商品 JAN（${embedExpectedJan}）不一致，请确认是否传错文件`,
              });
            }
            setFilter('all');
            render();
            message('');
            postToParent({ type: 'scm-reg:loaded', requestId: embedRequestId, jan: activeJan });
          } catch (error) {
            postToParent({ type: 'scm-reg:error', requestId: embedRequestId, message: error.message });
            throw error;
          } finally {
            stopPreviewCountdown();
          }
        });
      }
    });
  }
  $('pilot-login').onsubmit = event => {
    event.preventDefault();
    action(() => enter($('pilot-code').value));
  };
  busy(false);
  if (document.body.dataset.linkMode === 'true') {
    const hashAccess = new URLSearchParams(location.hash.slice(1)).get('access');
    const access = hashAccess || (() => { try { return sessionStorage.getItem('scm_reg_access') || ''; } catch { return ''; } })();
    if (access) {
      try { sessionStorage.setItem('scm_reg_access', access); } catch {}
      message('正在连接服务…');
      action(() => enter(access));
    } else {
      message('请使用完整访问链接打开此页。', true);
    }
  }
})();
