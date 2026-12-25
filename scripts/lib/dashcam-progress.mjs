// dashcam GitHub Actions 打包任务进度：把 run/jobs/steps 与下载检查点折算为每个 target 的进度条。
// 纯模型函数与终端渲染分离，TTY 原地刷新；非 TTY 只在状态变化时输出普通日志。
export const BAR_WIDTH = 16;
export const BUILD_PERCENT_MAX = 80;
const DEFAULT_WIDTH = 100;
const COLORS = {
  error: '\x1b[31m',
  success: '\x1b[32m',
  active: '\x1b[36m',
  muted: '\x1b[90m',
};
const RESET = '\x1b[0m';
const FAILED_STEP_CONCLUSIONS = new Set([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
  'stale',
]);

function lower(value) {
  return String(value || '').toLowerCase();
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function oneLine(text) {
  const s = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

function makeRow(target, percent, status, label, tone) {
  return { target, percent, indeterminate: false, status, label, tone };
}

function stepSuffix(name) {
  return name ? ` · ${name}` : '';
}

function findFailedStep(steps) {
  return steps.find((step) => FAILED_STEP_CONCLUSIONS.has(lower(step.conclusion)))?.name || '';
}

function buildRowFromJob(target, job, runStatus, runConclusion) {
  if (!job) {
    if (runStatus === 'completed' && runConclusion !== 'success') {
      return makeRow(target, 0, 'failed', '未创建 job', 'error');
    }
    return makeRow(target, 0, 'queued', '排队中', 'muted');
  }
  const jobStatus = lower(job.status);
  const jobConclusion = lower(job.conclusion);
  const steps = Array.isArray(job.steps)
    ? job.steps.filter((step) => step && typeof step.name === 'string' && step.name.trim())
    : [];
  const completed = steps.filter((step) => lower(step.status) === 'completed').length;
  const ratio = steps.length ? completed / steps.length : 0;
  const pct = clamp(Math.round(ratio * BUILD_PERCENT_MAX), 0, BUILD_PERCENT_MAX);

  if (jobStatus === 'completed') {
    if (jobConclusion === 'success') {
      return makeRow(target, BUILD_PERCENT_MAX, 'built', '已构建，待下载', 'success');
    }
    if (jobConclusion === 'skipped') {
      return makeRow(target, 0, 'skipped', '已跳过', 'muted');
    }
    if (jobConclusion === 'cancelled') {
      if (steps.length === 0) {
        return makeRow(target, 0, 'cancelled', '已取消（未获得 Runner）', 'error');
      }
      return makeRow(
        target,
        pct,
        'cancelled',
        `已取消${stepSuffix(findFailedStep(steps))}`,
        'error',
      );
    }
    const failedStep = findFailedStep(steps);
    const suffix = jobConclusion && jobConclusion !== 'failure' ? `（${jobConclusion}）` : '';
    return makeRow(target, pct, 'failed', `构建失败${suffix}${stepSuffix(failedStep)}`, 'error');
  }
  if (jobStatus === 'in_progress') {
    const current =
      steps.find((step) => lower(step.status) === 'in_progress') ||
      steps.find((step) => lower(step.status) !== 'completed');
    const label = current ? `构建中 · ${current.name}` : '构建中';
    return makeRow(target, Math.min(BUILD_PERCENT_MAX - 1, pct), 'building', label, 'active');
  }
  if (!jobStatus || ['queued', 'waiting', 'pending', 'requested'].includes(jobStatus)) {
    return makeRow(target, 0, 'queued', '排队中', 'muted');
  }
  return makeRow(
    target,
    Math.min(BUILD_PERCENT_MAX - 1, pct),
    'building',
    `构建中（${jobStatus}）`,
    'active',
  );
}

function downloadRow(target, state) {
  const status = lower(state?.status);
  if (status === 'downloaded') {
    return makeRow(target, 100, 'downloaded', '已下载', 'success');
  }
  if (status === 'downloading' || status === 'retrying') {
    const retry = Number(state?.retry) || 0;
    const label = retry > 0 ? `下载中 · 第 ${retry} 次重试` : '下载中';
    return {
      ...makeRow(target, BUILD_PERCENT_MAX, 'downloading', label, 'active'),
      indeterminate: true,
    };
  }
  if (status === 'download-failed' || status === 'failed') {
    const error = state?.error ? `：${oneLine(state.error)}` : '';
    return makeRow(target, BUILD_PERCENT_MAX, 'download-failed', `下载失败${error}`, 'error');
  }
  return null;
}

/**
 * 计算每个 target 的展示进度（保持传入的 targets 顺序）。
 * 构建阶段占进度条 0–80%（按 job steps 完成比例），下载/校验占 80–100%。
 * downloadStates: { [target]: { status, retry?, error? } }，仅下载相关状态覆盖构建状态。
 */
export function computeTargetRows(opts = {}) {
  const { targets = [], run = {}, downloadStates = {} } = opts;
  const runStatus = lower(run.status);
  const runConclusion = lower(run.conclusion);
  const jobs = Array.isArray(run.jobs) ? run.jobs : [];
  return targets.map((target) => {
    const down = downloadStates?.[target] ? downloadRow(target, downloadStates[target]) : null;
    if (down && ['downloaded', 'downloading', 'download-failed'].includes(down.status)) {
      return down;
    }
    const job = jobs.find((item) => item && item.name === target);
    return buildRowFromJob(target, job, runStatus, runConclusion);
  });
}

/** 进度区标题：任务号、channel@ref、run 与 attempt/预算。 */
export function buildProgressTitle(task = {}, run = {}) {
  const params = task.params || {};
  const github = task.github || {};
  const runId = run.id ? String(run.id) : github.runId ? String(github.runId) : '';
  const attempt = Number(run.attempt) || Number(github.attempt) || 1;
  const maxAttempts = Math.max(1, (Number(params.runRetries) || 0) + 1);
  const runLabel = runId ? `run ${runId} · attempt ${attempt}/${maxAttempts}` : '等待创建 run';
  return `任务 ${task.id || '(未知)'} · ${params.channel || 'snapshot'} @ ${params.ref || 'main'} · ${runLabel}`;
}

export function renderBar(percent, opts = {}) {
  const { width = BAR_WIDTH, indeterminate = false } = opts;
  if (indeterminate) {
    const filled = Math.min(width, Math.floor(width * 0.8));
    const moving = Math.min(2, Math.max(0, width - filled - 1));
    return '█'.repeat(filled) + '▒'.repeat(moving) + '░'.repeat(width - filled - moving);
  }
  const ratio = clamp(Number(percent) || 0, 0, 100) / 100;
  const full = clamp(Math.round(ratio * width), 0, width);
  return '█'.repeat(full) + '░'.repeat(width - full);
}

function isWideCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** 近似终端显示宽度（CJK/emoji 记 2 列），用于截断防止自动换行破坏原地刷新。 */
export function displayWidth(text) {
  let width = 0;
  for (const ch of String(text ?? '')) {
    const cp = ch.codePointAt(0);
    if (cp === 0 || cp < 32 || (cp >= 0x7f && cp < 0xa0)) continue;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

export function fitLine(text, maxWidth) {
  const s = String(text ?? '');
  if (!maxWidth || displayWidth(s) <= maxWidth) return s;
  let out = '';
  let width = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    const w = isWideCodePoint(cp) ? 2 : 1;
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return `${out}…`;
}

export function formatRow(row, opts = {}) {
  const { color = false, width = 0, barWidth = BAR_WIDTH } = opts;
  const percent = clamp(Math.round(Number(row.percent) || 0), 0, 100);
  const bar = renderBar(percent, { width: barWidth, indeterminate: Boolean(row.indeterminate) });
  const pct = row.indeterminate ? ' ···' : `${String(percent).padStart(3)}%`;
  const base = `  ${String(row.target).padEnd(14)} [${bar}] ${pct}  ${row.label}`;
  const line = width > 0 ? fitLine(base, width) : base;
  if (color && COLORS[row.tone]) return `${COLORS[row.tone]}${line}${RESET}`;
  return line;
}

export function formatProgressFrame(view = {}, opts = {}) {
  const { color = false, width = 0, barWidth = BAR_WIDTH } = opts;
  const lines = [];
  if (view.title) lines.push(width > 0 ? fitLine(view.title, width) : String(view.title));
  lines.push('');
  for (const row of view.rows || []) lines.push(formatRow(row, { color, width, barWidth }));
  if (view.footer) {
    const footer = String(view.footer);
    lines.push('', width > 0 ? fitLine(footer, width) : footer);
  }
  return lines;
}

/**
 * 终端进度控制器：
 * - TTY：固定块原地刷新；普通日志先清块再打印，随后重绘，避免破坏进度区。
 * - 非 TTY：仅在 target 状态变化时输出普通日志。
 * - enabled=false：不显示进度条与状态迁移日志，仅透传普通日志与最终汇总。
 */
export function createProgressUI(opts = {}) {
  const {
    stream = process.stdout,
    isTTY = Boolean(stream?.isTTY),
    enabled = true,
    color,
    width,
  } = opts;
  const mode = !enabled ? 'off' : isTTY ? 'tty' : 'plain';
  const useColor = color ?? (mode === 'tty' && !process.env.NO_COLOR);
  const maxWidth =
    width ?? (mode === 'tty' ? Math.max(40, (stream?.columns || DEFAULT_WIDTH) - 1) : 0);
  let liveLines = [];
  let currentView = null;
  let lastFrameKey = '';
  const plainKeys = new Map();

  function write(text) {
    stream.write(text);
  }

  function clearLive() {
    if (!liveLines.length) return;
    write(`\x1b[${liveLines.length}A\r\x1b[J`);
    liveLines = [];
    lastFrameKey = '';
  }

  function drawLive(view) {
    const lines = formatProgressFrame(view, { color: useColor, width: maxWidth });
    const key = lines.join('\n');
    if (key === lastFrameKey && liveLines.length) return;
    if (liveLines.length) write(`\x1b[${liveLines.length}A\r\x1b[J`);
    write(`${lines.join('\n')}\n`);
    liveLines = lines;
    lastFrameKey = key;
  }

  function drawPlain(view) {
    for (const row of view.rows || []) {
      const key = row.status === 'downloading' ? `${row.status}:${row.label}` : row.status;
      if (plainKeys.get(row.target) === key) continue;
      plainKeys.set(row.target, key);
      const pct = row.indeterminate ? '' : `（${row.percent}%）`;
      write(`[dashcam:github] ${row.target}：${row.label}${pct}\n`);
    }
  }

  return {
    mode,
    update(view) {
      currentView = view;
      if (mode === 'off') return;
      if (mode === 'tty') drawLive(view);
      else drawPlain(view);
    },
    log(message) {
      const text = String(message ?? '');
      const line = text.endsWith('\n') ? text : `${text}\n`;
      if (mode === 'tty' && liveLines.length) {
        clearLive();
        write(line);
        if (currentView) drawLive(currentView);
        return;
      }
      write(line);
    },
    finish(lines = []) {
      if (mode === 'tty') clearLive();
      for (const line of lines) {
        const text = String(line ?? '');
        write(text.endsWith('\n') ? text : `${text}\n`);
      }
      currentView = null;
    },
  };
}
