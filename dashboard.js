#!/usr/bin/env node
/**
 * Claude Code Token & Cost Dashboard Generator
 * Scans all Claude Code project sessions and produces a self-contained HTML dashboard.
 *
 * Usage:  node dashboard.js [--projects-dir <path>] [--output <file>] [--open]
 *         node dashboard.js --serve [--port 3000] [--projects-dir <path>]
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

// â”€â”€â”€ CLI args â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const args = process.argv.slice(2);
function getArg(flag, def) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
}
const PROJECTS_DIR = getArg('--projects-dir', path.join(os.homedir(), '.claude', 'projects'));
const OUTPUT_FILE  = getArg('--output', path.join(__dirname, 'dashboard.html'));
const AUTO_OPEN    = args.includes('--open');
const SERVE_MODE   = args.includes('--serve');
const SERVE_PORT   = parseInt(getArg('--port', '3000'), 10);

// â”€â”€â”€ Anthropic Pricing (per 1M tokens)  â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Source: https://www.anthropic.com/pricing  (update as needed)
const PRICING = {
  default: { input: 3.00, output: 15.00, cacheWrite: 3.75, cacheRead: 0.30 },
  'claude-3-5-sonnet': { input: 3.00, output: 15.00, cacheWrite: 3.75, cacheRead: 0.30 },
  'claude-3-5-haiku':  { input: 0.80, output:  4.00, cacheWrite: 1.00, cacheRead: 0.08 },
  'claude-3-opus':     { input: 15.0, output: 75.00, cacheWrite: 18.75, cacheRead: 1.50 },
  'claude-3-sonnet':   { input: 3.00, output: 15.00, cacheWrite: 3.75, cacheRead: 0.30 },
  'claude-3-haiku':    { input: 0.25, output:  1.25, cacheWrite: 0.30, cacheRead: 0.03 },
  'claude-sonnet-4':   { input: 3.00, output: 15.00, cacheWrite: 3.75, cacheRead: 0.30 },
};

function getPricing(modelId) {
  if (!modelId) return PRICING.default;
  const key = Object.keys(PRICING).find(k => k !== 'default' && modelId.includes(k));
  return key ? PRICING[key] : PRICING.default;
}

function calcCost(usage, modelId) {
  const p = getPricing(modelId);
  const M = 1_000_000;
  const inputTokens       = (usage.input_tokens || 0);
  const outputTokens      = (usage.output_tokens || 0);
  const cacheWriteTokens  = (usage.cache_creation_input_tokens || 0);
  const cacheReadTokens   = (usage.cache_read_input_tokens || 0);
  // Billable input = input_tokens (already excludes cached reads in Anthropic's model)
  const costUSD =
    (inputTokens      / M) * p.input  +
    (outputTokens     / M) * p.output +
    (cacheWriteTokens / M) * p.cacheWrite +
    (cacheReadTokens  / M) * p.cacheRead;
  return costUSD;
}

function getWeekNumber(d) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
}

// â”€â”€â”€ Scan and aggregate â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function decodeProjectName(dirName) {
  // e.g. "C--Users-AG192-source-repos-Beca-Proposal-Writer" â†’ "Beca-Proposal-Writer"
  // Strip the drive/user prefix, keep the meaningful tail
  let name = dirName
    .replace(/^[A-Za-z]--Users-[^-]+-/, '') // remove C--Users-<user>-
    .replace(/^[a-z]--Users-[^-]+-/, '')
    .replace(/Documents-AI-CoE-/, '')
    .replace(/source-repos-/, '')
    .replace(/Documents-/, '');
  return name || dirName;
}

function slugToPath(dirName) {
  return dirName.replace(/--/g, ':\\').replace(/-(?=[A-Z])/g, '/');
}

function buildHtml() {

console.log(`Scanning: ${PROJECTS_DIR}`);

const projects = {};   // keyed by project dir name
const dailyStats  = {}; // keyed by YYYY-MM-DD
const weeklyStats = {}; // keyed by YYYY-WW  (global)
const hourlyCostMatrix = Array.from({length: 7}, () => Array(24).fill(0)); // [dow][hour]

if (!fs.existsSync(PROJECTS_DIR)) {
  throw new Error(`Projects directory not found: ${PROJECTS_DIR}`);
}

const projectDirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })
  .filter(d => d.isDirectory())
  .map(d => d.name);

for (const projDir of projectDirs) {
  const projPath = path.join(PROJECTS_DIR, projDir);
  const jsonlFiles = fs.readdirSync(projPath)
    .filter(f => f.endsWith('.jsonl'));

  if (jsonlFiles.length === 0) continue;

  const proj = {
    name: decodeProjectName(projDir),
    dirName: projDir,
    sessions: [],
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheWriteTokens: 0,
    totalCacheReadTokens: 0,
    totalCostUSD: 0,
    models: new Set(),
    firstSeen: null,
    lastSeen: null,
    dailyStats: {},
    weeklyStats: {},
    modelBreakdown: {},
  };

  for (const jsonlFile of jsonlFiles) {
    const sessionId = jsonlFile.replace('.jsonl', '');
    const filePath = path.join(projPath, jsonlFile);
    const lines = fs.readFileSync(filePath, 'utf8').split('\n');

    const session = {
      id: sessionId,
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      costUSD: 0,
      model: null,
      startTime: null,
      endTime: null,
      turnCount: 0,
    };

    // Track seen message IDs to avoid double-counting streaming chunks
    const seenMsgIds = new Set();

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);

        // Track timestamps
        if (entry.timestamp) {
          const ts = new Date(entry.timestamp);
          if (!session.startTime || ts < session.startTime) session.startTime = ts;
          if (!session.endTime   || ts > session.endTime)   session.endTime   = ts;
        }

        // Only process assistant entries with final usage (stop_reason set)
        if (entry.type === 'assistant' && entry.message && entry.message.usage) {
          const msg = entry.message;
          const msgId = msg.id;

          // Skip if we've already counted this message ID
          if (msgId && seenMsgIds.has(msgId)) continue;

          // Only count entries that represent completed turns (stop_reason != null)
          // OR entries without stop_reason (some formats)
          if (msg.stop_reason === null && msg.stop_reason !== undefined) {
            // This is a streaming partial, skip
            continue;
          }

          if (msgId) seenMsgIds.add(msgId);

          const usage = msg.usage;
          const model = msg.model || null;

          session.inputTokens      += (usage.input_tokens || 0);
          session.outputTokens     += (usage.output_tokens || 0);
          session.cacheWriteTokens += (usage.cache_creation_input_tokens || 0);
          session.cacheReadTokens  += (usage.cache_read_input_tokens || 0);
          session.costUSD          += calcCost(usage, model);
          session.turnCount++;

          if (model) {
            session.model = model;
            proj.models.add(model);
          }

          // Model breakdown
          if (model) {
            if (!proj.modelBreakdown[model]) {
              proj.modelBreakdown[model] = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costUSD: 0, turns: 0 };
            }
            const mb = proj.modelBreakdown[model];
            mb.inputTokens      += (usage.input_tokens || 0);
            mb.outputTokens     += (usage.output_tokens || 0);
            mb.cacheWriteTokens += (usage.cache_creation_input_tokens || 0);
            mb.cacheReadTokens  += (usage.cache_read_input_tokens || 0);
            mb.costUSD          += calcCost(usage, model);
            mb.turns++;
          }

          // Daily / weekly / heatmap stats
          if (entry.timestamp) {
            const entryDate = new Date(entry.timestamp);
            const day = entry.timestamp.slice(0, 10);
            const turnCost = calcCost(usage, model);

            // Global daily
            if (!dailyStats[day]) dailyStats[day] = { inputTokens: 0, outputTokens: 0, costUSD: 0 };
            dailyStats[day].inputTokens  += (usage.input_tokens || 0);
            dailyStats[day].outputTokens += (usage.output_tokens || 0);
            dailyStats[day].costUSD      += turnCost;

            // Per-project daily
            if (!proj.dailyStats[day]) proj.dailyStats[day] = { inputTokens: 0, outputTokens: 0, costUSD: 0 };
            proj.dailyStats[day].inputTokens  += (usage.input_tokens || 0);
            proj.dailyStats[day].outputTokens += (usage.output_tokens || 0);
            proj.dailyStats[day].costUSD      += turnCost;

            // Weekly stats
            const yr  = entryDate.getFullYear();
            const wk  = String(getWeekNumber(entryDate)).padStart(2, '0');
            const wKey = `${yr}-W${wk}`;
            if (!weeklyStats[wKey]) weeklyStats[wKey] = { costUSD: 0, sessions: new Set() };
            weeklyStats[wKey].costUSD += turnCost;
            weeklyStats[wKey].sessions.add(session.id);

            if (!proj.weeklyStats[wKey]) proj.weeklyStats[wKey] = { costUSD: 0, sessions: new Set() };
            proj.weeklyStats[wKey].costUSD += turnCost;
            proj.weeklyStats[wKey].sessions.add(session.id);

            // Hourly heatmap (global)
            const dow  = entryDate.getDay();
            const hour = entryDate.getHours();
            hourlyCostMatrix[dow][hour] += turnCost;
          }
        }
      } catch (e) { /* skip malformed lines */ }
    }

    proj.totalInputTokens      += session.inputTokens;
    proj.totalOutputTokens     += session.outputTokens;
    proj.totalCacheWriteTokens += session.cacheWriteTokens;
    proj.totalCacheReadTokens  += session.cacheReadTokens;
    proj.totalCostUSD          += session.costUSD;

    if (session.startTime) {
      if (!proj.firstSeen || session.startTime < proj.firstSeen) proj.firstSeen = session.startTime;
      if (!proj.lastSeen  || session.endTime   > proj.lastSeen)  proj.lastSeen  = session.endTime;
    }

    if (session.inputTokens > 0 || session.outputTokens > 0) {
      session.durationMins = (session.startTime && session.endTime)
        ? Math.round((session.endTime - session.startTime) / 60000)
        : 0;
      proj.sessions.push(session);
    }
  }

  proj.models = [...proj.models];

  // Derived metrics per project
  const allTurns  = proj.sessions.reduce((s, x) => s + x.turnCount, 0);
  const totIn     = proj.totalInputTokens;
  const totCacheR = proj.totalCacheReadTokens;
  proj.cacheHitRate     = (totIn + totCacheR) > 0 ? (totCacheR / (totIn + totCacheR)) * 100 : 0;
  proj.costPerTurn      = allTurns > 0 ? proj.totalCostUSD / allTurns : 0;
  proj.outputInputRatio = totIn > 0 ? proj.totalOutputTokens / totIn : 0;
  proj.totalTurns       = allTurns;

  const durations = proj.sessions.filter(s => s.durationMins > 0).map(s => s.durationMins);
  proj.avgSessionDurationMins = durations.length
    ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length)
    : 0;
  proj.longestSessionMins = durations.length ? Math.max(...durations) : 0;
  proj.activeDays            = Object.keys(proj.dailyStats).length;
  proj.daysSinceLastSession  = proj.lastSeen
    ? Math.floor((Date.now() - proj.lastSeen) / 86400000)
    : null;

  // Flatten model breakdown
  proj.modelBreakdown = Object.entries(proj.modelBreakdown).map(([model, stats]) => ({
    model,
    ...stats,
    pct: proj.totalCostUSD > 0 ? +(stats.costUSD / proj.totalCostUSD * 100).toFixed(1) : 0,
  })).sort((a, b) => b.costUSD - a.costUSD);

  // Flatten weekly session Sets to counts
  for (const wk of Object.keys(proj.weeklyStats)) {
    proj.weeklyStats[wk] = { costUSD: proj.weeklyStats[wk].costUSD, sessions: proj.weeklyStats[wk].sessions.size };
  }

  if (proj.sessions.length > 0) {
    projects[projDir] = proj;
  }
}

