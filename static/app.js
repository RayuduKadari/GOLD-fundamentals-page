(() => {
  const AUTO_REFRESH_SECONDS = 60;

  let nextSyncAt = Date.now() + AUTO_REFRESH_SECONDS * 1000;
  let pausedRemainingSeconds = AUTO_REFRESH_SECONDS;
  let autoEnabled = true;
  let isFetching = false;
  let timerId = null;
  const syncHistory = [];

  const el = {
    statusDot: document.getElementById("statusDot"),
    statusText: document.getElementById("statusText"),
    countdownText: document.getElementById("countdownText"),
    countdownBar: document.getElementById("countdownBar"),
    toggleAutoBtn: document.getElementById("toggleAutoBtn"),
    refreshNowBtn: document.getElementById("refreshNowBtn"),
    lastUpdated: document.getElementById("lastUpdated"),
    fetchLatency: document.getElementById("fetchLatency"),
    coverageText: document.getElementById("coverageText"),
    feedWarningBadge: document.getElementById("feedWarningBadge"),
    spotSource: document.getElementById("spotSource"),
    spotPrice: document.getElementById("spotPrice"),
    spotChange: document.getElementById("spotChange"),
    spotBbo: document.getElementById("spotBbo"),
    goldMainChart: document.getElementById("goldMainChart"),
    futuresPrice: document.getElementById("futuresPrice"),
    efpBasis: document.getElementById("efpBasis"),
    silverPrice: document.getElementById("silverPrice"),
    goldSilverRatio: document.getElementById("goldSilverRatio"),
    compositeBiasPill: document.getElementById("compositeBiasPill"),
    compositeGauge: document.getElementById("compositeGauge"),
    bullCount: document.getElementById("bullCount"),
    neutCount: document.getElementById("neutCount"),
    bearCount: document.getElementById("bearCount"),
    summaryNarrative: document.getElementById("summaryNarrative"),
    summationChips: document.getElementById("summationChips"),
    driversGrid: document.getElementById("driversGrid"),
    crossAssetBody: document.getElementById("crossAssetBody"),
    macroGrid: document.getElementById("macroGrid"),
    cotDateTag: document.getElementById("cotDateTag"),
    cotContent: document.getElementById("cotContent"),
    newsToneBadge: document.getElementById("newsToneBadge"),
    newsList: document.getElementById("newsList"),
    syncCountTag: document.getElementById("syncCountTag"),
    syncLogList: document.getElementById("syncLogList"),
    diagnosticsCard: document.getElementById("diagnosticsCard"),
    errorList: document.getElementById("errorList"),
  };

  function safeUrl(url) {
    try {
      const parsed = new URL(String(url || ""), window.location.origin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch (_err) {
      // Ignore malformed URLs
    }
    return "#";
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNum(val, decimals = 2, prefix = "", suffix = "") {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
    const num = Number(val);
    return `${prefix}${num.toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}${suffix}`;
  }

  function fmtSigned(val, decimals = 2, prefix = "", suffix = "") {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
    const num = Number(val);
    const sign = num > 0 ? "+" : num < 0 ? "-" : "";
    return `${sign}${prefix}${Math.abs(num).toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}${suffix}`;
  }

  function signClass(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "neu";
    if (Number(val) > 0) return "pos";
    if (Number(val) < 0) return "neg";
    return "neu";
  }

  function biasSlug(bias) {
    return String(bias || "neutral").toLowerCase().replace(/\s+/g, "-");
  }

  function buildSparklineSvg(values, width = 100, height = 34, color = "#f0b90b", fillArea = false) {
    const clean = (values || []).filter((v) => typeof v === "number" && Number.isFinite(v));
    if (clean.length < 2) {
      return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}"><line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}" stroke="#2a3347" stroke-width="1.5" stroke-dasharray="3 3"/></svg>`;
    }
    const min = Math.min(...clean);
    const max = Math.max(...clean);
    const span = max - min || 1;
    const pad = 3;
    const pts = clean.map((v, idx) => {
      const x = (idx / (clean.length - 1)) * width;
      const y = height - pad - ((v - min) / span) * (height - pad * 2);
      return [x, y];
    });
    const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const areaPath = `${linePath} L${width},${height} L0,${height} Z`;
    const gradId = `g_${Math.random().toString(36).slice(2, 9)}`;
    return `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" preserveAspectRatio="none">
        ${fillArea ? `
          <defs>
            <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${color}" stop-opacity="0.32" />
              <stop offset="100%" stop-color="${color}" stop-opacity="0.0" />
            </linearGradient>
          </defs>
          <path d="${areaPath}" fill="url(#${gradId})" />
        ` : ""}
        <path d="${linePath}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    `;
  }

  function buildGaugeSvg(score) {
    const clamped = Math.max(-100, Math.min(100, Number(score) || 0));
    // Map -100..+100 -> -90deg..+90deg
    const angleDeg = (clamped / 100) * 90;
    const angleRad = ((angleDeg - 90) * Math.PI) / 180;
    const cx = 95;
    const cy = 96;
    const r = 72;
    const nx = cx + (r - 12) * Math.cos(angleRad);
    const ny = cy + (r - 12) * Math.sin(angleRad);
    const scoreColor = clamped >= 12 ? "#22c55e" : clamped <= -12 ? "#ef4444" : "#94a3b8";

    return `
      <svg viewBox="0 0 190 124" width="100%" height="124">
        <defs>
          <linearGradient id="gaugeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#ef4444" />
            <stop offset="50%" stop-color="#94a3b8" />
            <stop offset="100%" stop-color="#22c55e" />
          </linearGradient>
        </defs>
        <path d="M 23 96 A 72 72 0 0 1 167 96" fill="none" stroke="#232c40" stroke-width="14" stroke-linecap="round" />
        <path d="M 23 96 A 72 72 0 0 1 167 96" fill="none" stroke="url(#gaugeGrad)" stroke-width="10" stroke-linecap="round" opacity="0.85" />
        <line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="#f8fafc" stroke-width="3" stroke-linecap="round" />
        <circle cx="${cx}" cy="${cy}" r="6" fill="#f0b90b" />
        <text x="${cx}" y="74" text-anchor="middle" fill="${scoreColor}" font-size="22" font-weight="800">${clamped > 0 ? "+" : ""}${clamped.toFixed(1)}</text>
        <text x="20" y="116" text-anchor="middle" fill="#8b95ab" font-size="10">-100</text>
        <text x="${cx}" y="116" text-anchor="middle" fill="#8b95ab" font-size="10">0</text>
        <text x="170" y="116" text-anchor="middle" fill="#8b95ab" font-size="10">+100</text>
      </svg>
    `;
  }

  function renderGoldHeadline(data) {
    const g = data.goldHeadline || {};
    el.spotSource.textContent = g.spotSource || "Unavailable";
    el.spotPrice.textContent = fmtNum(g.spotPrice, 2, "$");
    const cls = signClass(g.spotChange);
    el.spotChange.className = `spot-change ${cls}`;
    if (g.spotChange !== null && g.spotChange !== undefined) {
      el.spotChange.textContent = `${fmtSigned(g.spotChange, 2, "$")} (${fmtSigned(g.spotChangePct, 2, "", "%")})`;
    } else {
      el.spotChange.textContent = "—";
    }

    if (g.bid != null && g.ask != null) {
      const spread = g.ask - g.bid;
      el.spotBbo.textContent = `Bid ${fmtNum(g.bid, 2, "$")} · Ask ${fmtNum(g.ask, 2, "$")} · Spread ${fmtNum(spread, 2, "$")}`;
    } else {
      el.spotBbo.textContent = "Institutional BBO: —";
    }

    const seriesVals = (g.series || []).map((pt) => pt.v);
    const chartColor = cls === "neg" ? "#ef4444" : "#f0b90b";
    el.goldMainChart.innerHTML = buildSparklineSvg(seriesVals, 300, 92, chartColor, true);

    el.futuresPrice.textContent = fmtNum(g.futuresPrice, 2, "$");
    el.efpBasis.textContent = fmtSigned(g.efpBasis, 2, "$");
    el.efpBasis.className = `val ${signClass(g.efpBasis)}`;
    el.silverPrice.textContent = fmtNum(g.silverPrice, 2, "$");
    el.goldSilverRatio.textContent = g.goldSilverRatio != null ? `${fmtNum(g.goldSilverRatio, 2)}x` : "—";
  }

  function renderSummary(data) {
    const summary = data.summary || {};
    const score = summary.compositeScore ?? 0;
    const bias = summary.compositeBias || "Neutral";
    el.compositeBiasPill.textContent = bias;
    el.compositeBiasPill.className = `bias-pill ${biasSlug(bias)}`;
    el.compositeGauge.innerHTML = buildGaugeSvg(score);

    const counts = summary.counts || {};
    el.bullCount.textContent = `${counts.bullish ?? 0} Bullish`;
    el.neutCount.textContent = `${counts.neutral ?? 0} Neutral`;
    el.bearCount.textContent = `${counts.bearish ?? 0} Bearish`;
    el.summaryNarrative.textContent = summary.narrative || "No summary available.";
    el.coverageText.textContent = `${summary.coverageCount ?? 0} / ${summary.expectedPillars ?? 8}`;

    const signals = summary.signals || [];
    if (signals.length) {
      el.summationChips.innerHTML = signals
        .map((s) => {
          const contrib = s.contribution !== undefined
            ? Number(s.contribution)
            : (Number(s.score || 0) * Number(s.weightPct || 0)) / 100;
          const cCls = signClass(contrib);
          return `<span class="sum-chip">${escapeHtml(s.name.split(" (")[0])}: <strong class="${cCls}">${fmtSigned(contrib, 1)} pts</strong></span>`;
        })
        .join("");
    } else {
      el.summationChips.innerHTML = "";
    }

    if (!signals.length) {
      el.driversGrid.innerHTML = `<p class="empty-msg">No fundamental drivers available yet.</p>`;
      return;
    }

    el.driversGrid.innerHTML = signals
      .map((s) => {
        const sVal = Number(s.score) || 0;
        const contrib = s.contribution !== undefined
          ? Number(s.contribution)
          : (sVal * Number(s.weightPct || 0)) / 100;
        const absWidth = Math.min(50, Math.abs(sVal) / 2);
        const leftPct = sVal >= 0 ? 50 : 50 - absWidth;
        const barColor = sVal >= 12 ? "var(--bull)" : sVal <= -12 ? "var(--bear)" : "var(--neut)";
        const scoreCls = sVal >= 12 ? "pos" : sVal <= -12 ? "neg" : "neu";
        return `
          <div class="driver-card">
            <div class="driver-top">
              <div>
                <div class="driver-cat">${escapeHtml(s.category)}</div>
                <div class="driver-name">${escapeHtml(s.name)}</div>
              </div>
              <span class="driver-weight">${fmtNum(s.weightPct, 0, "", "%")} wt (${fmtSigned(contrib, 1)})</span>
            </div>
            <div class="driver-metrics">
              <span class="driver-val">${escapeHtml(s.value)}</span>
              <span class="driver-delta">${escapeHtml(s.delta)}</span>
            </div>
            <div class="score-bar-wrap">
              <div class="score-track">
                <div class="score-center-mark"></div>
                <div class="score-fill" style="left:${leftPct}%;width:${absWidth}%;background:${barColor};"></div>
              </div>
              <span class="score-num ${scoreCls}">${sVal > 0 ? "+" : ""}${sVal.toFixed(0)}</span>
            </div>
            <p class="driver-rationale">${escapeHtml(s.rationale)}</p>
            <div class="driver-foot">
              <span>${escapeHtml(s.source)}</span>
              <span>${escapeHtml(s.freshness)}</span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderCrossAssets(data) {
    const markets = data.markets || {};
    const order = [
      { sym: "DX-Y.NYB", prefix: "", suffix: "", dec: 2 },
      { sym: "^TNX", prefix: "", suffix: "%", dec: 2 },
      { sym: "^IRX", prefix: "", suffix: "%", dec: 2 },
      { sym: "TIP", prefix: "$", suffix: "", dec: 2 },
      { sym: "^VIX", prefix: "", suffix: "", dec: 2 },
      { sym: "^GSPC", prefix: "", suffix: "", dec: 2 },
      { sym: "CL=F", prefix: "$", suffix: "", dec: 2 },
      { sym: "GLD", prefix: "$", suffix: "", dec: 2 },
      { sym: "GDX", prefix: "$", suffix: "", dec: 2 },
      { sym: "SI=F", prefix: "$", suffix: "", dec: 2 },
    ];

    const rows = order
      .map((item) => {
        const q = markets[item.sym];
        if (!q) {
          return `<tr><td><span class="asset-name">${escapeHtml(item.sym)}</span></td><td colspan="3" class="neu">Unavailable</td></tr>`;
        }
        const cls = signClass(q.changePct);
        const color = cls === "pos" ? "#22c55e" : cls === "neg" ? "#ef4444" : "#94a3b8";
        const vals = (q.series || []).map((pt) => pt.v);
        return `
          <tr>
            <td>
              <span class="asset-name">${escapeHtml(q.label || q.shortName || item.sym)}</span>
              <span class="asset-sym">${escapeHtml(item.sym)}</span>
            </td>
            <td><strong>${fmtNum(q.price, item.dec, item.prefix, item.suffix)}</strong></td>
            <td class="${cls}">${fmtSigned(q.changePct, 2, "", "%")}</td>
            <td style="width:110px;">${buildSparklineSvg(vals, 100, 28, color, false)}</td>
          </tr>
        `;
      })
      .join("");
    el.crossAssetBody.innerHTML = rows;
  }

  function renderMacro(data) {
    const macro = data.macro || {};
    const derived = data.derivedMacro || {};
    const items = [
      {
        title: "10Y TIPS Real Yield",
        val: fmtNum((macro.REAL10Y || {}).value, 2, "", "%"),
        sub: `d/d ${fmtSigned((macro.REAL10Y || {}).delta, 2, "", "%")} · ${(macro.REAL10Y || {}).date || "—"}`,
        history: ((macro.REAL10Y || {}).history || []).map((h) => h.value),
        color: "#f0b90b",
      },
      {
        title: "10Y Breakeven Inflation",
        val: fmtNum((macro.BREAKEVEN10Y || {}).value, 2, "", "%"),
        sub: `d/d ${fmtSigned((macro.BREAKEVEN10Y || {}).delta, 2, "", "%")} · ${(macro.BREAKEVEN10Y || {}).date || "—"}`,
        history: ((macro.BREAKEVEN10Y || {}).history || []).map((h) => h.value),
        color: "#38bdf8",
      },
      {
        title: "1M T-Bill (Policy Anchor)",
        val: fmtNum((macro.NOM1M || {}).value, 2, "", "%"),
        sub: `d/d ${fmtSigned((macro.NOM1M || {}).delta, 2, "", "%")} · ${(macro.NOM1M || {}).date || "—"}`,
        history: ((macro.NOM1M || {}).history || []).map((h) => h.value),
        color: "#a78bfa",
      },
      {
        title: "US 2s10s Yield Curve",
        val: fmtSigned(derived.curve2s10s, 2, "", "%"),
        sub: `10Y ${fmtNum((macro.NOM10Y || {}).value, 2, "", "%")} vs 2Y ${fmtNum((macro.NOM2Y || {}).value, 2, "", "%")}`,
        history: ((macro.NOM10Y || {}).history || []).map((h) => h.value),
        color: "#22c55e",
      },
      {
        title: "US CPI Inflation (YoY)",
        val: fmtNum((macro.CPI_HEADLINE || {}).yoyPct, 2, "", "%"),
        sub: `m/m ${fmtSigned((macro.CPI_HEADLINE || {}).momPct, 2, "", "%")} · ${(macro.CPI_HEADLINE || {}).date || "—"}`,
        history: ((macro.CPI_HEADLINE || {}).history || []).map((h) => h.value),
        color: "#fb923c",
      },
      {
        title: "US Core CPI (YoY)",
        val: fmtNum((macro.CPI_CORE || {}).yoyPct, 2, "", "%"),
        sub: `m/m ${fmtSigned((macro.CPI_CORE || {}).momPct, 2, "", "%")} · ${(macro.CPI_CORE || {}).date || "—"}`,
        history: ((macro.CPI_CORE || {}).history || []).map((h) => h.value),
        color: "#f472b6",
      },
    ];

    el.macroGrid.innerHTML = items
      .map(
        (m) => `
        <div class="macro-card">
          <div>
            <div class="macro-title">${escapeHtml(m.title)}</div>
            <div class="macro-val">${escapeHtml(m.val)}</div>
            <div class="macro-sub">${escapeHtml(m.sub)}</div>
          </div>
          <div class="macro-spark">${buildSparklineSvg(m.history, 92, 36, m.color, true)}</div>
        </div>
      `
      )
      .join("");
  }

  function renderCot(data) {
    const cot = data.cot || {};
    const latest = cot.latest;
    if (!latest) {
      el.cotDateTag.textContent = "Unavailable";
      el.cotContent.innerHTML = `<p class="empty-msg">CFTC COT positioning data could not be loaded.</p>`;
      return;
    }

    el.cotDateTag.textContent = `Report: ${latest.date || "Weekly"}`;
    const wow = cot.wowNetSpecChange;
    const hist = cot.history || [];
    const maxAbs = Math.max(1, ...hist.map((h) => Math.abs(h.netSpeculative || 0)));

    const barsHtml = hist
      .map((h) => {
        const val = h.netSpeculative || 0;
        const pct = Math.max(8, Math.round((Math.abs(val) / maxAbs) * 100));
        const barColor = val >= 0 ? "var(--gold)" : "var(--bear)";
        return `
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:0.75rem;">
            <span style="width:78px;color:var(--muted);font-variant-numeric:tabular-nums;">${escapeHtml(h.date)}</span>
            <div style="flex:1;height:8px;background:#252e42;border-radius:999px;overflow:hidden;">
              <div style="width:${pct}%;height:100%;background:${barColor};border-radius:999px;"></div>
            </div>
            <span style="width:74px;text-align:right;font-weight:700;font-variant-numeric:tabular-nums;">${fmtNum(val, 0)}</span>
          </div>
        `;
      })
      .join("");

    el.cotContent.innerHTML = `
      <div class="cot-kpis">
        <div class="mini-kpi">
          <span class="label">Non-Comm Net Long</span>
          <span class="val">${fmtNum(latest.netSpeculative, 0)}</span>
        </div>
        <div class="mini-kpi">
          <span class="label">W/W Spec Change</span>
          <span class="val ${signClass(wow)}">${fmtSigned(wow, 0)}</span>
        </div>
        <div class="mini-kpi">
          <span class="label">Open Interest</span>
          <span class="val">${fmtNum(latest.openInterest, 0)}</span>
        </div>
      </div>
      <div class="cot-chart-box">
        <div style="font-size:0.74rem;color:var(--muted);margin-bottom:8px;">6-Week Speculative Net Positioning (Contracts)</div>
        ${barsHtml}
      </div>
    `;
  }

  function renderNews(data) {
    const news = data.news || {};
    const items = news.items || [];
    const avg = news.averageSentiment;
    el.newsToneBadge.textContent = avg !== undefined ? `Avg Tone: ${fmtSigned(avg, 2)}` : "Sentiment: —";

    if (!items.length) {
      el.newsList.innerHTML = `<p class="empty-msg">No live Gold/Macro headlines fetched.</p>`;
      return;
    }

    el.newsList.innerHTML = items
      .map((n) => {
        const slug = biasSlug(n.sentiment);
        return `
          <a class="news-item" href="${escapeHtml(safeUrl(n.link))}" target="_blank" rel="noopener noreferrer">
            <div>
              <div class="news-title">${escapeHtml(n.title)}</div>
              <div class="news-meta">${escapeHtml(n.publisher)} · ${escapeHtml(n.pubDate)}</div>
            </div>
            <span class="sent-tag ${slug}">${escapeHtml(n.sentiment)}</span>
          </a>
        `;
      })
      .join("");
  }

  function renderErrors(data) {
    const errors = data.errors || [];
    if (!errors.length) {
      el.feedWarningBadge.classList.add("hidden");
      el.diagnosticsCard.classList.add("hidden");
      return;
    }
    el.feedWarningBadge.textContent = `${errors.length} feed notice${errors.length > 1 ? "s" : ""}`;
    el.feedWarningBadge.classList.remove("hidden");
    el.diagnosticsCard.classList.remove("hidden");
    el.errorList.innerHTML = errors
      .map((e) => `<li><strong>${escapeHtml(e.feed)}:</strong> ${escapeHtml(e.error)}</li>`)
      .join("");
  }

  function setStatus(mode, text) {
    el.statusDot.className = `dot ${mode}`;
    el.statusText.textContent = text;
  }

  async function refreshDashboard(force = true) {
    if (isFetching) return;
    isFetching = true;
    el.refreshNowBtn.disabled = true;
    setStatus("syncing", "SYNCING");

    try {
      const url = force ? "/api/dashboard?force=1" : "/api/dashboard";
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = await resp.json();

      renderGoldHeadline(data);
      renderSummary(data);
      renderCrossAssets(data);
      renderMacro(data);
      renderCot(data);
      renderNews(data);
      renderErrors(data);

      const dtObj = data.timestampUtc ? new Date(data.timestampUtc) : new Date();
      el.lastUpdated.textContent = dtObj.toLocaleTimeString();
      el.fetchLatency.textContent = `${data.fetchDurationMs ?? "—"} ms`;

      const coverage = (data.summary || {}).coverageCount || 0;
      setStatus(coverage > 0 ? "live" : "error", coverage > 0 ? "LIVE · 1M SYNC" : "NO FEEDS");

      syncHistory.unshift({
        time: dtObj.toLocaleTimeString(),
        spot: (data.goldHeadline || {}).spotPrice,
        score: (data.summary || {}).compositeScore,
        latency: data.fetchDurationMs,
      });
      if (syncHistory.length > 8) syncHistory.pop();
      el.syncCountTag.textContent = `${syncHistory.length} tick${syncHistory.length === 1 ? "" : "s"}`;
      el.syncLogList.innerHTML = syncHistory
        .map(
          (tick) => `
          <div class="sync-tick">
            <span class="sync-tick-time">${escapeHtml(tick.time)}</span>
            <span class="sync-tick-vals">${fmtNum(tick.spot, 2, "$")} · <span class="${signClass(tick.score)}">${fmtSigned(tick.score, 1)}</span></span>
            <span class="sync-tick-time">${escapeHtml(tick.latency ?? "—")} ms</span>
          </div>
        `
        )
        .join("");
    } catch (err) {
      setStatus("error", "OFFLINE / ERROR");
      el.summaryNarrative.textContent = `Could not reach local dashboard backend (${err.message}).`;
    } finally {
      isFetching = false;
      el.refreshNowBtn.disabled = false;
      nextSyncAt = Date.now() + AUTO_REFRESH_SECONDS * 1000;
      pausedRemainingSeconds = AUTO_REFRESH_SECONDS;
      updateCountdownUi();
    }
  }

  function getSecondsLeft() {
    if (!autoEnabled) return pausedRemainingSeconds;
    return Math.max(0, Math.ceil((nextSyncAt - Date.now()) / 1000));
  }

  function updateCountdownUi() {
    const secs = getSecondsLeft();
    el.countdownText.textContent = autoEnabled ? `${secs}s` : "Paused";
    const pct = autoEnabled ? (secs / AUTO_REFRESH_SECONDS) * 100 : 0;
    el.countdownBar.style.width = `${pct}%`;
  }

  function startCountdown() {
    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
      if (!autoEnabled || isFetching) return;
      const secs = getSecondsLeft();
      if (secs <= 0) {
        refreshDashboard(true);
      } else {
        updateCountdownUi();
      }
    }, 1000);
  }

  el.toggleAutoBtn.addEventListener("click", () => {
    if (autoEnabled) {
      pausedRemainingSeconds = getSecondsLeft();
      autoEnabled = false;
    } else {
      autoEnabled = true;
      nextSyncAt = Date.now() + pausedRemainingSeconds * 1000;
    }
    el.toggleAutoBtn.textContent = autoEnabled ? "Pause Auto" : "Resume Auto";
    updateCountdownUi();
  });

  el.refreshNowBtn.addEventListener("click", () => {
    refreshDashboard(true);
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && autoEnabled && !isFetching && getSecondsLeft() <= 0) {
      refreshDashboard(true);
    }
  });

  updateCountdownUi();
  startCountdown();
  refreshDashboard(false);
})();
