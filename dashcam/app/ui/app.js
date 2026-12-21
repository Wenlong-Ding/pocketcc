(function () {
  'use strict';

  const GB = 1024 * 1024 * 1024;
  const MB = 1024 * 1024;
  const KB = 1024;
  const ICON = 'assets/icon.png';
  const TAURI = window.__TAURI__ || null;
  const invoke = TAURI && TAURI.core ? TAURI.core.invoke : null;
  const listen = TAURI && TAURI.event ? TAURI.event.listen : null;

  const PATHS = {
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.2" fill="currentColor" stroke="none"/>',
    play: '<path d="M8.2 5.6v12.8L19 12z" fill="currentColor" stroke="none"/>',
    restart: '<path d="M20 11a8 8 0 1 0-2.35 5.65"/><path d="M20 4.5V11h-6.5"/>',
    folder:
      '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h4.2l2 2.2h7.4A2.2 2.2 0 0 1 21 9.4v7.4a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8z"/>',
    sliders:
      '<path d="M4 7h8.5M17.5 7H20M4 17h2.5M11.5 17H20"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
    events:
      '<path d="M5 6.5h14M5 12h14M5 17.5h9"/><circle cx="3" cy="6.5" r=".9" fill="currentColor" stroke="none"/><circle cx="3" cy="12" r=".9" fill="currentColor" stroke="none"/><circle cx="3" cy="17.5" r=".9" fill="currentColor" stroke="none"/>',
    power: '<path d="M12 3.5v8.2"/><path d="M7.2 6.6a7.6 7.6 0 1 0 9.6 0"/>',
    back: '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
    close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    hide: '<path d="M12 4.5v9.5"/><path d="M8.2 10.4 12 14.2l3.8-3.8"/><path d="M5 17.2v1.3A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-1.3"/>',
    warning: '<path d="M12 4.2 21 19.8H3z"/><path d="M12 10v4.2M12 16.9h.01"/>',
    alert: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.8v4.8M12 15.9h.01"/>',
    check: '<path d="M5 12.6l4.6 4.6L19 7.2"/>',
    disk: '<rect x="4" y="5" width="16" height="14" rx="2.4"/><path d="M4 14.2h16"/><circle cx="8" cy="17" r=".9" fill="currentColor" stroke="none"/><path d="M14.5 9.2h2.5"/>',
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const pop = $('#pop');
  const toastLayer = $('#toastLayer');

  function icon(name) {
    return (
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (PATHS[name] || '') +
      '</svg>'
    );
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  }
  function pad(n) {
    return String(n).padStart(2, '0');
  }
  function fmtNum(n) {
    return Number(n || 0).toLocaleString('en-US');
  }
  function fmtSize(bytes) {
    const b = Number(bytes) || 0;
    if (b <= 0) return '0 B';
    if (b >= GB) return (b / GB).toFixed(1) + ' GB';
    if (b >= MB) return (b / MB).toFixed(1) + ' MB';
    if (b >= KB) return Math.round(b / KB) + ' KB';
    return Math.round(b) + ' B';
  }
  function fmtDisk(bytes) {
    const b = Number(bytes) || 0;
    if (b <= 0) return '0 B';
    if (b >= 0.1 * GB) return (b / GB).toFixed(1) + ' GB';
    return fmtSize(b);
  }
  function fmtUptime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600),
      m = Math.floor((total % 3600) / 60),
      s = total % 60;
    return h + ':' + pad(m) + ':' + pad(s);
  }
  function fmtDur(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600),
      m = Math.floor((total % 3600) / 60),
      s = total % 60;
    if (h > 0) return h + ' 小时 ' + m + ' 分';
    if (m > 0) return m + ' 分 ' + s + ' 秒';
    return s + ' 秒';
  }
  function fmtClock(ts) {
    if (!ts) return '--:--';
    const d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function fmtTimeSec(ts) {
    const d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function relTime(ts, now) {
    if (!ts) return '等待';
    const s = Math.max(0, Math.floor(((now || Date.now()) - ts) / 1000));
    if (s < 2) return '刚刚';
    if (s < 60) return s + ' 秒前';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' 分钟前';
    const h = Math.floor(m / 60);
    return h + ' 小时前';
  }
  function metricLast(ts, now) {
    if (!ts) return { stale: true, text: '等待数据' };
    const s = Math.max(0, Math.floor((now - ts) / 1000));
    return { stale: s > 15, text: relTime(ts, now) };
  }
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  function zeroStats(s) {
    return {
      ingestBatches: (s && s.ingestBatches) || 0,
      ingestBytes: (s && s.ingestBytes) || 0,
      logBatches: (s && s.logBatches) || 0,
      logBytes: (s && s.logBytes) || 0,
      lastIngest: (s && s.lastIngest) || 0,
      lastLog: (s && s.lastLog) || 0,
    };
  }

  const state = {
    snapshot: null,
    view: 'main',
    dialog: null,
    pending: null,
    formPort: null,
    portError: '',
    formMaxSeg: null,
    maxSegError: '',
    autoStartOverride: undefined,
    autoReceiveOverride: undefined,
    mainSig: '',
    settingsSig: '',
    eventsSig: '',
    readyKey: undefined,
    inflight: 0,
    seq: 0,
    appliedSeq: 0,
    mutating: false,
    picking: false,
    settingBusy: false,
  };

  function snap() {
    return state.snapshot;
  }
  function serviceState() {
    if (state.pending) return state.pending;
    return snap() ? snap().service || 'stopped' : 'stopped';
  }
  function isBusy() {
    const s = serviceState();
    return s === 'starting' || s === 'restarting' || s === 'stopping';
  }
  function diskLow(s) {
    return s && Number(s.diskFreeBytes) < 2 * GB;
  }
  function autoStartCur() {
    if (state.autoStartOverride !== undefined) return state.autoStartOverride;
    return !!(snap() && snap().autoStart);
  }
  function autoReceiveCur() {
    if (state.autoReceiveOverride !== undefined) return state.autoReceiveOverride;
    return !!(snap() && snap().autoReceive);
  }
  function resetDrafts() {
    state.formPort = null;
    state.portError = '';
    state.formMaxSeg = null;
    state.maxSegError = '';
  }
  function latestSessions(s) {
    return (s && s.sessions) || [];
  }

  /* ── 渲染：面板内容 ─────────────────────────────────────────── */
  function pillInfo(svc, s) {
    switch (svc) {
      case 'running':
        return diskLow(s)
          ? { cls: 'warn', label: '运行中 · 需注意' }
          : { cls: 'ok', label: '运行中' };
      case 'stopped':
        return { cls: 'off', label: '已停止' };
      case 'failed':
        return { cls: 'bad', label: '启动失败' };
      case 'starting':
        return { cls: 'busy', label: '启动中' };
      case 'restarting':
        return { cls: 'busy', label: '重启中' };
      case 'stopping':
        return { cls: 'busy', label: '停止中' };
      default:
        return { cls: 'off', label: '已停止' };
    }
  }
  function busyText(svc) {
    if (svc === 'starting') return '正在启动接收服务';
    if (svc === 'restarting') return '正在重启接收服务';
    if (svc === 'stopping') return '正在定稿并停止服务';
    return '处理中';
  }
  function pillHtml(p) {
    return '<span class="pill ' + p.cls + '"><i></i>' + p.label + '</span>';
  }
  function hideButtonHtml() {
    return (
      '<button class="icon-btn header-close" type="button" data-action="hide-panel" aria-label="隐藏到托盘" title="隐藏到托盘（Esc）">' +
      icon('close') +
      '</button>'
    );
  }

  function updateBannerVisible(s) {
    const u = s && s.update;
    return !!(u && u.readyVersion && !u.dismissed);
  }
  function updateBannerHtml(u) {
    return (
      '<div class="alert update">' +
      icon('restart') +
      '<div class="alert-body"><strong>新版本 v' +
      esc(u.readyVersion) +
      ' 已就绪</strong>' +
      '<p>退出 Dashcam 时会自动完成更新。<button class="inline-link" type="button" data-action="apply-update">立即重启更新</button>' +
      '<button class="inline-link subtle" type="button" data-action="dismiss-update">稍后</button></p></div></div>'
    );
  }
  function diskAlertHtml(s) {
    const critical = Number(s.diskFreeBytes) < 0.2 * GB;
    return (
      '<div class="alert ' +
      (critical ? 'bad' : 'warn') +
      '">' +
      icon('warning') +
      '<div class="alert-body"><strong>数据目录所在磁盘空间不足</strong>' +
      '<p>剩余 <span data-live="disk-alert-free">' +
      fmtDisk(s.diskFreeBytes) +
      '</span>，继续写入可能失败。' +
      '<button class="inline-link" type="button" data-action="pick-dir">更换目录</button></p></div></div>'
    );
  }
  function failAlertHtml(s) {
    const err = s.lastError || '';
    const occupied = !err || err.indexOf('端口') >= 0;
    const text = occupied
      ? '端口 ' + s.port + ' 已被其他程序占用。关闭占用程序，或更换端口后重试。'
      : esc(err) + '。请检查数据目录与端口设置后重试。';
    return (
      '<div class="alert bad">' +
      icon('alert') +
      '<div class="alert-body"><strong>无法启动接收服务</strong><p>' +
      text +
      '</p></div></div>'
    );
  }
  function statusCardHtml(s, svc) {
    const ep =
      svc === 'running'
        ? '<button class="endpoint-btn" type="button" data-action="copy-port" title="复制端口">127.0.0.1:' +
          s.port +
          icon('copy') +
          '</button>'
        : '<span class="endpoint-off">127.0.0.1:' + s.port + '</span>';
    let cls = '';
    let right;
    let controls;
    if (svc === 'running') {
      const runStart = s.runStart || Date.now();
      right =
        '<span class="uptime" data-live="uptime">已运行 ' +
        fmtUptime(Date.now() - runStart) +
        '</span>';
      controls =
        '<button class="btn danger grow" type="button" data-action="stop">' +
        icon('stop') +
        '停止服务</button>' +
        '<button class="btn grow" type="button" data-action="restart">' +
        icon('restart') +
        '重启服务</button>';
    } else if (svc === 'stopped') {
      cls = 'off';
      right = '<span class="uptime">未在监听</span>';
      controls =
        '<button class="btn primary grow" type="button" data-action="start">' +
        icon('play') +
        '启动服务</button>' +
        '<button class="btn grow" type="button" data-action="open-dir">' +
        icon('folder') +
        '打开数据目录</button>';
    } else if (svc === 'failed') {
      cls = 'bad';
      right = '<span class="uptime">未在监听</span>';
      controls =
        '<button class="btn primary grow" type="button" data-action="retry">' +
        icon('restart') +
        '重试启动</button>' +
        '<button class="btn grow" type="button" data-action="go-port">' +
        icon('sliders') +
        '更改端口</button>';
    } else {
      cls = 'busy';
      right = '<span class="uptime">' + busyText(svc) + '</span>';
      controls = '<button class="btn grow" type="button" disabled>' + busyText(svc) + '…</button>';
    }
    return (
      '<section class="status-card ' +
      cls +
      '"><div class="stat-line">' +
      ep +
      right +
      '</div><div class="controls">' +
      controls +
      '</div></section>'
    );
  }
  function metricsHtml(s) {
    const now = Date.now();
    const st = zeroStats(s.stats);
    const mIn = metricLast(st.lastIngest, now);
    const mLg = metricLast(st.lastLog, now);
    const runStart = s.runStart || now;
    return (
      '<section class="section">' +
      '<div class="sec-head"><h3 class="sec-title">本次运行</h3><span class="sec-hint">自 ' +
      fmtClock(runStart) +
      ' 启动</span></div>' +
      '<div class="metrics">' +
      '<div class="metric">' +
      '<div class="metric-top"><span class="metric-label">报文</span><span class="metric-last ' +
      (mIn.stale ? 'stale' : '') +
      '" data-live="ingest-last"><i></i>' +
      mIn.text +
      '</span></div>' +
      '<div class="metric-value"><span data-live="ingest-batches">' +
      fmtNum(st.ingestBatches) +
      '</span><small>批</small></div>' +
      '<div class="metric-sub" data-live="ingest-size">' +
      fmtSize(st.ingestBytes) +
      '</div>' +
      '</div>' +
      '<div class="metric">' +
      '<div class="metric-top"><span class="metric-label">日志</span><span class="metric-last ' +
      (mLg.stale ? 'stale' : '') +
      '" data-live="log-last"><i></i>' +
      mLg.text +
      '</span></div>' +
      '<div class="metric-value"><span data-live="log-batches">' +
      fmtNum(st.logBatches) +
      '</span><small>批</small></div>' +
      '<div class="metric-sub" data-live="log-size">' +
      fmtSize(st.logBytes) +
      '</div>' +
      '</div>' +
      '</div>' +
      '</section>'
    );
  }
  function sessionsHtml(s) {
    const now = Date.now();
    const list = latestSessions(s);
    const n = list.length;
    let inner;
    if (!n) {
      inner =
        '<div class="empty-inline"><strong>当前没有录制会话</strong>在扩展开启「报文录制」后，这里会显示正在写入的会话。</div>';
    } else {
      inner =
        '<div class="sess-list">' +
        list
          .map((se, i) => {
            const title = se.note
              ? '<span>' + esc(se.note) + '</span><span class="sess-uid">' + esc(se.uid) + '</span>'
              : '<span class="sess-uid-main">' + esc(se.uid) + '</span>';
            return (
              '<div class="sess" data-sess="' +
              i +
              '">' +
              '<i class="sess-dot"></i>' +
              '<div class="sess-info"><div class="sess-title">' +
              title +
              '</div>' +
              '<div class="sess-meta" data-live="sess-meta-' +
              i +
              '">' +
              fmtNum(se.lines) +
              ' 行 · 已录 ' +
              fmtDur(now - se.start) +
              '</div></div>' +
              '<span class="sess-last" data-live="sess-last-' +
              i +
              '">' +
              relTime(se.lastSeen, now) +
              '</span>' +
              '</div>'
            );
          })
          .join('') +
        '</div>';
    }
    return (
      '<section class="section">' +
      '<div class="sec-head"><h3 class="sec-title">正在录制</h3>' +
      (n ? '<span class="badge">' + n + '</span>' : '') +
      '<span class="sec-hint">空闲 3 分钟自动定稿</span></div>' +
      inner +
      '</section>'
    );
  }
  function storageHtml(s) {
    const low = diskLow(s);
    return (
      '<div class="storage">' +
      icon('disk') +
      '<div class="storage-main">' +
      '<div class="storage-path" title="' +
      esc(s.outDir) +
      '">' +
      esc(s.outDir) +
      '</div>' +
      '<div class="storage-meta"><span data-live="store-used">占用 ' +
      fmtSize(s.storeUsedBytes) +
      '</span> · <b class="' +
      (low ? 'low' : '') +
      '" data-live="disk-free">可用 ' +
      fmtDisk(s.diskFreeBytes) +
      '</b></div>' +
      '</div>' +
      '<button class="open-btn" type="button" data-action="open-dir">打开</button>' +
      '</div>'
    );
  }
  function footerHtml() {
    const dis = isBusy() ? ' disabled' : '';
    return (
      '<div class="pop-foot">' +
      '<button class="foot-btn" type="button" data-action="go-settings"' +
      dis +
      '>' +
      icon('sliders') +
      '设置</button>' +
      '<button class="foot-btn" type="button" data-action="go-events"' +
      dis +
      '>' +
      icon('events') +
      '运行事件</button>' +
      '<button class="foot-btn" type="button" data-action="hide-panel"' +
      ' title="隐藏到托盘，服务继续运行">' +
      icon('hide') +
      '隐藏</button>' +
      '<button class="foot-btn quit" type="button" data-action="quit"' +
      dis +
      ' title="退出 Dashcam 并停止接收服务">' +
      icon('power') +
      '退出</button>' +
      '</div>'
    );
  }
  function mainHtml(s) {
    const svc = serviceState();
    const status = pillInfo(svc, s);
    const running = svc === 'running';
    const busy = isBusy();
    let html =
      '<div class="pop-scroll">' +
      '<header class="pop-head" data-tauri-drag-region="deep"><img class="pop-icon" src="' +
      ICON +
      '" alt="" draggable="false">' +
      '<div class="brand"><div class="brand-name">Dashcam</div><div class="brand-sub">本地接收服务</div></div>' +
      pillHtml(status) +
      hideButtonHtml() +
      '</header>';
    if (updateBannerVisible(s)) html += updateBannerHtml(s.update);
    if (running && diskLow(s)) html += diskAlertHtml(s);
    if (svc === 'failed') html += failAlertHtml(s);
    html += statusCardHtml(s, svc);
    if (running) {
      html += metricsHtml(s) + sessionsHtml(s);
    } else if (busy) {
      html +=
        '<div class="empty-box"><strong>' +
        busyText(svc) +
        '…</strong>' +
        (svc === 'stopping' ? '正在定稿活动会话并关闭本地监听。' : '服务马上就好。') +
        '</div>';
    } else if (svc === 'stopped') {
      html +=
        '<div class="empty-box"><strong>接收服务已停止</strong>启动后这里会显示本次接收的报文、日志和正在录制的会话。</div>';
    }
    html += storageHtml(s) + '</div>' + footerHtml();
    return html;
  }

  function channelLabel(ch) {
    return { release: '正式版', snapshot: '快照版', dev: '开发版' }[ch] || ch || '未知渠道';
  }
  function buildDesc(b) {
    if (!b) return '';
    const parts = [channelLabel(b.channel)];
    if (b.target) parts.push(b.target);
    if (b.identity && b.identity !== b.version) parts.push(b.identity);
    return parts.join(' · ');
  }
  function updateGroupInner(s) {
    const u = s.update || {};
    const b = s.build || {};
    const checking = u.phase === 'checking';
    const downloading = u.phase === 'downloading';
    const ready = u.phase === 'ready' && !!u.readyVersion;
    const busy = checking || downloading;
    let action;
    if (ready) {
      action =
        '<button class="btn primary" type="button" data-action="apply-update">重启更新</button>';
    } else {
      const disabled = busy || !u.updatesEnabled ? ' disabled' : '';
      const label = checking ? '检查中…' : downloading ? '下载中…' : '检查更新';
      action =
        '<button class="btn" type="button" data-action="check-update"' +
        disabled +
        '>' +
        label +
        '</button>';
    }
    let status;
    if (checking) {
      status = '<p class="hint">正在检查更新…</p>';
    } else if (downloading) {
      const total = Number(u.total) || 0;
      const done = Number(u.downloaded) || 0;
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      status =
        '<div class="update-progress"><div class="bar"><i style="width:' +
        pct +
        '%"></i></div>' +
        '<span>正在下载 v' +
        esc(u.latestVersion || '') +
        ' · ' +
        pct +
        '% · ' +
        fmtSize(done) +
        ' / ' +
        fmtSize(total) +
        '</span></div>';
    } else if (ready) {
      status =
        '<p class="hint">新版本 v' +
        esc(u.readyVersion) +
        ' 已下载就绪，退出 Dashcam 时自动应用。</p>';
    } else if (u.phase === 'uptodate') {
      status =
        '<p class="hint">已是最新版本' +
        (u.latestVersion ? '（v' + esc(u.latestVersion) + '）' : '') +
        (u.checkedAt ? ' · ' + fmtClock(u.checkedAt) + ' 检查' : '') +
        '</p>';
    } else if (u.phase === 'error') {
      status =
        '<p class="field-error">' +
        icon('alert') +
        '<span>' +
        esc(u.error || '检查更新失败') +
        '</span></p>';
    } else if (u.phase === 'unsupported') {
      status = '<p class="hint">' + esc(u.error || '当前构建未启用更新通道') + '</p>';
    } else {
      status = '<p class="hint">发现新版本后会自动下载并校验签名。</p>';
    }
    return (
      '<div class="set-group-title">版本与更新</div>' +
      '<div class="set-row"><div class="set-info"><div class="set-label">Dashcam v' +
      esc(b.version || '0.1.0') +
      '</div>' +
      '<div class="set-desc">' +
      esc(buildDesc(b)) +
      '</div></div>' +
      action +
      '</div>' +
      '<div class="set-row col update-status">' +
      status +
      '</div>'
    );
  }
  function updateGroupHtml(s) {
    return '<div class="set-group" id="update-group">' + updateGroupInner(s) + '</div>';
  }
  function settingsHtml(s) {
    const portVal = state.formPort !== null ? state.formPort : String(s.port);
    const segVal = state.formMaxSeg !== null ? state.formMaxSeg : String(s.logMaxSegMb);
    const autoStart = autoStartCur();
    const autoReceive = autoReceiveCur();
    const portMsg = state.portError
      ? '<p class="field-error">' + icon('alert') + '<span>' + esc(state.portError) + '</span></p>'
      : '<p class="hint">仅监听 127.0.0.1。需与扩展「系统设置 → 运行日志」里的接收端口一致。</p>';
    const segMsg = state.maxSegError
      ? '<p class="field-error">' +
        icon('alert') +
        '<span>' +
        esc(state.maxSegError) +
        '</span></p>'
      : '<p class="hint">单个日志文件超过上限后自动滚到下一段，默认 32 MB。</p>';
    const configPath = (s.paths && s.paths.configPath) || '';
    return (
      '<div class="pop-scroll">' +
      '<div class="sub-head" data-tauri-drag-region="deep"><button class="icon-btn" type="button" data-action="back" aria-label="返回">' +
      icon('back') +
      '</button>' +
      '<div class="sub-title"><h2>设置</h2><p>更改保存在本机，随绿色目录移动</p></div>' +
      hideButtonHtml() +
      '</div>' +
      '<div class="set-body">' +
      '<div class="set-group">' +
      '<div class="set-group-title">启动</div>' +
      '<div class="set-row"><div class="set-info"><div class="set-label">开机自动启动</div><div class="set-desc">登录系统后自动驻留托盘，不打开窗口</div></div>' +
      '<button class="switch ' +
      (autoStart ? 'on' : '') +
      '" type="button" role="switch" aria-checked="' +
      autoStart +
      '" aria-label="开机自动启动" data-action="toggle-auto-start"></button></div>' +
      '<div class="set-row"><div class="set-info"><div class="set-label">启动时自动开始接收</div><div class="set-desc">' +
      (autoReceive ? '托盘启动后立即监听端口' : '托盘启动后仅驻留，需手动启动服务') +
      '</div></div>' +
      '<button class="switch ' +
      (autoReceive ? 'on' : '') +
      '" type="button" role="switch" aria-checked="' +
      autoReceive +
      '" aria-label="启动时自动开始接收" data-action="toggle-auto-receive"></button></div>' +
      '</div>' +
      '<div class="set-group">' +
      '<div class="set-group-title">接收服务</div>' +
      '<div class="set-row col">' +
      '<label class="set-label" for="in-port">监听端口</label>' +
      '<div class="inline-field"><input id="in-port" type="text" inputmode="numeric" autocomplete="off" value="' +
      esc(portVal) +
      '" aria-invalid="' +
      (state.portError ? 'true' : 'false') +
      '"><button class="btn" type="button" data-action="apply-port">应用</button></div>' +
      portMsg +
      '</div>' +
      '<div class="set-row col">' +
      '<div class="set-label">数据目录</div>' +
      '<div class="path-field"><span title="' +
      esc(s.outDir) +
      '">' +
      esc(s.outDir) +
      '</span><button type="button" data-action="open-dir">打开</button></div>' +
      '<div class="hint-actions"><button class="link-btn" type="button" data-action="pick-dir">更改目录…</button><span class="hint">不迁移旧数据；重启服务后生效</span></div>' +
      '</div>' +
      '<div class="set-row col">' +
      '<label class="set-label" for="in-maxseg">日志单段上限</label>' +
      '<div class="inline-field"><input id="in-maxseg" type="text" inputmode="numeric" autocomplete="off" value="' +
      esc(segVal) +
      '" aria-invalid="' +
      (state.maxSegError ? 'true' : 'false') +
      '"><span class="unit">MB</span><button class="btn" type="button" data-action="apply-maxseg">应用</button></div>' +
      segMsg +
      '</div>' +
      '</div>' +
      updateGroupHtml(s) +
      '<p class="footnote">配置文件：<span class="path">' +
      esc(configPath) +
      '</span><br>服务仅在本机回环地址监听；无图形界面环境可用 pocketcc-dashcam-cli 管理同一份配置。</p>' +
      '</div>' +
      '</div>'
    );
  }
  function eventsHtml(s) {
    const list = s.events || [];
    const rows = list
      .map(
        (ev) =>
          '<div class="event ' +
          esc(ev.level) +
          '"><span class="event-time">' +
          fmtTimeSec(ev.ts) +
          '</span><i class="event-dot"></i><span class="event-msg">' +
          esc(ev.text) +
          '</span></div>',
      )
      .join('');
    return (
      '<div class="pop-scroll">' +
      '<div class="sub-head" data-tauri-drag-region="deep"><button class="icon-btn" type="button" data-action="back" aria-label="返回">' +
      icon('back') +
      '</button>' +
      '<div class="sub-title"><h2>运行事件</h2><p>仅保留本次运行最近 50 条</p></div>' +
      '<span class="count-chip">' +
      list.length +
      ' 条</span>' +
      hideButtonHtml() +
      '</div>' +
      (rows
        ? '<div class="events-list">' + rows + '</div>'
        : '<div class="empty-box"><strong>暂无运行事件</strong>启动、停止、定稿与异常会记录在这里。</div>') +
      '</div>'
    );
  }
  function dialogHtml() {
    const d = state.dialog;
    if (!d) return '';
    const toneCls = d.tone === 'danger' ? 'danger' : d.tone === 'primary' ? 'primary' : '';
    const btnCls = d.tone === 'danger' ? 'danger' : d.tone === 'primary' ? 'primary' : '';
    return (
      '<div class="dialog-layer"><div class="dialog-card" role="alertdialog" aria-label="' +
      esc(d.title) +
      '">' +
      '<div class="dialog-icon ' +
      toneCls +
      '">' +
      icon(d.icon || 'warning') +
      '</div>' +
      '<h3>' +
      esc(d.title) +
      '</h3><p>' +
      d.html +
      '</p>' +
      (d.note ? '<p class="dialog-note">' + esc(d.note) + '</p>' : '') +
      '<div class="dialog-actions"><button class="btn" type="button" data-action="dialog-cancel">' +
      esc(d.cancelLabel || '取消') +
      '</button>' +
      '<button class="btn ' +
      btnCls +
      '" type="button" data-action="dialog-confirm">' +
      esc(d.confirmLabel || '确认') +
      '</button></div>' +
      '</div></div>'
    );
  }

  function mainSig(s) {
    return JSON.stringify([
      s.service,
      s.lastError || '',
      s.port,
      s.runStart || 0,
      s.outDir || '',
      diskLow(s) ? 1 : 0,
      latestSessions(s).map((x) => [x.sessionId, x.uid, x.note || '']),
      s.update
        ? [
            s.update.phase === 'ready' ? 1 : 0,
            s.update.readyVersion || '',
            s.update.dismissed ? 1 : 0,
          ]
        : 0,
    ]);
  }
  function settingsSig(s) {
    return JSON.stringify([
      s.port,
      s.logMaxSegMb,
      s.autoStart,
      s.autoReceive,
      s.outDir || '',
      s.paths ? s.paths.configPath : '',
      s.paths ? (s.paths.green ? 1 : 0) : 0,
      s.build ? [s.build.version, s.build.channel, s.build.target, s.build.identity] : 0,
    ]);
  }
  function eventsSig(s) {
    return JSON.stringify((s.events || []).map((e) => [e.ts, e.level, e.text]));
  }
  function updateSigs(s) {
    state.mainSig = mainSig(s);
    state.settingsSig = settingsSig(s);
    state.eventsSig = eventsSig(s);
  }
  function renderPop() {
    const s = snap();
    if (!s) {
      pop.innerHTML =
        '<div class="empty-box" style="padding:60px 18px"><strong>正在加载 Dashcam…</strong>读取本机配置与运行状态</div>';
      return;
    }
    let inner;
    if (state.view === 'settings') inner = settingsHtml(s);
    else if (state.view === 'events') inner = eventsHtml(s);
    else inner = mainHtml(s);
    if (state.dialog) inner += dialogHtml();
    pop.innerHTML = inner;
    updateSigs(s);
  }
  function patchUpdateSection() {
    const s = snap();
    if (!s) return;
    const el = document.getElementById('update-group');
    if (el) el.innerHTML = updateGroupInner(s);
  }

  function refreshLiveDom() {
    const s = snap();
    if (!s || serviceState() !== 'running') return;
    const now = Date.now();
    const setTxt = (key, val) => {
      const el = pop.querySelector('[data-live="' + key + '"]');
      if (el) el.textContent = val;
    };
    const setMetric = (key, ts) => {
      const el = pop.querySelector('[data-live="' + key + '"]');
      if (!el) return;
      const m = metricLast(ts, now);
      el.classList.toggle('stale', m.stale);
      el.innerHTML = '<i></i>' + m.text;
    };
    if (s.runStart) setTxt('uptime', '已运行 ' + fmtUptime(now - s.runStart));
    const st = zeroStats(s.stats);
    setMetric('ingest-last', st.lastIngest);
    setMetric('log-last', st.lastLog);
    setTxt('ingest-batches', fmtNum(st.ingestBatches));
    setTxt('ingest-size', fmtSize(st.ingestBytes));
    setTxt('log-batches', fmtNum(st.logBatches));
    setTxt('log-size', fmtSize(st.logBytes));
    latestSessions(s).forEach((se, i) => {
      setTxt('sess-meta-' + i, fmtNum(se.lines) + ' 行 · 已录 ' + fmtDur(now - se.start));
      setTxt('sess-last-' + i, relTime(se.lastSeen, now));
    });
    setTxt('store-used', '占用 ' + fmtSize(s.storeUsedBytes));
    const df = pop.querySelector('[data-live="disk-free"]');
    if (df) {
      df.textContent = '可用 ' + fmtDisk(s.diskFreeBytes);
      df.classList.toggle('low', diskLow(s));
    }
    const af = pop.querySelector('[data-live="disk-alert-free"]');
    if (af) af.textContent = fmtDisk(s.diskFreeBytes);
  }

  /* ── Toast / 剪贴板 ─────────────────────────────────────────── */
  function toast(text, ms, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'warn' ? ' warn' : '');
    el.innerHTML = icon(kind === 'warn' ? 'alert' : 'check') + '<span>' + esc(text) + '</span>';
    toastLayer.appendChild(el);
    while (toastLayer.children.length > 2) toastLayer.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 220);
    }, ms || 2300);
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_e) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_e) {
      return false;
    }
  }
  async function copyPort() {
    if (!snap()) return;
    const p = String(snap().port);
    const ok = await copyText(p);
    toast(
      ok ? '已复制端口 ' + p : '当前环境无法访问剪贴板，端口为 ' + p,
      ok ? 2300 : 3200,
      ok ? '' : 'warn',
    );
  }

  /* ── 数据同步 ───────────────────────────────────────────────── */
  function applySnapshot(s) {
    const prev = state.snapshot;
    state.snapshot = s;
    const u = s.update || {};
    const key = u.readyIdentity || (u.readyVersion ? 'v' + u.readyVersion : '');
    if (state.readyKey === undefined) {
      state.readyKey = key;
    } else if (key && key !== state.readyKey) {
      if (!u.dismissed) toast('新版本 v' + u.readyVersion + ' 已就绪', 2800);
      state.readyKey = key;
    } else if (!key) {
      state.readyKey = '';
    }
    if (!prev) {
      renderPop();
      return;
    }
    if (state.dialog) return;
    if (state.view === 'main') {
      if (mainSig(s) !== state.mainSig) renderPop();
      else refreshLiveDom();
    } else if (state.view === 'settings') {
      if (settingsSig(s) !== state.settingsSig) renderPop();
      else patchUpdateSection();
    } else if (state.view === 'events') {
      if (eventsSig(s) !== state.eventsSig) renderPop();
    }
  }
  async function refresh(force) {
    if (!invoke) return null;
    if (!force && state.inflight > 0) return state.snapshot;
    const seq = ++state.seq;
    state.inflight++;
    try {
      const s = await invoke('get_snapshot');
      if (seq >= state.appliedSeq) {
        state.appliedSeq = seq;
        applySnapshot(s);
      }
      return s;
    } catch (e) {
      console.error('[dashcam] 获取状态失败', e);
      return state.snapshot;
    } finally {
      state.inflight--;
    }
  }

  /* ── 服务控制流程 ───────────────────────────────────────────── */
  async function startService(opts) {
    opts = opts || {};
    if (isBusy()) return false;
    state.mutating = true;
    state.pending = 'starting';
    state.dialog = null;
    state.view = 'main';
    resetDrafts();
    renderPop();
    let ok = true,
      err = '';
    try {
      await sleep(120);
      try {
        await invoke('start_service');
      } catch (e) {
        ok = false;
        err = String(e);
      }
      state.pending = null;
      await refresh(true);
      if (!state.dialog) renderPop();
    } finally {
      state.pending = null;
      state.mutating = false;
    }
    if (ok) {
      if (opts.toastText) toast(opts.toastText);
    } else if (!opts.quietError) {
      toast('启动失败：' + err, 3200, 'warn');
    }
    return ok;
  }
  async function stopService(opts) {
    opts = opts || {};
    if (isBusy()) return false;
    state.mutating = true;
    state.pending = 'stopping';
    state.dialog = null;
    state.view = 'main';
    resetDrafts();
    renderPop();
    let ok = true,
      err = '',
      n = 0;
    try {
      await sleep(100);
      try {
        n = await invoke('stop_service');
      } catch (e) {
        ok = false;
        err = String(e);
      }
      state.pending = null;
      await refresh(true);
      if (!state.dialog) renderPop();
    } finally {
      state.pending = null;
      state.mutating = false;
    }
    if (ok)
      toast(opts.toastText || '服务已停止' + (n > 0 ? ' · ' + n + ' 个会话已定稿' : ''), 2500);
    else toast('停止失败：' + err, 3200, 'warn');
    return ok;
  }
  async function restartService(opts) {
    opts = opts || {};
    if (isBusy()) return false;
    state.mutating = true;
    state.pending = 'restarting';
    state.dialog = null;
    state.view = 'main';
    resetDrafts();
    renderPop();
    let ok = true,
      err = '';
    try {
      await sleep(120);
      try {
        await invoke('restart_service');
      } catch (e) {
        ok = false;
        err = String(e);
      }
      state.pending = null;
      await refresh(true);
      if (!state.dialog) renderPop();
    } finally {
      state.pending = null;
      state.mutating = false;
    }
    if (ok) toast(opts.toastText || '服务已重启', 2400);
    else toast('重启失败：' + err, 3200, 'warn');
    return ok;
  }
  async function quitApp() {
    try {
      await invoke('quit_app');
    } catch (e) {
      toast('退出失败：' + e, 3200, 'warn');
    }
  }
  function hidePanel() {
    if (!invoke) return;
    state.dialog = null;
    invoke('hide_panel').catch(() => {});
  }
  function requestStop() {
    if (isBusy() || serviceState() !== 'running') return;
    state.dialog = null;
    state.view = 'main';
    resetDrafts();
    const n = latestSessions(snap()).length;
    if (n > 0) {
      state.dialog = {
        type: 'confirm',
        tone: 'danger',
        icon: 'stop',
        title: '停止接收服务？',
        html:
          '当前有 <b>' +
          n +
          ' 个录制会话</b>，停止时会立即定稿落盘。<br>停止期间，扩展上送的数据不会被保存。',
        confirmLabel: '停止服务',
        onConfirm: () => stopService(),
      };
      renderPop();
    } else {
      stopService();
    }
  }
  function requestRestart() {
    if (isBusy() || serviceState() !== 'running') return;
    state.dialog = null;
    state.view = 'main';
    resetDrafts();
    const n = latestSessions(snap()).length;
    if (n > 0) {
      state.dialog = {
        type: 'confirm',
        tone: 'primary',
        icon: 'restart',
        title: '重启接收服务？',
        html:
          '当前有 <b>' +
          n +
          ' 个录制会话</b>，重启前会先定稿落盘。<br>重启通常不到 1 秒，期间在途数据可能丢失。',
        confirmLabel: '重启服务',
        onConfirm: () => restartService(),
      };
      renderPop();
    } else {
      restartService();
    }
  }
  function requestQuit() {
    if (isBusy() || !snap()) return;
    state.dialog = null;
    state.view = 'main';
    resetDrafts();
    const svc = serviceState();
    const n = svc === 'running' ? latestSessions(snap()).length : 0;
    let html;
    if (svc === 'running') {
      html =
        n > 0
          ? '退出后将停止接收服务，并定稿 <b>' +
            n +
            ' 个录制会话</b>；停止期间，扩展上送的数据不会被保存。'
          : '退出后将停止接收服务；停止期间，扩展上送的数据不会被保存。';
    } else {
      html = '退出后会关闭托盘图标；下次需要时再手动启动。';
    }
    state.dialog = {
      type: 'confirm',
      tone: 'danger',
      icon: 'power',
      title: '退出 Dashcam？',
      html: html,
      note: '开机自启的托盘也会一并退出；若只想收起面板，请点底部「隐藏」或右上角关闭按钮（Esc）。',
      confirmLabel: '退出 Dashcam',
      onConfirm: quitApp,
    };
    renderPop();
  }
  function confirmDialog() {
    const d = state.dialog;
    if (!d || d.type !== 'confirm') return;
    const fn = d.onConfirm;
    state.dialog = null;
    renderPop();
    if (typeof fn === 'function') fn();
  }
  function cancelDialog() {
    state.dialog = null;
    renderPop();
  }

  /* ── 设置流程 ───────────────────────────────────────────────── */
  async function toggleAutoStart() {
    if (isBusy() || state.settingBusy || !snap()) return;
    const next = !autoStartCur();
    state.settingBusy = true;
    state.autoStartOverride = next;
    renderPop();
    let ok = true,
      err = '';
    try {
      await invoke('set_auto_start', { enabled: next });
    } catch (e) {
      ok = false;
      err = String(e);
    }
    state.settingBusy = false;
    state.autoStartOverride = undefined;
    await refresh(true);
    renderPop();
    if (ok) toast(next ? '已开启开机自动启动' : '已关闭开机自动启动', 2400);
    else toast('设置失败：' + err, 3200, 'warn');
  }
  async function toggleAutoReceive() {
    if (isBusy() || state.settingBusy || !snap()) return;
    const next = !autoReceiveCur();
    state.settingBusy = true;
    state.autoReceiveOverride = next;
    renderPop();
    let ok = true,
      err = '';
    try {
      await invoke('set_auto_receive', { enabled: next });
    } catch (e) {
      ok = false;
      err = String(e);
    }
    state.settingBusy = false;
    state.autoReceiveOverride = undefined;
    await refresh(true);
    renderPop();
    if (ok)
      toast(
        next ? '已开启：托盘启动后自动监听' : '已关闭：下次启动仅驻留托盘，需手动启动服务',
        2800,
      );
    else toast('设置失败：' + err, 3200, 'warn');
  }
  function focusInput(id) {
    setTimeout(() => {
      const el = document.getElementById(id);
      if (el) {
        el.focus();
        if (el.select) el.select();
      }
    }, 30);
  }
  async function applyPort() {
    if (isBusy() || !snap()) return;
    const raw = String(state.formPort !== null ? state.formPort : snap().port).trim();
    if (!/^\d+$/.test(raw)) {
      state.portError = '请输入 1024–65535 之间的端口号';
      renderPop();
      focusInput('in-port');
      return;
    }
    const val = Number(raw);
    if (val < 1024 || val > 65535) {
      state.portError = '端口需在 1024–65535 之间';
      renderPop();
      focusInput('in-port');
      return;
    }
    const curPort = snap().port;
    if (val === curPort) {
      if (serviceState() === 'failed') {
        state.portError = '端口 ' + val + ' 仍被占用，请换一个端口';
        renderPop();
        focusInput('in-port');
        return;
      }
      state.formPort = null;
      state.portError = '';
      toast('端口未变化');
      renderPop();
      return;
    }
    state.formPort = null;
    state.portError = '';
    const runApply = async () => {
      state.mutating = true;
      try {
        await invoke('set_port', { port: val });
      } catch (e) {
        state.portError = String(e);
        state.view = 'settings';
        renderPop();
        focusInput('in-port');
        return;
      } finally {
        state.mutating = false;
      }
      const svc = serviceState();
      if (svc === 'failed') {
        await startService({ toastText: '端口已改为 ' + val + '，服务已启动' });
      } else if (svc === 'running') {
        await restartService({ toastText: '端口已改为 ' + val + '，服务已重启' });
      } else {
        await refresh(true);
        renderPop();
        toast('端口已保存为 ' + val + ' · 启动后生效', 2500);
      }
    };
    if (serviceState() === 'running' && latestSessions(snap()).length > 0) {
      const n = latestSessions(snap()).length;
      state.dialog = {
        type: 'confirm',
        tone: 'primary',
        icon: 'restart',
        title: '应用新端口 ' + val + '？',
        html:
          '服务将重启并改用 <b>127.0.0.1:' +
          val +
          '</b>。当前 <b>' +
          n +
          ' 个录制会话</b>会先定稿，重启期间在途数据可能丢失。',
        note: '请同步把扩展「系统设置 → 运行日志」里的接收端口改为 ' + val + '。',
        confirmLabel: '保存并重启',
        onConfirm: runApply,
      };
      renderPop();
    } else {
      runApply();
    }
  }
  async function applyMaxSeg() {
    if (isBusy() || !snap()) return;
    const raw = String(state.formMaxSeg !== null ? state.formMaxSeg : snap().logMaxSegMb).trim();
    if (!/^\d+$/.test(raw)) {
      state.maxSegError = '请输入 1–1024 的整数（MB）';
      renderPop();
      focusInput('in-maxseg');
      return;
    }
    const val = Number(raw);
    if (val < 1 || val > 1024) {
      state.maxSegError = '请输入 1–1024 的整数（MB）';
      renderPop();
      focusInput('in-maxseg');
      return;
    }
    if (val === snap().logMaxSegMb) {
      state.formMaxSeg = null;
      state.maxSegError = '';
      toast('上限未变化');
      renderPop();
      return;
    }
    state.formMaxSeg = null;
    state.maxSegError = '';
    const runApply = async () => {
      state.mutating = true;
      try {
        await invoke('set_log_max_seg', { mb: val });
      } catch (e) {
        state.maxSegError = String(e);
        state.view = 'settings';
        renderPop();
        focusInput('in-maxseg');
        return;
      } finally {
        state.mutating = false;
      }
      const svc = serviceState();
      if (svc === 'running') {
        await restartService({ toastText: '日志单段上限已改为 ' + val + ' MB，服务已重启' });
      } else {
        await refresh(true);
        renderPop();
        toast('已保存为 ' + val + ' MB · 下次启动生效', 2500);
      }
    };
    if (serviceState() === 'running' && latestSessions(snap()).length > 0) {
      const n = latestSessions(snap()).length;
      state.dialog = {
        type: 'confirm',
        tone: 'primary',
        icon: 'restart',
        title: '应用新的日志上限？',
        html:
          '日志单段上限将改为 <b>' +
          val +
          ' MB</b>，服务需要重启。当前 <b>' +
          n +
          ' 个录制会话</b>会先定稿。',
        confirmLabel: '保存并重启',
        onConfirm: runApply,
      };
      renderPop();
    } else {
      runApply();
    }
  }
  function normPath(p, platform) {
    let x = String(p || '').trim();
    if (platform === 'windows') x = x.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    else x = x.replace(/\/+$/, '');
    return x;
  }
  async function applyDir(dir) {
    state.mutating = true;
    try {
      await invoke('set_out_dir', { dir: dir });
    } catch (e) {
      toast('保存数据目录失败：' + e, 3200, 'warn');
      return;
    } finally {
      state.mutating = false;
    }
    resetDrafts();
    if (serviceState() === 'running') {
      await restartService({ toastText: '数据目录已更新，服务已重启' });
    } else {
      await refresh(true);
      renderPop();
      toast('数据目录已保存 · 下次启动生效', 2500);
    }
  }
  async function openPicker() {
    if (isBusy() || state.picking || !snap()) return;
    state.picking = true;
    let picked = null;
    try {
      picked = await invoke('pick_directory');
    } catch (e) {
      toast(String(e), 3200, 'warn');
    } finally {
      state.picking = false;
    }
    if (!picked || !snap()) return;
    const s = snap();
    if (normPath(picked, s.platform) === normPath(s.outDir, s.platform)) {
      toast('仍是当前数据目录');
      return;
    }
    const svc = serviceState();
    if (svc === 'running' && latestSessions(s).length > 0) {
      const n = latestSessions(s).length;
      state.dialog = {
        type: 'confirm',
        tone: 'primary',
        icon: 'folder',
        title: '更改数据目录？',
        html:
          '新数据将写入 <b>' +
          esc(picked) +
          '</b>，旧目录中的录制不会迁移。服务将重启，当前 <b>' +
          n +
          ' 个录制会话</b>会先定稿。',
        confirmLabel: '保存并重启',
        onConfirm: () => applyDir(picked),
      };
      renderPop();
    } else {
      applyDir(picked);
    }
  }

  /* ── 更新流程 ───────────────────────────────────────────────── */
  async function checkUpdate() {
    if (!snap()) return;
    const u = snap().update || {};
    if (u.phase === 'checking' || u.phase === 'downloading') return;
    if (u.phase === 'ready') {
      toast('新版本已下载就绪，重启或退出时自动更新', 2600);
      return;
    }
    try {
      await invoke('check_update');
      await refresh(true);
    } catch (e) {
      toast('检查更新失败：' + e, 3200, 'warn');
    }
  }
  async function dismissUpdate() {
    try {
      await invoke('dismiss_update');
    } catch (e) {
      toast(String(e), 3200, 'warn');
      return;
    }
    await refresh(true);
    renderPop();
    toast('已稍后提醒，退出时仍会自动更新', 2600);
  }
  async function applyUpdate() {
    try {
      await invoke('apply_update_restart');
    } catch (e) {
      toast('应用更新失败：' + e, 3200, 'warn');
      await refresh(true);
      renderPop();
    }
  }
  function requestApplyUpdate() {
    if (!snap() || isBusy()) return;
    const u = snap().update || {};
    if (u.phase !== 'ready' || !u.readyVersion) return;
    const n = serviceState() === 'running' ? latestSessions(snap()).length : 0;
    const html =
      'Dashcam 将退出、替换程序文件并自动重启' +
      (n > 0 ? '，当前 <b>' + n + ' 个录制会话</b>会先定稿落盘。' : '。');
    state.dialog = {
      type: 'confirm',
      tone: 'primary',
      icon: 'restart',
      title: '重启并安装 v' + u.readyVersion + '？',
      html: html,
      note: '更新完成后会自动重新打开 Dashcam。',
      confirmLabel: '重启并更新',
      onConfirm: applyUpdate,
    };
    renderPop();
  }

  /* ── 事件分发 ───────────────────────────────────────────────── */
  async function openDir() {
    if (!snap()) return;
    try {
      await invoke('open_dir');
      toast('已打开数据目录：' + snap().outDir, 2600);
    } catch (e) {
      toast(String(e), 3200, 'warn');
    }
  }

  function onPopClick(e) {
    const actEl = e.target.closest('[data-action]');
    if (actEl) {
      const act = actEl.dataset.action;
      if (act === 'copy-port') copyPort();
      else if (act === 'stop') requestStop();
      else if (act === 'restart') requestRestart();
      else if (act === 'start') startService();
      else if (act === 'retry') startService();
      else if (act === 'open-dir') openDir();
      else if (act === 'go-port') {
        resetDrafts();
        state.view = 'settings';
        state.dialog = null;
        renderPop();
        focusInput('in-port');
      } else if (act === 'go-settings') {
        resetDrafts();
        state.view = 'settings';
        state.dialog = null;
        renderPop();
      } else if (act === 'go-events') {
        resetDrafts();
        state.view = 'events';
        state.dialog = null;
        renderPop();
      } else if (act === 'back') {
        resetDrafts();
        state.view = 'main';
        state.dialog = null;
        renderPop();
      } else if (act === 'quit') requestQuit();
      else if (act === 'hide-panel') hidePanel();
      else if (act === 'pick-dir') openPicker();
      else if (act === 'toggle-auto-start') toggleAutoStart();
      else if (act === 'toggle-auto-receive') toggleAutoReceive();
      else if (act === 'apply-port') applyPort();
      else if (act === 'apply-maxseg') applyMaxSeg();
      else if (act === 'dialog-cancel') cancelDialog();
      else if (act === 'dialog-confirm') confirmDialog();
      else if (act === 'check-update') checkUpdate();
      else if (act === 'apply-update') requestApplyUpdate();
      else if (act === 'dismiss-update') dismissUpdate();
      return;
    }
    if (e.target.classList && e.target.classList.contains('dialog-layer')) cancelDialog();
  }

  function handleTrayAction(action) {
    if (!snap()) return;
    if (state.dialog) {
      state.dialog = null;
    }
    resetDrafts();
    state.view = 'main';
    if (action === 'toggle') {
      if (isBusy()) {
        renderPop();
        return;
      }
      const svc = serviceState();
      if (svc === 'running') {
        renderPop();
        requestStop();
      } else {
        renderPop();
        startService();
      }
    } else if (action === 'restart') {
      renderPop();
      if (!isBusy() && serviceState() === 'running') requestRestart();
    } else if (action === 'quit') {
      renderPop();
      requestQuit();
    } else {
      renderPop();
    }
  }

  function bindEvents() {
    pop.addEventListener('click', onPopClick);
    pop.addEventListener('input', (e) => {
      if (e.target.id === 'in-port') {
        state.formPort = e.target.value;
        if (state.portError) state.portError = '';
      } else if (e.target.id === 'in-maxseg') {
        state.formMaxSeg = e.target.value;
        if (state.maxSegError) state.maxSegError = '';
      }
    });
    pop.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && e.target.id === 'in-port') {
        e.preventDefault();
        applyPort();
      } else if (e.key === 'Enter' && e.target.id === 'in-maxseg') {
        e.preventDefault();
        applyMaxSeg();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (state.dialog) {
        state.dialog = null;
        renderPop();
      } else if (state.view !== 'main') {
        resetDrafts();
        state.view = 'main';
        renderPop();
      } else {
        hidePanel();
      }
    });
  }

  function setupListeners() {
    if (!listen) return;
    listen('panel-shown', () => {
      state.view = 'main';
      state.dialog = null;
      resetDrafts();
      renderPop();
      refresh(true);
    }).catch((e) => console.error('[dashcam] 监听 panel-shown 失败', e));
    listen('tray-action', (ev) => {
      handleTrayAction(ev && ev.payload);
    }).catch((e) => console.error('[dashcam] 监听 tray-action 失败', e));
  }

  function boot() {
    if (!invoke) {
      pop.innerHTML =
        '<div class="empty-box" style="padding:48px 20px"><strong>需要在 Dashcam 应用内打开</strong>当前页面依赖本机 Tauri 运行时。</div>';
      return;
    }
    bindEvents();
    setupListeners();
    refresh(true);
    setInterval(() => {
      if (
        document.hidden ||
        state.inflight > 0 ||
        state.pending ||
        state.mutating ||
        state.settingBusy
      )
        return;
      refresh();
    }, 800);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