// â”€â”€â”€ Compute totals â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
let totalCost = 0, totalInput = 0, totalOutput = 0, totalCacheWrite = 0, totalCacheRead = 0;
const projectList = Object.values(projects).sort((a, b) => b.totalCostUSD - a.totalCostUSD);

for (const p of projectList) {
  totalCost       += p.totalCostUSD;
  totalInput      += p.totalInputTokens;
  totalOutput     += p.totalOutputTokens;
  totalCacheWrite += p.totalCacheWriteTokens;
  totalCacheRead  += p.totalCacheReadTokens;
}

const sortedDays = Object.keys(dailyStats).sort();

// Flatten global weekly session Sets and build arrays
for (const wk of Object.keys(weeklyStats)) {
  if (weeklyStats[wk].sessions instanceof Set) {
    weeklyStats[wk] = { costUSD: weeklyStats[wk].costUSD, sessions: weeklyStats[wk].sessions.size };
  }
}
const sortedWeeks  = Object.keys(weeklyStats).sort();
const weeklyLabels = JSON.stringify(sortedWeeks.slice(-12));
const weeklyCosts  = JSON.stringify(sortedWeeks.slice(-12).map(w => +weeklyStats[w].costUSD.toFixed(4)));

// Forecasting: rolling 30-day burn rate
const now30        = new Date();
const thirtyAgo    = new Date(now30 - 30 * 86400000);
let rolling30Cost  = 0;
let activeDays30   = 0;
for (const day of sortedDays) {
  if (new Date(day) >= thirtyAgo) { rolling30Cost += dailyStats[day].costUSD; activeDays30++; }
}
const dailyBurnRate  = activeDays30 > 0 ? rolling30Cost / activeDays30 : 0;
const daysInMonth    = new Date(now30.getFullYear(), now30.getMonth() + 1, 0).getDate();
const dayOfMonth     = now30.getDate();
const daysRemaining  = daysInMonth - dayOfMonth;
const monthStart     = new Date(now30.getFullYear(), now30.getMonth(), 1);
let costThisMonth    = 0;
for (const day of sortedDays) {
  if (new Date(day) >= monthStart) costThisMonth += dailyStats[day].costUSD;
}
const projectedMonthEnd = costThisMonth + dailyBurnRate * daysRemaining;

// Heatmap JSON
const heatmapData = JSON.stringify(hourlyCostMatrix);

console.log(`\nFound ${projectList.length} projects`);
console.log(`Total estimated cost: $${totalCost.toFixed(4)}`);
console.log(`Total input tokens:   ${totalInput.toLocaleString()}`);
console.log(`Total output tokens:  ${totalOutput.toLocaleString()}`);

// â”€â”€â”€ HTML generation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const fmtCost  = v => `$${v.toFixed(4)}`;
const fmtK     = v => v >= 1_000_000 ? `${(v/1_000_000).toFixed(2)}M` : v >= 1_000 ? `${(v/1_000).toFixed(1)}K` : String(v);
const fmtDate  = d => d ? d.toLocaleDateString('en-NZ', { day:'2-digit', month:'short', year:'numeric' }) : 'â€”';
const fmtPct   = (v, t) => t ? `${((v/t)*100).toFixed(1)}%` : '0%';
const escHtml  = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

// Sessions table rows (limited to top 200 by cost across all projects)
const allSessions = [];
for (const p of projectList) {
  for (const s of p.sessions) {
    allSessions.push({ ...s, projectName: p.name });
  }
}
allSessions.sort((a, b) => b.costUSD - a.costUSD);

const sessionRows = allSessions.slice(0, 500).map(s => {
  const start = s.startTime ? s.startTime.toLocaleString('en-NZ') : 'â€”';
  const dur   = s.durationMins > 0 ? `${s.durationMins}m` : 'â€”';
  const dateKey = s.startTime ? s.startTime.toISOString().slice(0, 10) : '';
  return `<tr data-project="${escHtml(s.projectName)}" data-date="${dateKey}">
    <td class="mono small">${escHtml(s.id.slice(0,8))}â€¦</td>
    <td>${escHtml(s.projectName)}</td>
    <td class="mono small">${escHtml(s.model || 'â€”')}</td>
    <td class="right">${fmtK(s.inputTokens)}</td>
    <td class="right">${fmtK(s.outputTokens)}</td>
    <td class="right">${fmtK(s.cacheWriteTokens)}</td>
    <td class="right">${fmtK(s.cacheReadTokens)}</td>
    <td class="right cost">${fmtCost(s.costUSD)}</td>
    <td class="right">${s.turnCount}</td>
    <td class="right">${dur}</td>
    <td class="small">${start}</td>
  </tr>`;
}).join('\n');

const projectRows = projectList.map(p => {
  return `<tr class="proj-row" data-project="${escHtml(p.name)}" onclick="selectProject('${escHtml(p.name).replace(/'/g,"\\'")}')" title="Click to view only this project">
    <td>${escHtml(p.name)}</td>
    <td class="right">${p.sessions.length}</td>
    <td class="right cost">${fmtCost(p.totalCostUSD)}</td>
    <td class="right">${fmtPct(p.totalCostUSD, totalCost)}</td>
    <td class="right">${p.cacheHitRate.toFixed(1)}%</td>
    <td class="right">${p.costPerTurn > 0 ? '$' + p.costPerTurn.toFixed(4) : 'â€”'}</td>
    <td class="right">${p.avgSessionDurationMins > 0 ? p.avgSessionDurationMins + 'm' : 'â€”'}</td>
    <td class="right">${p.activeDays}</td>
    <td class="right">${p.daysSinceLastSession !== null ? p.daysSinceLastSession + 'd' : 'â€”'}</td>
    <td class="small">${fmtDate(p.lastSeen)}</td>
  </tr>`;
}).join('\n');

// Per-project aggregated data embedded for client-side filtering
const projectData = JSON.stringify(projectList.map(p => ({
  name: p.name,
  sessions: p.sessions.length,
  inputTokens: p.totalInputTokens,
  outputTokens: p.totalOutputTokens,
  cacheWriteTokens: p.totalCacheWriteTokens,
  cacheReadTokens: p.totalCacheReadTokens,
  costUSD: p.totalCostUSD,
  totalTurns: p.totalTurns,
  models: p.models,
  firstSeen: p.firstSeen ? p.firstSeen.toISOString() : null,
  lastSeen: p.lastSeen ? p.lastSeen.toISOString() : null,
  dailyStats: p.dailyStats || {},
  weeklyStats: p.weeklyStats || {},
  modelBreakdown: p.modelBreakdown || [],
  sessionsSummary: p.sessions.map(s => ({
    date: s.startTime ? s.startTime.toISOString().slice(0, 10) : null,
    costUSD: s.costUSD,
    turnCount: s.turnCount,
    inputTokens: s.inputTokens,
    outputTokens: s.outputTokens,
    cacheWriteTokens: s.cacheWriteTokens,
    cacheReadTokens: s.cacheReadTokens,
    durationMins: s.durationMins || 0,
    model: s.model || null,
  })),
  cacheHitRate: +p.cacheHitRate.toFixed(2),
  costPerTurn: +p.costPerTurn.toFixed(6),
  outputInputRatio: +p.outputInputRatio.toFixed(3),
  avgSessionDurationMins: p.avgSessionDurationMins,
  longestSessionMins: p.longestSessionMins,
  activeDays: p.activeDays,
  daysSinceLastSession: p.daysSinceLastSession,
})));

// Chart data
const chartLabels  = JSON.stringify(sortedDays);
const chartInput   = JSON.stringify(sortedDays.map(d => dailyStats[d].inputTokens));
const chartOutput  = JSON.stringify(sortedDays.map(d => dailyStats[d].outputTokens));
const chartCost    = JSON.stringify(sortedDays.map(d => +dailyStats[d].costUSD.toFixed(4)));

const projLabels   = JSON.stringify(projectList.map(p => p.name));
const projCosts    = JSON.stringify(projectList.map(p => +p.totalCostUSD.toFixed(4)));

// Global model breakdown (aggregate across all projects)
const globalModelMap = {};
for (const p of projectList) {
  for (const mb of (p.modelBreakdown || [])) {
    if (!globalModelMap[mb.model]) globalModelMap[mb.model] = { costUSD: 0, turns: 0 };
    globalModelMap[mb.model].costUSD += mb.costUSD;
    globalModelMap[mb.model].turns   += mb.turns;
  }
}
const modelLabels = JSON.stringify(Object.keys(globalModelMap).map(m => m.split('-').slice(-2).join('-')));
const modelCosts  = JSON.stringify(Object.values(globalModelMap).map(m => +m.costUSD.toFixed(4)));

const generatedAt  = new Date().toLocaleString('en-NZ');

// Forecast display values
const fmtRolling30 = `$${rolling30Cost.toFixed(2)}`;
const fmtDailyBurn = `$${dailyBurnRate.toFixed(2)}/day`;
const fmtProjMonth = `$${projectedMonthEnd.toFixed(2)}`;
const fmtThisMonth = `$${costThisMonth.toFixed(2)}`;

// Global efficiency KPIs
const globalTurns    = allSessions.reduce((s, x) => s + x.turnCount, 0);
const globalCacheHit = (totalInput + totalCacheRead) > 0
  ? (totalCacheRead / (totalInput + totalCacheRead) * 100).toFixed(1)
  : '0.0';
const globalCptStr   = globalTurns > 0 ? '$' + (totalCost / globalTurns).toFixed(4) : 'â€”';
const globalOIRatio  = totalInput > 0 ? (totalOutput / totalInput).toFixed(2) : 'â€”';
const withDurAll     = allSessions.filter(s => s.durationMins > 0);
const globalAvgDur   = withDurAll.length
  ? Math.round(withDurAll.reduce((s, x) => s + x.durationMins, 0) / withDurAll.length)
  : 0;
const globalLongest  = Math.max(0, ...allSessions.map(s => s.durationMins || 0));

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Claude Code â€” Token &amp; Cost Dashboard</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.2/dist/chart.umd.min.js"><\/script>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f5f7; color: #1d1d1f; font-size: 14px; }
  header { background: #1d1d1f; color: #fff; padding: 20px 32px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
  header h1 { font-size: 20px; font-weight: 600; }
  header span { font-size: 12px; color: #aaa; }
  .container { max-width: 1400px; margin: 0 auto; padding: 24px 32px; }
  /* Project filter bar */
  .proj-filter-bar { background: #fff; border-radius: 12px; padding: 14px 20px; box-shadow: 0 1px 4px rgba(0,0,0,.08); margin-bottom: 20px; display: flex; align-items: center; gap: 12px; }
  .proj-filter-bar label { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #6e6e73; white-space: nowrap; }
  #projSelect { padding: 7px 32px 7px 12px; border: 1px solid #d2d2d7; border-radius: 8px; font-size: 13px; font-family: inherit; color: #1d1d1f; background: #f5f5f7 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1l5 5 5-5' stroke='%236e6e73' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E") no-repeat right 10px center; appearance: none; outline: none; cursor: pointer; min-width: 280px; }
  #projSelect:focus { border-color: #0a84ff; background-color: #fff; }
  /* KPI */
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; margin-bottom: 28px; }
  .kpi { background: #fff; border-radius: 12px; padding: 20px; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
  .kpi .label { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #6e6e73; margin-bottom: 6px; }
  .kpi .value { font-size: 26px; font-weight: 600; }
  .kpi .value.cost { color: #0a84ff; }
  /* active project banner */
  #activeBanner { display: none; background: #0a84ff14; border: 1px solid #0a84ff44; border-radius: 10px; padding: 10px 16px; margin-bottom: 16px; font-size: 13px; color: #005fcc; font-weight: 500; }
  #activeBanner span { cursor: pointer; float: right; font-size: 16px; line-height: 1; color: #0a84ff; font-weight: 700; }
  /* Charts */
  .charts { display: grid; grid-template-columns: 2fr 1fr; gap: 20px; margin-bottom: 28px; }
  .chart-card { background: #fff; border-radius: 12px; padding: 20px; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
  .chart-card h2 { font-size: 13px; font-weight: 600; margin-bottom: 14px; color: #1d1d1f; }
  .chart-wrap { position: relative; height: 220px; }
  .section { background: #fff; border-radius: 12px; padding: 20px; box-shadow: 0 1px 4px rgba(0,0,0,.08); margin-bottom: 20px; }
  .section h2 { font-size: 14px; font-weight: 600; margin-bottom: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #6e6e73; padding: 6px 10px; border-bottom: 1px solid #e5e5ea; position: sticky; top: 0; background: #fff; z-index: 1; }
  td { padding: 7px 10px; border-bottom: 1px solid #f2f2f7; vertical-align: middle; }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: #f5f5f7; }
  .proj-row { cursor: pointer; }
  .proj-row.selected td { background: #e5f1ff !important; }
  .right { text-align: right; }
  .cost { color: #0a84ff; font-weight: 600; }
  .mono { font-family: ui-monospace, monospace; }
  .small { font-size: 12px; color: #6e6e73; }
  .table-wrap { overflow-x: auto; max-height: 480px; overflow-y: auto; }
  .tag { display: inline-block; padding: 2px 7px; border-radius: 20px; font-size: 11px; background: #e5e5ea; color: #444; margin: 1px; }
  .note { font-size: 11px; color: #aaa; margin-top: 10px; }
  @media (max-width: 900px) { .charts { grid-template-columns: 1fr; } }
  input[type=text] { width: 220px; padding: 6px 12px; border: 1px solid #d2d2d7; border-radius: 8px; font-size: 13px; outline: none; }
  input[type=text]:focus { border-color: #0a84ff; }
  .filter-row { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
  .filter-row label { font-size: 12px; color: #6e6e73; }
  /* Date range filter */
  .date-sep { width: 1px; height: 28px; background: #d2d2d7; margin: 0 4px; }
  .date-range { display: flex; align-items: center; gap: 8px; }
  .date-range label { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #6e6e73; white-space: nowrap; }
  input[type=date] { padding: 6px 10px; border: 1px solid #d2d2d7; border-radius: 8px; font-size: 13px; font-family: inherit; color: #1d1d1f; background: #f5f5f7; outline: none; cursor: pointer; }
  input[type=date]:focus { border-color: #0a84ff; background: #fff; }
  .preset-pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .preset-pill { padding: 5px 11px; border-radius: 20px; font-size: 12px; border: 1px solid #d2d2d7; background: #f5f5f7; color: #444; cursor: pointer; white-space: nowrap; transition: all .15s; }
  .preset-pill:hover { border-color: #0a84ff; color: #0a84ff; }
  .preset-pill.active { background: #0a84ff; border-color: #0a84ff; color: #fff; }
  /* Second KPI row */
  .kpi-grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 16px; margin-bottom: 28px; }
  .kpi.secondary .value { font-size: 22px; color: #34c759; }
  /* Heatmap */
  .heatmap-wrap { overflow-x: auto; }
  .heatmap-grid { display: grid; grid-template-columns: 40px repeat(24, 1fr); gap: 2px; min-width: 600px; }
  .heatmap-label { color: #6e6e73; display: flex; align-items: center; justify-content: flex-end; padding-right: 6px; font-size: 10px; white-space: nowrap; }
  .heatmap-hour-label { text-align: center; color: #aaa; font-size: 9px; padding-bottom: 2px; }
  .heatmap-cell { height: 18px; border-radius: 3px; }
  /* extra chart rows */
  .charts2 { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 20px; }
  @media (max-width: 900px) { .charts2 { grid-template-columns: 1fr; } }
  /* Forecast */
  .forecast-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; margin-bottom: 20px; }
  .forecast-card { background: #fff; border-radius: 12px; padding: 20px; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
  .forecast-card .label { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #6e6e73; margin-bottom: 6px; }
  .forecast-card .value { font-size: 24px; font-weight: 700; color: #ff9f0a; }
  .forecast-card .sub { font-size: 11px; color: #aaa; margin-top: 4px; }
</style>
</head>
<body>
<header>
  <h1>ðŸ¤– Claude Code â€” Token &amp; Cost Dashboard</h1>
  <span>Generated: ${generatedAt}</span>
</header>
<div class="container">

  <!-- Active project banner -->
  <div id="activeBanner">Viewing: <strong id="activeBannerName"></strong><span onclick="selectProject(null)" title="Clear filter">Ã—</span></div>

  <!-- Filter bar: project + date range -->
  <div class="proj-filter-bar" style="flex-wrap:wrap;gap:14px">
    <div style="display:flex;align-items:center;gap:8px">
      <label for="projSelect">Project:</label>
      <select id="projSelect" onchange="selectProject(this.value || null)">
        <option value="">All Projects (${projectList.length})</option>
        ${projectList.map(p => `<option value="${escHtml(p.name)}">${escHtml(p.name)} â€” ${fmtCost(p.totalCostUSD)} (${p.sessions.length} sessions)</option>`).join('\n        ')}
      </select>
    </div>
    <div class="date-sep"></div>
    <div class="date-range">
      <label>From:</label>
      <input type="date" id="dateFrom" onchange="onDateChange()">
      <label>To:</label>
      <input type="date" id="dateTo" onchange="onDateChange()">
    </div>
    <div class="preset-pills">
      <span class="preset-pill" onclick="applyPreset(7)">7d</span>
      <span class="preset-pill" onclick="applyPreset(30)">30d</span>
      <span class="preset-pill" onclick="applyPreset(90)">90d</span>
      <span class="preset-pill" onclick="applyPreset(0)">All</span>
    </div>
  </div>

  <!-- KPI row 1 -->
  <div class="kpi-grid">
    <div class="kpi"><div class="label">Estimated Cost</div><div class="value cost" id="kpiCost">${fmtCost(totalCost)}</div></div>
    <div class="kpi"><div class="label">Sessions</div><div class="value" id="kpiSessions">${allSessions.length}</div></div>
    <div class="kpi"><div class="label">Input Tokens</div><div class="value" id="kpiInput">${fmtK(totalInput)}</div></div>
    <div class="kpi"><div class="label">Output Tokens</div><div class="value" id="kpiOutput">${fmtK(totalOutput)}</div></div>
    <div class="kpi"><div class="label">Cache Write</div><div class="value" id="kpiCacheW">${fmtK(totalCacheWrite)}</div></div>
    <div class="kpi"><div class="label">Cache Read</div><div class="value" id="kpiCacheR">${fmtK(totalCacheRead)}</div></div>
  </div>

  <!-- KPI row 2: efficiency metrics -->
  <div class="kpi-grid2">
    <div class="kpi secondary"><div class="label">Cache Hit Rate</div><div class="value" id="kpiCacheHit">${globalCacheHit}%</div></div>
    <div class="kpi secondary"><div class="label">Cost / Turn</div><div class="value" id="kpiCostPerTurn">${globalCptStr}</div></div>
    <div class="kpi secondary"><div class="label">Output / Input</div><div class="value" id="kpiOIRatio">${globalOIRatio}</div></div>
    <div class="kpi secondary"><div class="label">Avg Session</div><div class="value" id="kpiAvgDur">${globalAvgDur > 0 ? globalAvgDur + 'm' : 'â€”'}</div></div>
    <div class="kpi secondary"><div class="label">Active Days</div><div class="value" id="kpiActiveDays">${sortedDays.length}</div></div>
    <div class="kpi secondary"><div class="label">Longest Session</div><div class="value" id="kpiLongest">${globalLongest > 0 ? globalLongest + 'm' : 'â€”'}</div></div>
  </div>

  <!-- Charts row 1: tokens + project split -->
  <div class="charts">
    <div class="chart-card">
      <h2>Daily Token Usage</h2>
      <div class="chart-wrap"><canvas id="tokenChart"></canvas></div>
    </div>
    <div class="chart-card">
      <h2>Cost by Project</h2>
      <div class="chart-wrap"><canvas id="projChart"></canvas></div>
    </div>
  </div>

  <!-- Charts row 2: daily cost + weekly spend -->
  <div class="charts2">
    <div class="section" style="margin-bottom:0">
      <h2>Daily Cost (USD)</h2>
      <div style="position:relative;height:160px;"><canvas id="costChart"></canvas></div>
    </div>
    <div class="section" style="margin-bottom:0">
      <h2>Weekly Spend (USD) <span style="font-weight:400;color:#6e6e73;font-size:11px;">last 12 weeks</span></h2>
      <div style="position:relative;height:160px;"><canvas id="weeklyChart"></canvas></div>
    </div>
  </div>

  <!-- Charts row 3: model breakdown + peak hours heatmap -->
  <div class="charts2" style="margin-top:20px">
    <div class="section" style="margin-bottom:0">
      <h2>Cost by Model</h2>
      <div style="position:relative;height:200px;"><canvas id="modelChart"></canvas></div>
    </div>
    <div class="section" style="margin-bottom:0">
      <h2>Peak Usage Heatmap <span style="font-weight:400;color:#6e6e73;font-size:11px;">cost intensity Â· hour of day Ã— day of week</span></h2>
      <div class="heatmap-wrap" id="heatmapContainer" style="margin-top:8px"></div>
    </div>
  </div>

  <!-- Forecasting cards -->
  <div class="forecast-grid" style="margin-top:20px">
    <div class="forecast-card">
      <div class="label">Rolling 30-Day Cost</div>
      <div class="value">${fmtRolling30}</div>
      <div class="sub">${activeDays30} active days in last 30</div>
    </div>
    <div class="forecast-card">
      <div class="label">Daily Burn Rate</div>
      <div class="value" style="font-size:20px">${fmtDailyBurn}</div>
      <div class="sub">avg over active days</div>
    </div>
    <div class="forecast-card">
      <div class="label">This Month So Far</div>
      <div class="value">${fmtThisMonth}</div>
      <div class="sub">${dayOfMonth} days elapsed</div>
    </div>
    <div class="forecast-card">
      <div class="label">Projected Month-End</div>
      <div class="value">${fmtProjMonth}</div>
      <div class="sub">${daysRemaining} days remaining</div>
    </div>
  </div>

  <!-- Projects table -->
  <div class="section">
    <h2>Projects <small style="font-weight:400;color:#6e6e73;font-size:12px;">â€” click a row to filter</small></h2>
    <div class="table-wrap">
      <table id="projTable">
        <thead><tr>
          <th>Project</th>
          <th class="right">Sessions</th>
          <th class="right">Cost (USD)</th>
          <th class="right">% Total</th>
          <th class="right">Cache Hit%</th>
          <th class="right">$/Turn</th>
          <th class="right">Avg Duration</th>
          <th class="right">Active Days</th>
          <th class="right">Days Ago</th>
          <th>Last Session</th>
        </tr></thead>
        <tbody>${projectRows}</tbody>
      </table>
    </div>
  </div>

  <!-- Sessions table -->
  <div class="section">
    <h2>Sessions <span id="sessionCount" style="font-weight:400;color:#6e6e73;font-size:12px;"></span></h2>
    <div class="filter-row">
      <label>Search:</label>
      <input type="text" id="sessionFilter" placeholder="session id, modelâ€¦" oninput="applyFilters()">
    </div>
    <div class="table-wrap">
      <table id="sessionTable">
        <thead><tr>
          <th>Session ID</th>
          <th>Project</th>
          <th>Model</th>
          <th class="right">Input Tok</th>
          <th class="right">Output Tok</th>
          <th class="right">Cache W</th>
          <th class="right">Cache R</th>
          <th class="right">Cost (USD)</th>
          <th class="right">Turns</th>
          <th class="right">Duration</th>
          <th>Start Time</th>
        </tr></thead>
        <tbody id="sessionBody">${sessionRows}</tbody>
      </table>
    </div>
    <p class="note">Pricing: claude-sonnet: $3/$15 input/output per 1M tokens, cache write $3.75/1M, cache read $0.30/1M. Prices are estimates; verify against your Anthropic invoice.</p>
  </div>

</div>

<script>
// â”€â”€â”€ State â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
let activeProject = null; // null = all
let dateFrom = null;      // 'YYYY-MM-DD' or null
let dateTo   = null;      // 'YYYY-MM-DD' or null

// â”€â”€â”€ Charts (stored for later updates) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const ALL_DAYS   = ${chartLabels};
const ALL_INPUT  = ${chartInput};
const ALL_OUTPUT = ${chartOutput};
const ALL_COST   = ${chartCost};
const PROJ_LABELS = ${projLabels};
const PROJ_COSTS  = ${projCosts};
const CHART_COLORS = ['#0a84ff','#34c759','#ff9f0a','#ff453a','#bf5af2','#5ac8fa','#ffd60a','#30d158','#64d2ff','#ff6b6b','#4ecdc4','#45b7d1','#96ceb4','#ffeaa7','#dfe6e9'];

const WEEKLY_LABELS = ${weeklyLabels};
const WEEKLY_COSTS  = ${weeklyCosts};
const MODEL_LABELS  = ${modelLabels};
const MODEL_COSTS   = ${modelCosts};
const HEATMAP_DATA  = ${heatmapData};

const tokenChart = new Chart(document.getElementById('tokenChart'), {
  type: 'bar',
  data: {
    labels: ALL_DAYS,
    datasets: [
      { label: 'Input Tokens',  data: ALL_INPUT,  backgroundColor: 'rgba(10,132,255,.7)', stack: 'a' },
      { label: 'Output Tokens', data: ALL_OUTPUT, backgroundColor: 'rgba(52,199,89,.7)',  stack: 'a' },
    ]
  },
  options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { x: { stacked: true }, y: { stacked: true } } }
});

const costChart = new Chart(document.getElementById('costChart'), {
  type: 'line',
  data: {
    labels: ALL_DAYS,
    datasets: [{ label: 'Cost USD', data: ALL_COST, borderColor: '#0a84ff', backgroundColor: 'rgba(10,132,255,.1)', fill: true, tension: 0.3, pointRadius: 3 }]
  },
  options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
});

const projChart = new Chart(document.getElementById('projChart'), {
  type: 'doughnut',
  data: {
    labels: PROJ_LABELS,
    datasets: [{ data: PROJ_COSTS, backgroundColor: CHART_COLORS }]
  },
  options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 14 } } } }
});

const weeklyChart = new Chart(document.getElementById('weeklyChart'), {
  type: 'bar',
  data: {
    labels: WEEKLY_LABELS,
    datasets: [{ label: 'Weekly Cost (USD)', data: WEEKLY_COSTS, backgroundColor: 'rgba(255,159,10,.8)', borderRadius: 4 }]
  },
  options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
});

const modelChart = new Chart(document.getElementById('modelChart'), {
  type: 'bar',
  data: {
    labels: MODEL_LABELS,
    datasets: [{ label: 'Cost (USD)', data: MODEL_COSTS, backgroundColor: CHART_COLORS, borderRadius: 4 }]
  },
  options: {
    indexAxis: 'y',
    responsive: true, maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { x: { beginAtZero: true } }
  }
});

// â”€â”€â”€ Heatmap â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function renderHeatmap(matrix) {
  const days  = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const maxVal = Math.max(...matrix.flat(), 0.0001);
  const container = document.getElementById('heatmapContainer');
  let html = '<div class="heatmap-grid">';
  // Hour header
  html += '<div class="heatmap-label"></div>';
  for (let h = 0; h < 24; h++) {
    html += \`<div class="heatmap-hour-label">\${h}</div>\`;
  }
  for (let d = 0; d < 7; d++) {
    html += \`<div class="heatmap-label">\${days[d]}</div>\`;
    for (let h = 0; h < 24; h++) {
      const val = matrix[d][h];
      const alpha = (0.04 + (val / maxVal) * 0.96).toFixed(2);
      html += \`<div class="heatmap-cell" style="background:rgba(10,132,255,\${alpha})" title="\${days[d]} \${h}:00 â€” $\${val.toFixed(3)}"></div>\`;
    }
  }
  html += '</div>';
  container.innerHTML = html;
}
renderHeatmap(HEATMAP_DATA);

// â”€â”€â”€ Data â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const ALL_PROJECT_DATA = ${projectData};

// â”€â”€â”€ Date bounds â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const DATA_MIN_DATE = ALL_DAYS.length ? ALL_DAYS[0] : '';
const DATA_MAX_DATE = ALL_DAYS.length ? ALL_DAYS[ALL_DAYS.length - 1] : '';
(function initDateInputs() {
  document.getElementById('dateFrom').value = DATA_MIN_DATE;
  document.getElementById('dateTo').value   = DATA_MAX_DATE;
  document.getElementById('dateFrom').min   = DATA_MIN_DATE;
  document.getElementById('dateFrom').max   = DATA_MAX_DATE;
  document.getElementById('dateTo').min     = DATA_MIN_DATE;
  document.getElementById('dateTo').max     = DATA_MAX_DATE;
})();

// Totals for "all" view
const TOTALS = {
  costUSD: ${totalCost.toFixed(6)},
  sessions: ${allSessions.length},
  inputTokens: ${totalInput},
  outputTokens: ${totalOutput},
  cacheWriteTokens: ${totalCacheWrite},
  cacheReadTokens: ${totalCacheRead},
  totalTurns: ${globalTurns},
  cacheHitRate: ${globalCacheHit},
  costPerTurn: ${globalTurns > 0 ? (totalCost / globalTurns).toFixed(6) : 0},
  outputInputRatio: ${totalInput > 0 ? (totalOutput / totalInput).toFixed(3) : 0},
  avgSessionDurationMins: ${globalAvgDur},
  longestSessionMins: ${globalLongest},
  activeDays: ${sortedDays.length},
};

// â”€â”€â”€ Project selection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function selectProject(name) {
  activeProject = name;

  // Sync dropdown
  const sel = document.getElementById('projSelect');
  if (sel) sel.value = name || '';

  // Update project table row highlight
  document.querySelectorAll('.proj-row').forEach(r => {
    r.classList.toggle('selected', r.dataset.project === name);
  });

  // Banner
  const banner = document.getElementById('activeBanner');
  if (name) {
    document.getElementById('activeBannerName').textContent = name;
    banner.style.display = 'block';
  } else {
    banner.style.display = 'none';
  }

  refreshAll();
}

// â”€â”€â”€ Date range helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function onDateChange() {
  dateFrom = document.getElementById('dateFrom').value || null;
  dateTo   = document.getElementById('dateTo').value   || null;
  updatePresetHighlight();
  refreshAll();
}

function applyPreset(days) {
  const to = new Date();
  document.getElementById('dateTo').value = to.toISOString().slice(0, 10);
  if (days === 0) {
    document.getElementById('dateFrom').value = DATA_MIN_DATE;
  } else {
    const from = new Date(to - days * 86400000);
    document.getElementById('dateFrom').value = from.toISOString().slice(0, 10);
  }
  dateFrom = document.getElementById('dateFrom').value || null;
  dateTo   = document.getElementById('dateTo').value   || null;
  updatePresetHighlight();
  refreshAll();
}

function updatePresetHighlight() {
  const from = dateFrom, to = dateTo;
  const today = new Date().toISOString().slice(0, 10);
  const diff  = (from && to)
    ? Math.round((new Date(to) - new Date(from)) / 86400000)
    : null;
  document.querySelectorAll('.preset-pill').forEach(el => {
    const d = el.textContent === 'All' ? 0 : parseInt(el.textContent);
    if (el.textContent === 'All') {
      el.classList.toggle('active', from === DATA_MIN_DATE && to >= today);
    } else {
      el.classList.toggle('active', to === today && diff === d);
    }
  });
}

// â”€â”€â”€ Central refresh function â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function getWeekKey(dateStr) {
  const d   = new Date(dateStr + 'T12:00:00');
  const day = d.getDay() || 7;
  d.setDate(d.getDate() + 4 - day);
  const yr  = d.getFullYear();
  const ys  = new Date(yr, 0, 1);
  const wk  = Math.ceil((((d - ys) / 86400000) + 1) / 7);
  return yr + '-W' + String(wk).padStart(2, '0');
}

function refreshAll() {
  const from = dateFrom;
  const to   = dateTo;

  const projects = activeProject
    ? ALL_PROJECT_DATA.filter(p => p.name === activeProject)
    : ALL_PROJECT_DATA;

  // â”€â”€ Aggregate KPIs from session summaries â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  let cost = 0, inputTok = 0, outputTok = 0, cacheW = 0, cacheR = 0;
  let turns = 0, sessions = 0;
  const activeDaysSet = new Set();
  const durations = [];
  const modelCostMap = {};
  const projCostMap  = {};
  const weekCostMap  = {};

  for (const p of projects) {
    for (const s of (p.sessionsSummary || [])) {
      if (!s.date) continue;
      if (from && s.date < from) continue;
      if (to   && s.date > to)   continue;
      cost      += s.costUSD;
      inputTok  += s.inputTokens;
      outputTok += s.outputTokens;
      cacheW    += s.cacheWriteTokens;
      cacheR    += s.cacheReadTokens;
      turns     += s.turnCount;
      sessions++;
      activeDaysSet.add(s.date);
      if (s.durationMins > 0) durations.push(s.durationMins);
      if (s.model) modelCostMap[s.model] = (modelCostMap[s.model] || 0) + s.costUSD;
      projCostMap[p.name] = (projCostMap[p.name] || 0) + s.costUSD;
      const wk = getWeekKey(s.date);
      weekCostMap[wk] = (weekCostMap[wk] || 0) + s.costUSD;
    }
  }

  const avgDur    = durations.length ? Math.round(durations.reduce((a,b)=>a+b,0)/durations.length) : 0;
  const longest   = durations.length ? Math.max(...durations) : 0;
  const cacheHit  = (inputTok + cacheR) > 0 ? cacheR / (inputTok + cacheR) * 100 : 0;
  const cptVal    = turns > 0 ? cost / turns : 0;
  const oiRatio   = inputTok > 0 ? outputTok / inputTok : 0;

  updateKPIs({
    costUSD: cost, sessions, inputTokens: inputTok, outputTokens: outputTok,
    cacheWriteTokens: cacheW, cacheReadTokens: cacheR,
    cacheHitRate: cacheHit, costPerTurn: cptVal, outputInputRatio: oiRatio,
    avgSessionDurationMins: avgDur, longestSessionMins: longest,
    activeDays: activeDaysSet.size, totalTurns: turns,
  });

  // â”€â”€ Charts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Daily charts: filter ALL_DAYS by date range, then merge dailyStats for selected projects
  const filtDays = ALL_DAYS.filter(d => (!from || d >= from) && (!to || d <= to));
  const dInput = {}, dOutput = {}, dCost = {};
  for (const p of projects) {
    for (const d of filtDays) {
      const ds = p.dailyStats[d] || {};
      dInput[d]  = (dInput[d]  || 0) + (ds.inputTokens  || 0);
      dOutput[d] = (dOutput[d] || 0) + (ds.outputTokens || 0);
      dCost[d]   = (dCost[d]   || 0) + (ds.costUSD      || 0);
    }
  }

  tokenChart.data.labels           = filtDays;
  tokenChart.data.datasets[0].data = filtDays.map(d => dInput[d]  || 0);
  tokenChart.data.datasets[1].data = filtDays.map(d => dOutput[d] || 0);
  tokenChart.update();

  costChart.data.labels           = filtDays;
  costChart.data.datasets[0].data = filtDays.map(d => +(dCost[d] || 0).toFixed(4));
  costChart.update();

  // Project doughnut
  if (activeProject) {
    projChart.data.labels                      = [activeProject];
    projChart.data.datasets[0].data            = [+cost.toFixed(4)];
    projChart.data.datasets[0].backgroundColor = ['#0a84ff'];
  } else {
    const pNames = Object.keys(projCostMap);
    projChart.data.labels                      = pNames;
    projChart.data.datasets[0].data            = pNames.map(n => +projCostMap[n].toFixed(4));
    projChart.data.datasets[0].backgroundColor = CHART_COLORS;
  }
  projChart.update();

  // Weekly chart: last 12 weeks in range
  const filtWks = Object.keys(weekCostMap).sort().slice(-12);
  weeklyChart.data.labels           = filtWks;
  weeklyChart.data.datasets[0].data = filtWks.map(w => +weekCostMap[w].toFixed(4));
  weeklyChart.update();

  // Model chart
  const mdNames = Object.keys(modelCostMap).sort((a,b) => modelCostMap[b] - modelCostMap[a]);
  modelChart.data.labels           = mdNames.map(m => m.split('-').slice(-2).join('-'));
  modelChart.data.datasets[0].data = mdNames.map(m => +modelCostMap[m].toFixed(4));
  modelChart.update();

  // Session table and count
  applyFilters();
}

function updateKPIs(d) {
  const fmtK = v => v >= 1e6 ? (v/1e6).toFixed(2)+'M' : v >= 1000 ? (v/1000).toFixed(1)+'K' : String(v);
  document.getElementById('kpiCost').textContent     = '$' + d.costUSD.toFixed(4);
  document.getElementById('kpiSessions').textContent = String(d.sessions);
  document.getElementById('kpiInput').textContent    = fmtK(d.inputTokens);
  document.getElementById('kpiOutput').textContent   = fmtK(d.outputTokens);
  document.getElementById('kpiCacheW').textContent   = fmtK(d.cacheWriteTokens);
  document.getElementById('kpiCacheR').textContent   = fmtK(d.cacheReadTokens);
  // Row 2 â€” efficiency
  const cacheHit = d.cacheHitRate !== undefined
    ? d.cacheHitRate
    : ((d.inputTokens + d.cacheReadTokens) > 0 ? d.cacheReadTokens / (d.inputTokens + d.cacheReadTokens) * 100 : 0);
  const turns = d.totalTurns || 0;
  const costPerTurn = d.costPerTurn !== undefined ? d.costPerTurn : (turns > 0 ? d.costUSD / turns : 0);
  const oiRatio = d.outputInputRatio !== undefined ? d.outputInputRatio : (d.inputTokens > 0 ? d.outputTokens / d.inputTokens : 0);
  document.getElementById('kpiCacheHit').textContent    = (+cacheHit).toFixed(1) + '%';
  document.getElementById('kpiCostPerTurn').textContent = costPerTurn > 0 ? '$' + (+costPerTurn).toFixed(4) : 'â€”';
  document.getElementById('kpiOIRatio').textContent     = oiRatio > 0 ? (+oiRatio).toFixed(2) : 'â€”';
  document.getElementById('kpiAvgDur').textContent      = d.avgSessionDurationMins > 0 ? d.avgSessionDurationMins + 'm' : 'â€”';
  document.getElementById('kpiActiveDays').textContent  = String(d.activeDays || 0);
  document.getElementById('kpiLongest').textContent     = d.longestSessionMins > 0 ? d.longestSessionMins + 'm' : 'â€”';
}

// â”€â”€â”€ Session filtering â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function applyFilters() {
  const q    = document.getElementById('sessionFilter').value.toLowerCase();
  const from = dateFrom;
  const to   = dateTo;
  let visible = 0;
  document.querySelectorAll('#sessionBody tr').forEach(r => {
    const projMatch = !activeProject || r.dataset.project === activeProject;
    const dateVal   = r.dataset.date || '';
    const dateMatch = (!from || dateVal >= from) && (!to || dateVal <= to);
    const textMatch = !q || r.innerText.toLowerCase().includes(q);
    const show = projMatch && dateMatch && textMatch;
    r.style.display = show ? '' : 'none';
    if (show) visible++;
  });
  updateSessionCount(visible);
}

function updateSessionCount(n) {
  const rows = document.querySelectorAll('#sessionBody tr');
  const total = rows.length;
  const vis   = n !== undefined ? n : [...rows].filter(r => r.style.display !== 'none').length;
  const el = document.getElementById('sessionCount');
  if (el) el.textContent = vis === total ? '(top 500 by cost)' : '(' + vis + ' of ' + total + ' shown)';
}

// Init
dateFrom = DATA_MIN_DATE || null;
dateTo   = DATA_MAX_DATE || null;
updatePresetHighlight();
refreshAll();
<\/script>
</body>
</html>`;

  return html;
}

// ─── Entry point ─────────────────────────────────────────────────────────────
if (SERVE_MODE) {
  const http = require('http');
  const server = http.createServer((req, res) => {
    if (req.url !== '/' && req.url !== '/dashboard') {
      res.writeHead(404); res.end('Not found'); return;
    }
    try {
      const html = buildHtml();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
                           'Cache-Control': 'no-store' });
      res.end(html);
      console.log(`[${new Date().toLocaleTimeString()}] Served fresh dashboard`);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Error building dashboard:\n' + err.stack);
      console.error('Build error:', err);
    }
  });
  server.listen(SERVE_PORT, '127.0.0.1', () => {
    const url = `http://localhost:${SERVE_PORT}/`;
    console.log(`\n🚀 Live dashboard server running at ${url}`);
    console.log('   Every browser refresh re-scans your Claude sessions.');
    console.log('   Press Ctrl+C to stop.\n');
    const { exec } = require('child_process');
    const cmd = process.platform === 'win32' ? `start "" "${url}"`
      : process.platform === 'darwin' ? `open "${url}"`
      : `xdg-open "${url}"`;
    exec(cmd);
  });
} else {
  const html = buildHtml();
  fs.writeFileSync(OUTPUT_FILE, html, 'utf8');
  console.log(`\nDashboard written to: ${OUTPUT_FILE}`);
  if (AUTO_OPEN) {
    const { exec } = require('child_process');
    const cmd = process.platform === 'win32' ? `start "" "${OUTPUT_FILE}"`
      : process.platform === 'darwin' ? `open "${OUTPUT_FILE}"`
      : `xdg-open "${OUTPUT_FILE}"`;
    exec(cmd);
  }
}
