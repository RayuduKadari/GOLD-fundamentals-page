(() => {
  const AUTO_REFRESH_SECONDS = 60;
  const STORAGE_KEYS = {
    theme: "gold_dash_theme_v1",
    weights: "gold_dash_weights_v1",
    alerts: "gold_dash_alerts_v1",
    wsTab: "gold_dash_ws_tab_v2",
  };

  const DEFAULT_WEIGHTS = {
    real_yield: 25,
    dxy: 20,
    inflation: 15,
    yield_curve: 10,
    risk_sentiment: 10,
    etf_miners: 8,
    cot_positioning: 6,
    news_sentiment: 6,
  };

  const WEIGHT_PRESETS = {
    default: { ...DEFAULT_WEIGHTS },
    rates_usd: {
      real_yield: 35,
      dxy: 30,
      inflation: 10,
      yield_curve: 10,
      risk_sentiment: 5,
      etf_miners: 4,
      cot_positioning: 3,
      news_sentiment: 3,
    },
    inflation_haven: {
      real_yield: 18,
      dxy: 12,
      inflation: 28,
      yield_curve: 6,
      risk_sentiment: 20,
      etf_miners: 6,
      cot_positioning: 5,
      news_sentiment: 5,
    },
    equal: {
      real_yield: 12.5,
      dxy: 12.5,
      inflation: 12.5,
      yield_curve: 12.5,
      risk_sentiment: 12.5,
      etf_miners: 12.5,
      cot_positioning: 12.5,
      news_sentiment: 12.5,
    },
  };

  let nextSyncAt = Date.now() + AUTO_REFRESH_SECONDS * 1000;
  let pausedRemainingSeconds = AUTO_REFRESH_SECONDS;
  let autoEnabled = true;
  let isFetching = false;
  let timerId = null;
  let toastTimer = null;

  let latestData = null;
  let activeCalFilter = "all";
  let activeNewsFilter = "signal";
  let simInitialized = false;

  const alertHistory = [];
  const triggeredAlertFlags = new Set();

  let customWeights = loadJsonStorage(STORAGE_KEYS.weights, { ...DEFAULT_WEIGHTS });
  let alertConfig = loadJsonStorage(STORAGE_KEYS.alerts, {
    spotAbove: "",
    spotBelow: "",
    scoreAbove: "",
    scoreBelow: "",
    sound: true,
    browserNotif: false,
  });

  let simState = {
    realYield: 2.0,
    dxyLevel: 103.0,
    dxyChgPct: 0.0,
    breakeven: 2.25,
    vix: 18.0,
    newsTone: 0.0,
  };

  const el = {
    themeColorMeta: document.getElementById("themeColorMeta"),
    sessionPill: document.getElementById("sessionPill"),
    sessionSub: document.getElementById("sessionSub"),
    topCatalystBtn: document.getElementById("topCatalystBtn"),
    statusPill: document.getElementById("statusPill"),
    statusDot: document.getElementById("statusDot"),
    statusText: document.getElementById("statusText"),
    statusMeta: document.getElementById("statusMeta"),
    wsPill: document.getElementById("wsPill"),
    wsText: document.getElementById("wsText"),
    countdownText: document.getElementById("countdownText"),
    countdownBar: document.getElementById("countdownBar"),
    toggleAutoBtn: document.getElementById("toggleAutoBtn"),
    refreshNowBtn: document.getElementById("refreshNowBtn"),
    copyBriefBtn: document.getElementById("copyBriefBtn"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    themeToggleBtn: document.getElementById("themeToggleBtn"),
    alertBanner: document.getElementById("alertBanner"),
    alertBannerText: document.getElementById("alertBannerText"),
    dismissAlertBtn: document.getElementById("dismissAlertBtn"),
    customWeightBadge: document.getElementById("customWeightBadge"),
    feedWarningBadge: document.getElementById("feedWarningBadge"),
    spotSource: document.getElementById("spotSource"),
    spotPrice: document.getElementById("spotPrice"),
    spotChange: document.getElementById("spotChange"),
    spotBbo: document.getElementById("spotBbo"),
    goldMainChart: document.getElementById("goldMainChart"),
    dayLowVal: document.getElementById("dayLowVal"),
    dayHighVal: document.getElementById("dayHighVal"),
    rangePctLabel: document.getElementById("rangePctLabel"),
    rangeFill: document.getElementById("rangeFill"),
    rangeMarker: document.getElementById("rangeMarker"),
    pivotS1: document.getElementById("pivotS1"),
    pivotP: document.getElementById("pivotP"),
    pivotR1: document.getElementById("pivotR1"),
    prevCloseVal: document.getElementById("prevCloseVal"),
    futuresPrice: document.getElementById("futuresPrice"),
    efpBasis: document.getElementById("efpBasis"),
    silverPrice: document.getElementById("silverPrice"),
    goldSilverRatio: document.getElementById("goldSilverRatio"),
    pulseBiasPill: document.getElementById("pulseBiasPill"),
    pulseScoreVal: document.getElementById("pulseScoreVal"),
    pulseScoreBar: document.getElementById("pulseScoreBar"),
    compositeBiasPill: document.getElementById("compositeBiasPill"),
    macroScoreVal: document.getElementById("macroScoreVal"),
    macroScoreBar: document.getElementById("macroScoreBar"),
    macroTallyLine: document.getElementById("macroTallyLine"),
    divergenceBox: document.getElementById("divergenceBox"),
    divergenceStatus: document.getElementById("divergenceStatus"),
    divergenceDetail: document.getElementById("divergenceDetail"),
    intradayDriversGrid: document.getElementById("intradayDriversGrid"),
    workspaceTabs: document.getElementById("workspaceTabs"),
    tabPillarsCount: document.getElementById("tabPillarsCount"),
    tabCalCount: document.getElementById("tabCalCount"),
    tabNewsCount: document.getElementById("tabNewsCount"),
    alertsActiveBadge: document.getElementById("alertsActiveBadge"),
    wsPanelPillars: document.getElementById("wsPanelPillars"),
    wsPanelCalendar: document.getElementById("wsPanelCalendar"),
    wsPanelNews: document.getElementById("wsPanelNews"),
    wsPanelMarkets: document.getElementById("wsPanelMarkets"),
    wsPanelLab: document.getElementById("wsPanelLab"),
    summaryNarrative: document.getElementById("summaryNarrative"),
    summationChips: document.getElementById("summationChips"),
    driversGrid: document.getElementById("driversGrid"),
    nextCatalystPill: document.getElementById("nextCatalystPill"),
    calFilterGroup: document.getElementById("calFilterGroup"),
    calSourceTag: document.getElementById("calSourceTag"),
    calendarList: document.getElementById("calendarList"),
    newsFilterGroup: document.getElementById("newsFilterGroup"),
    newsToneBadge: document.getElementById("newsToneBadge"),
    newsList: document.getElementById("newsList"),
    crossAssetBody: document.getElementById("crossAssetBody"),
    macroGrid: document.getElementById("macroGrid"),
    cotDateTag: document.getElementById("cotDateTag"),
    cotContent: document.getElementById("cotContent"),
    labPanelWeights: document.getElementById("labPanelWeights"),
    labPanelSimulator: document.getElementById("labPanelSimulator"),
    labPanelAlerts: document.getElementById("labPanelAlerts"),
    weightSlidersList: document.getElementById("weightSlidersList"),
    simLiveScore: document.getElementById("simLiveScore"),
    simResultScore: document.getElementById("simResultScore"),
    simDeltaScore: document.getElementById("simDeltaScore"),
    simBiasPill: document.getElementById("simBiasPill"),
    simSlidersList: document.getElementById("simSlidersList"),
    simSyncLiveBtn: document.getElementById("simSyncLiveBtn"),
    alertSpotAbove: document.getElementById("alertSpotAbove"),
    alertSpotBelow: document.getElementById("alertSpotBelow"),
    alertScoreAbove: document.getElementById("alertScoreAbove"),
    alertScoreBelow: document.getElementById("alertScoreBelow"),
    alertSoundToggle: document.getElementById("alertSoundToggle"),
    alertBrowserNotifToggle: document.getElementById("alertBrowserNotifToggle"),
    saveAlertsBtn: document.getElementById("saveAlertsBtn"),
    testAlertBtn: document.getElementById("testAlertBtn"),
    clearAlertsBtn: document.getElementById("clearAlertsBtn"),
    alertHistoryBox: document.getElementById("alertHistoryBox"),
    diagnosticsCard: document.getElementById("diagnosticsCard"),
    errorList: document.getElementById("errorList"),
    toast: document.getElementById("toast"),
  };

  function loadJsonStorage(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? { ...fallback, ...parsed } : fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function saveJsonStorage(key, val) {
    try {
      window.localStorage.setItem(key, JSON.stringify(val));
    } catch (_err) {
      // Ignore storage quota / private mode
    }
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 2800);
  }

  function clamp(val, low = -100, high = 100) {
    return Math.max(low, Math.min(high, val));
  }

  function biasLabel(score) {
    if (score >= 35) return "Strong Bullish";
    if (score >= 12) return "Bullish";
    if (score <= -35) return "Strong Bearish";
    if (score <= -12) return "Bearish";
    return "Neutral";
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    try {
      const parsed = new URL(String(url || ""), window.location.origin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
    } catch (_err) {
      // Ignore malformed URLs
    }
    return "#";
  }

  function fmtNum(val, decimals = 2, prefix = "", suffix = "") {
    if (val === null || val === undefined || val === "" || Number.isNaN(Number(val))) return "—";
    const num = Number(val);
    return `${prefix}${num.toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}${suffix}`;
  }

  function fmtSigned(val, decimals = 2, prefix = "", suffix = "") {
    if (val === null || val === undefined || val === "" || Number.isNaN(Number(val))) return "—";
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

  function formatDurationShort(ms) {
    if (ms <= 0) return "Now";
    const totalSec = Math.floor(ms / 1000);
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    if (days > 0) return `${days}d ${hours}h ${mins}m`;
    if (hours > 0) return `${hours}h ${mins}m`;
    const secs = totalSec % 60;
    return `${mins}m ${secs}s`;
  }

  // ---- Active Trading Session Clock (UTC) ----
  function updateSessionClock() {
    const now = new Date();
    const day = now.getUTCDay(); // 0 Sun .. 6 Sat
    const hr = now.getUTCHours();
    const utcTime = now.toISOString().slice(11, 16) + " UTC";

    const isWeekendClosed = (day === 5 && hr >= 22) || day === 6 || (day === 0 && hr < 22);
    if (isWeekendClosed) {
      // Compute next Sunday 22:00 UTC open
      const nextOpen = new Date(now.getTime());
      const daysUntilSun = day === 0 ? 0 : (7 - day);
      nextOpen.setUTCDate(now.getUTCDate() + daysUntilSun);
      nextOpen.setUTCHours(22, 0, 0, 0);
      el.sessionPill.textContent = "WEEKEND CLOSED";
      el.sessionPill.className = "session-pill";
      el.sessionSub.textContent = `${utcTime} · Globex opens in ${formatDurationShort(nextOpen.getTime() - now.getTime())}`;
      return;
    }

    if (hr >= 12 && hr < 16) {
      el.sessionPill.textContent = "LDN / NY OVERLAP";
      el.sessionPill.className = "session-pill overlap";
      el.sessionSub.textContent = `${utcTime} · Peak XAU/USD liquidity window`;
    } else if (hr >= 7 && hr < 12) {
      el.sessionPill.textContent = "LONDON SESSION";
      el.sessionPill.className = "session-pill active-session";
      el.sessionSub.textContent = `${utcTime} · NY Overlap at 12:00 UTC`;
    } else if (hr >= 16 && hr < 22) {
      el.sessionPill.textContent = "NEW YORK SESSION";
      el.sessionPill.className = "session-pill active-session";
      el.sessionSub.textContent = `${utcTime} · Asia handover at 22:00 UTC`;
    } else {
      el.sessionPill.textContent = "ASIA SESSION";
      el.sessionPill.className = "session-pill active-session";
      el.sessionSub.textContent = `${utcTime} · London open at 07:00 UTC`;
    }
  }

  // ---- Theme Handling ----
  function applyTheme(theme) {
    const isLight = theme === "light";
    if (isLight) {
      document.documentElement.setAttribute("data-theme", "light");
      el.themeToggleBtn.textContent = "Dark";
      if (el.themeColorMeta) el.themeColorMeta.setAttribute("content", "#f3f5f9");
    } else {
      document.documentElement.removeAttribute("data-theme");
      el.themeToggleBtn.textContent = "Light";
      if (el.themeColorMeta) el.themeColorMeta.setAttribute("content", "#0b0e14");
    }
    try {
      window.localStorage.setItem(STORAGE_KEYS.theme, isLight ? "light" : "dark");
    } catch (_err) {
      // Ignore
    }
  }

  // ---- Tier 2 Tabbed Workspace ----
  function setWorkspaceTab(tabName) {
    const valid = ["pillars", "calendar", "news", "markets", "lab"];
    const target = valid.includes(tabName) ? tabName : "pillars";
    el.workspaceTabs.querySelectorAll("[data-ws-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-ws-tab") === target);
    });
    el.wsPanelPillars.classList.toggle("hidden", target !== "pillars");
    el.wsPanelCalendar.classList.toggle("hidden", target !== "calendar");
    el.wsPanelNews.classList.toggle("hidden", target !== "news");
    el.wsPanelMarkets.classList.toggle("hidden", target !== "markets");
    el.wsPanelLab.classList.toggle("hidden", target !== "lab");
    try {
      window.localStorage.setItem(STORAGE_KEYS.wsTab, target);
    } catch (_err) {
      // Ignore
    }
  }

  // ---- Weighted Macro Summary (supports Custom Weights) ----
  function hasCustomWeights() {
    return Object.keys(DEFAULT_WEIGHTS).some(
      (k) => Math.abs((Number(customWeights[k]) ?? DEFAULT_WEIGHTS[k]) - DEFAULT_WEIGHTS[k]) > 0.05
    );
  }

  function computeEffectiveSummary(data) {
    const base = (data && data.summary) || {};
    const baseSignals = base.signals || [];
    if (!baseSignals.length) return base;

    const rawWeights = baseSignals.map((s) => {
      const w = Number(customWeights[s.id]);
      return Number.isFinite(w) && w >= 0 ? w : Number(s.weightPct) || 0;
    });
    const totalW = rawWeights.reduce((acc, w) => acc + w, 0);

    const effectiveSignals = baseSignals.map((s, idx) => {
      const normW = totalW > 0 ? rawWeights[idx] / totalW : 1 / baseSignals.length;
      const weightPct = Math.round(normW * 1000) / 10;
      const contribution = Math.round(Number(s.score || 0) * normW * 10) / 10;
      return { ...s, weightPct, contribution };
    });

    const compositeScore =
      totalW > 0
        ? Math.round(
            effectiveSignals.reduce((acc, s, idx) => acc + Number(s.score || 0) * (rawWeights[idx] / totalW), 0) * 10
          ) / 10
        : 0;
    const compositeBias = biasLabel(compositeScore);
    const bullish = effectiveSignals.filter((s) => Number(s.score) >= 12).length;
    const bearish = effectiveSignals.filter((s) => Number(s.score) <= -12).length;
    const neutral = effectiveSignals.length - bullish - bearish;

    const topBulls = [...effectiveSignals]
      .filter((s) => Number(s.score) > 0 && s.weightPct > 0)
      .sort((a, b) => b.contribution - a.contribution)
      .slice(0, 2);
    const topBears = [...effectiveSignals]
      .filter((s) => Number(s.score) < 0 && s.weightPct > 0)
      .sort((a, b) => a.contribution - b.contribution)
      .slice(0, 2);

    const parts = [
      `Macro Backdrop: ${fmtSigned(compositeScore, 1)}/100 (${compositeBias}) across ${effectiveSignals.length} pillars.`,
    ];
    if (topBulls.length) parts.push("Tailwinds: " + topBulls.map((s) => `${s.name.split(" (")[0]} (${fmtSigned(s.score, 0)})`).join(", ") + ".");
    if (topBears.length) parts.push("Headwinds: " + topBears.map((s) => `${s.name.split(" (")[0]} (${fmtSigned(s.score, 0)})`).join(", ") + ".");

    return {
      ...base,
      compositeScore,
      compositeBias,
      counts: { bullish, neutral, bearish },
      narrative: parts.join(" "),
      signals: effectiveSignals,
    };
  }

  function buildSparklineSvg(values, width = 100, height = 34, color = "#f0b90b", fillArea = false) {
    const clean = (values || []).filter((v) => typeof v === "number" && Number.isFinite(v));
    if (clean.length < 2) {
      return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}"><line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}" stroke="var(--border)" stroke-width="1.5" stroke-dasharray="3 3"/></svg>`;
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

  function applyCenteredScoreBar(barEl, score) {
    const sVal = clamp(Number(score) || 0, -100, 100);
    const absWidth = Math.min(50, Math.abs(sVal) / 2);
    const leftPct = sVal >= 0 ? 50 : 50 - absWidth;
    const color = sVal >= 12 ? "var(--bull)" : sVal <= -12 ? "var(--bear)" : "var(--neut)";
    barEl.style.left = `${leftPct}%`;
    barEl.style.width = `${absWidth}%`;
    barEl.style.background = color;
  }

  // ---- Tier 1 Renderers ----
  function renderGoldHeadline(data) {
    const g = data.goldHeadline || {};
    const levels = (data.intraday || {}).levels || {};

    el.spotSource.textContent = g.spotSource || "Unavailable";
    el.spotPrice.textContent = fmtNum(g.spotPrice, 2, "$");
    const cls = signClass(g.spotChange);
    el.spotChange.className = `spot-change ${cls}`;
    el.spotChange.textContent =
      g.spotChange != null ? `${fmtSigned(g.spotChange, 2, "$")} (${fmtSigned(g.spotChangePct, 2, "", "%")})` : "—";

    if (g.bid != null && g.ask != null) {
      el.spotBbo.textContent = `Bid ${fmtNum(g.bid, 2, "$")} · Ask ${fmtNum(g.ask, 2, "$")} · Spread ${fmtNum(g.ask - g.bid, 2, "$")}`;
    } else {
      el.spotBbo.textContent = "Institutional BBO: —";
    }

    const seriesVals = (g.series || []).map((pt) => pt.v);
    el.goldMainChart.innerHTML = buildSparklineSvg(seriesVals, 280, 78, cls === "neg" ? "#ef4444" : "#f0b90b", true);

    // Intraday Range Bar & Classic Pivots
    el.dayLowVal.textContent = fmtNum(levels.dayLow, 2, "$");
    el.dayHighVal.textContent = fmtNum(levels.dayHigh, 2, "$");
    const rPct = levels.rangePct != null ? clamp(Number(levels.rangePct), 0, 100) : 50;
    el.rangePctLabel.textContent = levels.rangePct != null ? `Day Range · ${rPct.toFixed(0)}%` : "Day Range";
    el.rangeFill.style.width = `${rPct}%`;
    el.rangeMarker.style.left = `${rPct}%`;
    el.pivotS1.textContent = fmtNum(levels.s1, 2, "$");
    el.pivotP.textContent = fmtNum(levels.pivot, 2, "$");
    el.pivotR1.textContent = fmtNum(levels.r1, 2, "$");
    el.prevCloseVal.textContent = fmtNum(levels.prevClose, 2, "$");

    el.futuresPrice.textContent = fmtNum(g.futuresPrice, 2, "$");
    el.efpBasis.textContent = fmtSigned(g.efpBasis, 2, "$");
    el.efpBasis.className = `val ${signClass(g.efpBasis)}`;
    el.silverPrice.textContent = fmtNum(g.silverPrice, 2, "$");
    el.goldSilverRatio.textContent = g.goldSilverRatio != null ? `${fmtNum(g.goldSilverRatio, 2)}x` : "—";
  }

  function renderIntradayAndSummary(data) {
    const intra = data.intraday || {};
    const summary = computeEffectiveSummary(data);

    // Intraday Pulse
    const pScore = Number(intra.pulseScore ?? 0);
    const pBias = intra.pulseBias || biasLabel(pScore);
    el.pulseBiasPill.textContent = pBias;
    el.pulseBiasPill.className = `bias-pill ${biasSlug(pBias)}`;
    el.pulseScoreVal.textContent = fmtSigned(pScore, 1);
    el.pulseScoreVal.className = `big-score ${pScore >= 12 ? "pos" : pScore <= -12 ? "neg" : "neu"}`;
    applyCenteredScoreBar(el.pulseScoreBar, pScore);

    // Macro Backdrop
    const mScore = Number(summary.compositeScore ?? 0);
    const mBias = summary.compositeBias || "Neutral";
    el.compositeBiasPill.textContent = mBias;
    el.compositeBiasPill.className = `bias-pill ${biasSlug(mBias)}`;
    el.macroScoreVal.textContent = fmtSigned(mScore, 1);
    el.macroScoreVal.className = `big-score ${mScore >= 12 ? "pos" : mScore <= -12 ? "neg" : "neu"}`;
    applyCenteredScoreBar(el.macroScoreBar, mScore);

    const counts = summary.counts || {};
    el.macroTallyLine.textContent = `${counts.bullish ?? 0} Bull · ${counts.neutral ?? 0} Neut · ${counts.bearish ?? 0} Bear`;
    el.customWeightBadge.classList.toggle("hidden", !hasCustomWeights());

    // Live Divergence Detector
    const div = intra.divergence || { status: "Range / Mixed", tone: "neut", detail: "—" };
    el.divergenceBox.className = `divergence-box ${div.tone || "neut"}`;
    el.divergenceStatus.textContent = div.status || "Range / Mixed";
    el.divergenceDetail.textContent = div.detail || "";

    // 4 Live Intraday Driver Tiles
    const iDrivers = intra.drivers || [];
    el.intradayDriversGrid.innerHTML = iDrivers
      .map((d) => {
        const cCls = signClass(d.changePct);
        return `
          <div class="idriver-tile">
            <div class="idriver-top">
              <span>${escapeHtml(d.label)}</span>
              <span class="effect-dot ${escapeHtml(d.goldEffect || "neut")}" title="Gold directional impact"></span>
            </div>
            <div class="idriver-val">${escapeHtml(d.value)}</div>
            <div class="idriver-chg ${cCls}">${fmtSigned(d.changePct, 2, "", "%")}</div>
          </div>
        `;
      })
      .join("");

    // Tier 2 Pillars Tab
    const signals = summary.signals || [];
    el.tabPillarsCount.textContent = String(signals.length);
    el.summaryNarrative.textContent = summary.narrative || "No summary available.";
    el.summationChips.innerHTML = signals
      .map((s) => {
        const contrib = Number(s.contribution || 0);
        return `<span class="sum-chip">${escapeHtml(s.name.split(" (")[0])}: <strong class="${signClass(contrib)}">${fmtSigned(contrib, 1)}</strong></span>`;
      })
      .join("");

    if (!signals.length) {
      el.driversGrid.innerHTML = `<p class="empty-msg">No fundamental drivers available yet.</p>`;
      return;
    }

    el.driversGrid.innerHTML = signals
      .map((s) => {
        const sVal = Number(s.score) || 0;
        const contrib = Number(s.contribution || 0);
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
              <span class="driver-weight">${fmtNum(s.weightPct, 0, "", "%")} (${fmtSigned(contrib, 1)})</span>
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
            <div class="driver-foot">
              <span>${escapeHtml(s.source)}</span>
              <span>${escapeHtml(s.freshness)}</span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  // ---- Calendar Tab & Top Catalyst Pill ----
  function updateNextCatalystCountdown() {
    const cal = (latestData && latestData.calendar) || {};
    const events = cal.events || [];
    const now = Date.now();
    const upcoming = events.filter((ev) => {
      const ts = Date.parse(ev.timestampUtc || "");
      return Number.isFinite(ts) && ts > now;
    });
    const nextEv = upcoming.find((ev) => ev.impact === "High") || upcoming[0];
    if (!nextEv) {
      el.nextCatalystPill.textContent = "Next: None scheduled";
      el.topCatalystBtn.textContent = "Calendar";
      return;
    }
    const diffStr = formatDurationShort(Date.parse(nextEv.timestampUtc) - now);
    el.nextCatalystPill.textContent = `Next: ${nextEv.title} in ${diffStr}`;
    const shortTitle = nextEv.title.replace(/\s*\([^)]*\)/g, "");
    el.topCatalystBtn.textContent = `${shortTitle} · ${diffStr}`;
  }

  function renderCalendar(data) {
    const cal = (data && data.calendar) || {};
    const allEvents = cal.events || [];
    el.tabCalCount.textContent = String(allEvents.length);
    el.calSourceTag.textContent = cal.source || "USD Macro";
    updateNextCatalystCountdown();

    if (!allEvents.length) {
      el.calendarList.innerHTML = `<p class="empty-msg">Economic calendar feed unavailable right now.</p>`;
      return;
    }

    const now = Date.now();
    const filtered = allEvents.filter((ev) => {
      if (activeCalFilter === "high") return ev.impact === "High";
      if (activeCalFilter === "upcoming") {
        const ts = Date.parse(ev.timestampUtc || "");
        return Number.isFinite(ts) && ts > now;
      }
      return true;
    });

    if (!filtered.length) {
      el.calendarList.innerHTML = `<p class="empty-msg">No events match the selected filter.</p>`;
      return;
    }

    el.calendarList.innerHTML = filtered
      .map((ev) => {
        const ts = Date.parse(ev.timestampUtc || "");
        const isPast = Number.isFinite(ts) && ts <= now;
        const localWhen = Number.isFinite(ts)
          ? new Date(ts).toLocaleString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })
          : ev.timestampUtc || "TBA";
        const statusTxt = isPast ? "Released" : `In ${formatDurationShort(ts - now)}`;
        const impSlug = String(ev.impact || "low").toLowerCase();

        return `
          <div class="cal-item ${isPast ? "past" : ""}">
            <div class="cal-top">
              <div class="cal-title">${escapeHtml(ev.title)}</div>
              <div class="cal-badges">
                <span class="cat-tag">${escapeHtml(ev.category || "US Macro")}</span>
                <span class="impact-tag ${impSlug}">${escapeHtml(ev.impact || "Low")}</span>
              </div>
            </div>
            <div class="cal-meta">
              <span>${escapeHtml(localWhen)} · <strong>${escapeHtml(statusTxt)}</strong></span>
              <span>Fcst: <strong>${escapeHtml(ev.forecast)}</strong> · Prev: ${escapeHtml(ev.previous)}</span>
            </div>
            <div class="cal-hint">${escapeHtml(ev.goldImpactHint || "")}</div>
          </div>
        `;
      })
      .join("");
  }

  // ---- News Tab (High-Signal Only by default) ----
  function renderNews(data) {
    const news = (data && data.news) || {};
    const allItems = news.items || [];
    const signalItems = allItems.filter((n) => n.sentiment === "Bullish" || n.sentiment === "Bearish");
    const items = activeNewsFilter === "signal" && signalItems.length ? signalItems : allItems;

    el.tabNewsCount.textContent = String(signalItems.length || allItems.length);
    const avg = news.averageSentiment;
    el.newsToneBadge.textContent = avg !== undefined ? `Avg Tone: ${fmtSigned(avg, 2)} (${signalItems.length} signal)` : "Tone: —";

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

  // ---- Markets, Macro & COT Tab ----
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

    el.crossAssetBody.innerHTML = order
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
            <td style="width:100px;">${buildSparklineSvg(vals, 96, 26, color, false)}</td>
          </tr>
        `;
      })
      .join("");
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
        title: "10Y Breakeven",
        val: fmtNum((macro.BREAKEVEN10Y || {}).value, 2, "", "%"),
        sub: `d/d ${fmtSigned((macro.BREAKEVEN10Y || {}).delta, 2, "", "%")} · ${(macro.BREAKEVEN10Y || {}).date || "—"}`,
        history: ((macro.BREAKEVEN10Y || {}).history || []).map((h) => h.value),
        color: "#38bdf8",
      },
      {
        title: "1M T-Bill Policy",
        val: fmtNum((macro.NOM1M || {}).value, 2, "", "%"),
        sub: `d/d ${fmtSigned((macro.NOM1M || {}).delta, 2, "", "%")} · ${(macro.NOM1M || {}).date || "—"}`,
        history: ((macro.NOM1M || {}).history || []).map((h) => h.value),
        color: "#a78bfa",
      },
      {
        title: "US 2s10s Curve",
        val: fmtSigned(derived.curve2s10s, 2, "", "%"),
        sub: `10Y ${fmtNum((macro.NOM10Y || {}).value, 2, "", "%")} vs 2Y ${fmtNum((macro.NOM2Y || {}).value, 2, "", "%")}`,
        history: ((macro.NOM10Y || {}).history || []).map((h) => h.value),
        color: "#22c55e",
      },
      {
        title: "US CPI (YoY)",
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
          <div class="macro-spark">${buildSparklineSvg(m.history, 84, 34, m.color, true)}</div>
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
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px;font-size:0.74rem;">
            <span style="width:76px;color:var(--muted);font-variant-numeric:tabular-nums;">${escapeHtml(h.date)}</span>
            <div style="flex:1;height:7px;background:var(--track-bg);border-radius:999px;overflow:hidden;">
              <div style="width:${pct}%;height:100%;background:${barColor};border-radius:999px;"></div>
            </div>
            <span style="width:70px;text-align:right;font-weight:700;font-variant-numeric:tabular-nums;">${fmtNum(val, 0)}</span>
          </div>
        `;
      })
      .join("");

    el.cotContent.innerHTML = `
      <div class="cot-kpis">
        <div class="mini-kpi">
          <span class="label">Net Spec Long</span>
          <span class="val">${fmtNum(latest.netSpeculative, 0)}</span>
        </div>
        <div class="mini-kpi">
          <span class="label">W/W Change</span>
          <span class="val ${signClass(wow)}">${fmtSigned(wow, 0)}</span>
        </div>
        <div class="mini-kpi">
          <span class="label">Open Interest</span>
          <span class="val">${fmtNum(latest.openInterest, 0)}</span>
        </div>
      </div>
      <div class="cot-chart-box">${barsHtml}</div>
    `;
  }

  // ---- Strategy Lab (Weights, What-If Simulator, Alerts) ----
  function renderWeightSliders(data) {
    const signals = ((data && data.summary) || {}).signals || [];
    if (!signals.length) return;
    const totalRaw = signals.reduce((acc, s) => acc + Math.max(0, Number(customWeights[s.id] ?? DEFAULT_WEIGHTS[s.id] ?? 10)), 0);

    el.weightSlidersList.innerHTML = signals
      .map((s) => {
        const raw = Number(customWeights[s.id] ?? DEFAULT_WEIGHTS[s.id] ?? 10);
        const normPct = totalRaw > 0 ? (raw / totalRaw) * 100 : 0;
        return `
          <div class="slider-row">
            <div class="slider-head">
              <span>${escapeHtml(s.name)}</span>
              <span class="slider-val" id="wval_${escapeHtml(s.id)}">${normPct.toFixed(1)}%</span>
            </div>
            <input type="range" min="0" max="50" step="1" value="${raw}" data-weight-id="${escapeHtml(s.id)}" />
          </div>
        `;
      })
      .join("");

    el.weightSlidersList.querySelectorAll("input[data-weight-id]").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const id = e.target.getAttribute("data-weight-id");
        customWeights[id] = Number(e.target.value);
        saveJsonStorage(STORAGE_KEYS.weights, customWeights);
        if (latestData) {
          renderIntradayAndSummary(latestData);
          updateWeightLabels(latestData);
          updateSimulatorOutput();
        }
      });
    });
  }

  function updateWeightLabels(data) {
    const signals = ((data && data.summary) || {}).signals || [];
    const totalRaw = signals.reduce((acc, s) => acc + Math.max(0, Number(customWeights[s.id] ?? DEFAULT_WEIGHTS[s.id] ?? 10)), 0);
    signals.forEach((s) => {
      const lbl = document.getElementById(`wval_${s.id}`);
      if (!lbl) return;
      const raw = Number(customWeights[s.id] ?? DEFAULT_WEIGHTS[s.id] ?? 10);
      lbl.textContent = `${(totalRaw > 0 ? (raw / totalRaw) * 100 : 0).toFixed(1)}%`;
    });
  }

  function syncSimStateFromLive(data) {
    const macro = (data && data.macro) || {};
    const markets = (data && data.markets) || {};
    const news = (data && data.news) || {};
    simState = {
      realYield: Number((macro.REAL10Y || {}).value ?? 2.0),
      dxyLevel: Number((markets["DX-Y.NYB"] || {}).price ?? 103.0),
      dxyChgPct: Number((markets["DX-Y.NYB"] || {}).changePct ?? 0.0),
      breakeven: Number((macro.BREAKEVEN10Y || {}).value ?? 2.25),
      vix: Number((markets["^VIX"] || {}).price ?? 18.0),
      newsTone: Number(news.averageSentiment ?? 0.0),
    };
    simInitialized = true;
    renderSimSliders();
    updateSimulatorOutput();
  }

  function renderSimSliders() {
    const controls = [
      { key: "realYield", label: "US 10Y Real Yield (%)", min: -0.5, max: 4.0, step: 0.05, suffix: "%" },
      { key: "dxyLevel", label: "US Dollar Index (DXY Level)", min: 92, max: 115, step: 0.25, suffix: "" },
      { key: "dxyChgPct", label: "DXY Daily Move (%)", min: -2.0, max: 2.0, step: 0.05, suffix: "%" },
      { key: "breakeven", label: "10Y Breakeven Inflation (%)", min: 1.5, max: 3.5, step: 0.05, suffix: "%" },
      { key: "vix", label: "CBOE VIX Volatility", min: 10, max: 45, step: 0.5, suffix: "" },
      { key: "newsTone", label: "Macro / Geopolitical News Tone", min: -1.5, max: 1.5, step: 0.05, suffix: "" },
    ];

    el.simSlidersList.innerHTML = controls
      .map((c) => {
        const val = clamp(Number(simState[c.key] ?? 0), c.min, c.max);
        return `
          <div class="slider-row">
            <div class="slider-head">
              <span>${escapeHtml(c.label)}</span>
              <span class="slider-val" id="simval_${c.key}">${val.toFixed(2)}${c.suffix}</span>
            </div>
            <input type="range" min="${c.min}" max="${c.max}" step="${c.step}" value="${val}" data-sim-key="${c.key}" data-sim-suffix="${c.suffix}" />
          </div>
        `;
      })
      .join("");

    el.simSlidersList.querySelectorAll("input[data-sim-key]").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const key = e.target.getAttribute("data-sim-key");
        const suffix = e.target.getAttribute("data-sim-suffix") || "";
        const val = Number(e.target.value);
        simState[key] = val;
        const lbl = document.getElementById(`simval_${key}`);
        if (lbl) lbl.textContent = `${val.toFixed(2)}${suffix}`;
        updateSimulatorOutput();
      });
    });
  }

  function updateSimulatorOutput() {
    if (!latestData) return;
    const eff = computeEffectiveSummary(latestData);
    const signals = eff.signals || [];
    if (!signals.length) return;

    const macro = latestData.macro || {};
    const markets = latestData.markets || {};
    const tipChg = Number((markets.TIP || {}).changePct || 0);
    const ryDelta = Number((macro.REAL10Y || {}).delta || 0);
    const cpiYoy = (macro.CPI_HEADLINE || {}).yoyPct;
    const vixChg = Number((markets["^VIX"] || {}).changePct || 0);
    const spxChg = Number((markets["^GSPC"] || {}).changePct || 0);

    const simScores = {
      real_yield: clamp(
        clamp((1.85 - simState.realYield) * 32.0, -70, 70) +
          clamp(-ryDelta * 350.0, -40, 40) +
          clamp(tipChg * 20.0, -25, 25)
      ),
      dxy: clamp(clamp(-simState.dxyChgPct * 65.0, -75, 75) + clamp((102.0 - simState.dxyLevel) * 5.0, -35, 35)),
      inflation:
        cpiYoy != null
          ? clamp((clamp((simState.breakeven - 2.15) * 80.0) + clamp((Number(cpiYoy) - 2.3) * 45.0)) / 2)
          : clamp((simState.breakeven - 2.15) * 80.0),
      risk_sentiment: clamp(
        clamp((simState.vix - 17.0) * 5.0, -50, 60) +
          0.5 * clamp(vixChg * 4.0, -30, 35) +
          0.5 * clamp(-spxChg * 25.0, -35, 35)
      ),
      news_sentiment: clamp(simState.newsTone * 60.0),
    };

    const totalW = signals.reduce((acc, s) => acc + Number(s.weightPct || 0), 0);
    const simComposite =
      totalW > 0
        ? Math.round(
            signals.reduce((acc, s) => {
              const sc = simScores[s.id] !== undefined ? simScores[s.id] : Number(s.score || 0);
              return acc + sc * (Number(s.weightPct || 0) / totalW);
            }, 0) * 10
          ) / 10
        : 0;

    const liveScore = Number(eff.compositeScore || 0);
    const delta = Math.round((simComposite - liveScore) * 10) / 10;
    const simBias = biasLabel(simComposite);

    el.simLiveScore.textContent = fmtSigned(liveScore, 1);
    el.simLiveScore.className = signClass(liveScore);
    el.simResultScore.textContent = fmtSigned(simComposite, 1);
    el.simResultScore.className = signClass(simComposite);
    el.simDeltaScore.textContent = `${fmtSigned(delta, 1)} pts`;
    el.simDeltaScore.className = signClass(delta);
    el.simBiasPill.textContent = simBias;
    el.simBiasPill.className = `bias-pill ${biasSlug(simBias)}`;
  }

  function syncAlertsUiFromConfig() {
    el.alertSpotAbove.value = alertConfig.spotAbove ?? "";
    el.alertSpotBelow.value = alertConfig.spotBelow ?? "";
    el.alertScoreAbove.value = alertConfig.scoreAbove ?? "";
    el.alertScoreBelow.value = alertConfig.scoreBelow ?? "";
    el.alertSoundToggle.checked = Boolean(alertConfig.sound);
    el.alertBrowserNotifToggle.checked = Boolean(alertConfig.browserNotif);
    const activeCount = ["spotAbove", "spotBelow", "scoreAbove", "scoreBelow"].filter(
      (k) => alertConfig[k] !== "" && alertConfig[k] !== null && alertConfig[k] !== undefined
    ).length;
    el.alertsActiveBadge.textContent = activeCount > 0 ? `${activeCount} On` : "Off";
  }

  function playAlertChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.16);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch (_err) {
      // Ignore autoplay restrictions
    }
  }

  function fireAlert(message) {
    alertHistory.unshift({ time: new Date().toLocaleTimeString(), message });
    if (alertHistory.length > 8) alertHistory.pop();
    el.alertBannerText.textContent = message;
    el.alertBanner.classList.remove("hidden");
    renderAlertHistory();
    if (alertConfig.sound) playAlertChime();
    if (alertConfig.browserNotif && "Notification" in window && Notification.permission === "granted") {
      try {
        new Notification("Gold Fundamental Terminal Alert", { body: message, icon: "/static/icon.svg" });
      } catch (_err) {
        // Ignore
      }
    }
  }

  function renderAlertHistory() {
    if (!alertHistory.length) {
      el.alertHistoryBox.innerHTML = `<p class="empty-msg">No alerts triggered in this session yet.</p>`;
      return;
    }
    el.alertHistoryBox.innerHTML = alertHistory
      .map(
        (h) => `
        <div class="alert-hist-item">
          <span>${escapeHtml(h.message)}</span>
          <span class="sync-tick-time">${escapeHtml(h.time)}</span>
        </div>
      `
      )
      .join("");
  }

  function evaluateAlerts(data) {
    const spot = Number((data.goldHeadline || {}).spotPrice);
    const pulse = Number((data.intraday || {}).pulseScore);

    const rules = [
      {
        key: "spotAbove",
        active: alertConfig.spotAbove !== "" && Number.isFinite(spot),
        triggered: spot >= Number(alertConfig.spotAbove),
        msg: `Gold Spot crossed ABOVE $${Number(alertConfig.spotAbove).toFixed(2)} (now $${spot.toFixed(2)})`,
      },
      {
        key: "spotBelow",
        active: alertConfig.spotBelow !== "" && Number.isFinite(spot),
        triggered: spot <= Number(alertConfig.spotBelow),
        msg: `Gold Spot crossed BELOW $${Number(alertConfig.spotBelow).toFixed(2)} (now $${spot.toFixed(2)})`,
      },
      {
        key: "scoreAbove",
        active: alertConfig.scoreAbove !== "" && Number.isFinite(pulse),
        triggered: pulse >= Number(alertConfig.scoreAbove),
        msg: `Intraday Pulse reached ${fmtSigned(pulse, 1)} (>= ${alertConfig.scoreAbove})`,
      },
      {
        key: "scoreBelow",
        active: alertConfig.scoreBelow !== "" && Number.isFinite(pulse),
        triggered: pulse <= Number(alertConfig.scoreBelow),
        msg: `Intraday Pulse dropped to ${fmtSigned(pulse, 1)} (<= ${alertConfig.scoreBelow})`,
      },
    ];

    rules.forEach((r) => {
      if (!r.active) {
        triggeredAlertFlags.delete(r.key);
        return;
      }
      if (r.triggered && !triggeredAlertFlags.has(r.key)) {
        triggeredAlertFlags.add(r.key);
        fireAlert(r.msg);
      } else if (!r.triggered) {
        triggeredAlertFlags.delete(r.key);
      }
    });
  }

  function renderErrors(data) {
    const errors = data.errors || [];
    if (!errors.length) {
      el.feedWarningBadge.classList.add("hidden");
      el.diagnosticsCard.classList.add("hidden");
      return;
    }
    el.feedWarningBadge.textContent = `${errors.length} notice${errors.length > 1 ? "s" : ""}`;
    el.feedWarningBadge.classList.remove("hidden");
    el.diagnosticsCard.classList.remove("hidden");
    el.errorList.innerHTML = errors
      .map((e) => `<li><strong>${escapeHtml(e.feed)}:</strong> ${escapeHtml(e.error)}</li>`)
      .join("");
  }

  // ---- Copy Brief & Export CSV ----
  async function copyDailyBrief() {
    if (!latestData) {
      showToast("Wait for initial sync first.");
      return;
    }
    const g = latestData.goldHeadline || {};
    const intra = latestData.intraday || {};
    const lv = intra.levels || {};
    const div = intra.divergence || {};
    const s = computeEffectiveSummary(latestData);
    const cal = latestData.calendar || {};
    const nextEv = cal.nextEvent;

    const lines = [
      `GOLD (XAU/USD) INTRADAY BRIEF — ${el.sessionPill.textContent} · ${new Date(latestData.timestampUtc || Date.now()).toLocaleString()}`,
      `Spot: ${fmtNum(g.spotPrice, 2, "$")} (${fmtSigned(g.spotChange, 2, "$")} / ${fmtSigned(g.spotChangePct, 2, "", "%")}) | Bid/Ask: ${fmtNum(g.bid, 2, "$")} / ${fmtNum(g.ask, 2, "$")}`,
      `Levels: Day ${fmtNum(lv.dayLow, 2, "$")}–${fmtNum(lv.dayHigh, 2, "$")} | S1 ${fmtNum(lv.s1, 2, "$")} · Pivot ${fmtNum(lv.pivot, 2, "$")} · R1 ${fmtNum(lv.r1, 2, "$")}`,
      `Intraday Pulse: ${fmtSigned(intra.pulseScore, 1)} (${intra.pulseBias}) | Macro Backdrop: ${fmtSigned(s.compositeScore, 1)} (${s.compositeBias})`,
      `Alignment: ${div.status} — ${div.detail}`,
      nextEv ? `Next USD Catalyst: ${nextEv.title} (${nextEv.impact}) @ ${new Date(nextEv.timestampUtc).toLocaleString()}` : "",
    ].filter(Boolean);

    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      showToast("Copied Gold Intraday Brief!");
    } catch (_err) {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      showToast("Copied Gold Intraday Brief!");
    }
  }

  function exportCsvSnapshot() {
    if (!latestData) {
      showToast("Wait for initial sync first.");
      return;
    }
    const g = latestData.goldHeadline || {};
    const intra = latestData.intraday || {};
    const s = computeEffectiveSummary(latestData);
    const markets = latestData.markets || {};

    const csvEscape = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [
      ["Section", "Item", "Value", "Delta/Change", "Score", "WeightPct", "Contribution", "Source"],
      ["Headline", "Spot Gold (XAU/USD)", g.spotPrice ?? "", fmtSigned(g.spotChangePct, 2, "", "%"), intra.pulseScore ?? "", "", "", g.spotSource ?? ""],
      ["Headline", "Intraday Pulse (1m)", intra.pulseBias ?? "", (intra.divergence || {}).status ?? "", intra.pulseScore ?? "", "100", "", "Intermarket 1m"],
      ["Headline", "Macro Backdrop (8p)", s.compositeBias ?? "", "", s.compositeScore ?? "", "100", s.compositeScore ?? "", "8 Pillars"],
      ...(s.signals || []).map((sig) => [
        "Pillar", sig.name, sig.value, sig.delta, sig.score, sig.weightPct, sig.contribution, sig.source,
      ]),
      ...Object.entries(markets).map(([sym, q]) => [
        "Market", `${q.label || sym} (${sym})`, q.price ?? "", fmtSigned(q.changePct, 2, "", "%"), "", "", "", q.source || "Yahoo Finance",
      ]),
    ];

    const csvText = rows.map((r) => r.map(csvEscape).join(",")).join("\r\n");
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gold-terminal-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("Downloaded CSV snapshot!");
  }

  // ---- Live Sync ----
  function setStatus(mode, text, metaText) {
    el.statusDot.className = `dot ${mode}`;
    el.statusText.textContent = text;
    if (metaText !== undefined) el.statusMeta.textContent = metaText;
  }

  // ---- Free Live WebSocket Spot Stream (Kraken PAXG/USD BBO+Trades -> Coinbase PAXG-USD fallback) ----
  const WS_PROVIDERS = [
    {
      name: "Kraken",
      url: "wss://ws.kraken.com/v2",
      subscribeMsg: () => JSON.stringify({ method: "subscribe", params: { channel: "ticker", symbol: ["PAXG/USD"] } }),
      parseTick: (msg) => {
        if (msg.channel !== "ticker" || !Array.isArray(msg.data) || !msg.data.length) return null;
        const t = msg.data[0];
        const bid = Number(t.bid);
        const ask = Number(t.ask);
        const mid = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(t.last);
        if (!Number.isFinite(mid) || mid <= 0) return null;
        return { price: mid };
      },
    },
    {
      name: "Coinbase",
      url: "wss://ws-feed.exchange.coinbase.com",
      subscribeMsg: () => JSON.stringify({ type: "subscribe", product_ids: ["PAXG-USD"], channels: ["ticker"] }),
      parseTick: (msg) => {
        if (msg.type !== "ticker") return null;
        const bid = Number(msg.best_bid);
        const ask = Number(msg.best_ask);
        const price = Number(msg.price) || (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : NaN);
        if (!Number.isFinite(price) || price <= 0) return null;
        return { price };
      },
    },
  ];

  let wsConn = null;
  let wsProviderIdx = 0;
  let wsRetryMs = 2000;
  let wsReconnectTimer = null;
  let wsBasis = null;
  let wsPendingRawPrice = null;
  let wsRenderTimer = null;
  let wsFlashTimer = null;
  let wsLastDisplayedSpot = null;
  let wsTickCount = 0;

  function setWsUi(connected, text) {
    if (!el.wsPill || !el.wsText) return;
    el.wsPill.classList.toggle("connected", connected);
    el.wsText.textContent = text;
  }

  function flushWsTick() {
    wsRenderTimer = null;
    if (wsPendingRawPrice === null || !latestData || !latestData.goldHeadline) return;
    const rawPrice = wsPendingRawPrice;
    wsPendingRawPrice = null;

    const g = latestData.goldHeadline;
    const anchorSpot = Number(g.spotPrice);
    if (wsBasis === null) {
      if (Number.isFinite(anchorSpot) && anchorSpot > 0) {
        const diff = anchorSpot - rawPrice;
        wsBasis = Math.abs(diff) <= 150 ? diff : 0;
      } else {
        wsBasis = 0;
      }
    }

    const liveSpot = Math.round((rawPrice + wsBasis) * 100) / 100;
    if (!Number.isFinite(liveSpot) || liveSpot <= 0) return;

    const prevDisp = wsLastDisplayedSpot;
    wsLastDisplayedSpot = liveSpot;
    g.spotPrice = liveSpot;

    const levels = (latestData.intraday || {}).levels || {};
    const prevClose = Number(levels.prevClose);
    if (Number.isFinite(prevClose) && prevClose > 0) {
      g.spotChange = Math.round((liveSpot - prevClose) * 100) / 100;
      g.spotChangePct = Math.round(((g.spotChange / prevClose) * 100) * 100) / 100;
    }

    el.spotPrice.textContent = fmtNum(liveSpot, 2, "$");
    if (prevDisp !== null && liveSpot !== prevDisp) {
      el.spotPrice.classList.remove("tick-up", "tick-down");
      el.spotPrice.classList.add(liveSpot > prevDisp ? "tick-up" : "tick-down");
      if (wsFlashTimer) clearTimeout(wsFlashTimer);
      wsFlashTimer = setTimeout(() => el.spotPrice.classList.remove("tick-up", "tick-down"), 350);
    }

    const cls = signClass(g.spotChange);
    el.spotChange.className = `spot-change ${cls}`;
    el.spotChange.textContent =
      g.spotChange != null ? `${fmtSigned(g.spotChange, 2, "$")} (${fmtSigned(g.spotChangePct, 2, "", "%")})` : "—";

    if (levels.dayHigh != null && liveSpot > levels.dayHigh) levels.dayHigh = liveSpot;
    if (levels.dayLow != null && liveSpot < levels.dayLow) levels.dayLow = liveSpot;
    if (levels.dayHigh != null && levels.dayLow != null && levels.dayHigh > levels.dayLow) {
      const rPct = clamp(((liveSpot - levels.dayLow) / (levels.dayHigh - levels.dayLow)) * 100, 0, 100);
      levels.rangePct = Math.round(rPct * 10) / 10;
      el.dayLowVal.textContent = fmtNum(levels.dayLow, 2, "$");
      el.dayHighVal.textContent = fmtNum(levels.dayHigh, 2, "$");
      el.rangePctLabel.textContent = `Day Range · ${rPct.toFixed(0)}%`;
      el.rangeFill.style.width = `${rPct}%`;
      el.rangeMarker.style.left = `${rPct}%`;
    }

    wsTickCount += 1;
    setWsUi(true, `WS · ${WS_PROVIDERS[wsProviderIdx].name} #${wsTickCount}`);
    evaluateAlerts(latestData);
  }

  function connectSpotWebSocket() {
    if (typeof WebSocket === "undefined") {
      setWsUi(false, "WS: UNSUPPORTED");
      return;
    }
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (wsConn && (wsConn.readyState === WebSocket.OPEN || wsConn.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const provider = WS_PROVIDERS[wsProviderIdx];
    setWsUi(false, `WS: ${provider.name}...`);

    try {
      const ws = new WebSocket(provider.url);
      wsConn = ws;

      ws.addEventListener("open", () => {
        wsRetryMs = 2000;
        ws.send(provider.subscribeMsg());
        setWsUi(true, `WS · ${provider.name}`);
      });

      ws.addEventListener("message", (evt) => {
        try {
          const parsed = JSON.parse(evt.data);
          const tick = provider.parseTick(parsed);
          if (!tick) return;
          wsPendingRawPrice = tick.price;
          if (!wsRenderTimer) {
            wsRenderTimer = setTimeout(flushWsTick, 120);
          }
        } catch (_err) {
          // Ignore non-JSON or heartbeat frames
        }
      });

      ws.addEventListener("close", () => {
        if (wsConn !== ws) return;
        wsConn = null;
        wsProviderIdx = (wsProviderIdx + 1) % WS_PROVIDERS.length;
        setWsUi(false, "WS: 1M FALLBACK");
        wsReconnectTimer = setTimeout(connectSpotWebSocket, wsRetryMs);
        wsRetryMs = Math.min(30000, wsRetryMs * 2);
      });

      ws.addEventListener("error", () => {
        try {
          ws.close();
        } catch (_err) {
          // Ignore
        }
      });
    } catch (_err) {
      setWsUi(false, "WS: 1M FALLBACK");
    }
  }

  async function refreshDashboard(force = true) {
    if (isFetching) return;
    isFetching = true;
    el.refreshNowBtn.disabled = true;
    setStatus("syncing", "SYNCING");

    try {
      const resp = await fetch(force ? "/api/dashboard?force=1" : "/api/dashboard", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      latestData = data;
      wsBasis = null;
      wsLastDisplayedSpot = Number((data.goldHeadline || {}).spotPrice) || null;

      renderGoldHeadline(data);
      renderIntradayAndSummary(data);
      renderCalendar(data);
      renderNews(data);
      renderCrossAssets(data);
      renderMacro(data);
      renderCot(data);
      renderWeightSliders(data);
      if (!simInitialized) {
        syncSimStateFromLive(data);
      } else {
        updateSimulatorOutput();
      }
      renderErrors(data);
      evaluateAlerts(data);
      if (wsPendingRawPrice !== null && !wsRenderTimer) {
        flushWsTick();
      }

      const dtObj = data.timestampUtc ? new Date(data.timestampUtc) : new Date();
      const timeShort = dtObj.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const latency = data.fetchDurationMs != null ? `${data.fetchDurationMs}ms` : "";
      const coverage = ((data.summary || {}).coverageCount) || 0;
      setStatus(coverage > 0 ? "live" : "error", coverage > 0 ? "LIVE" : "NO FEEDS", `${timeShort} · ${latency}`);
    } catch (err) {
      setStatus("error", "OFFLINE", err.message);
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
    el.countdownText.textContent = autoEnabled ? `${secs}s` : "Off";
    el.countdownBar.style.width = `${autoEnabled ? (secs / AUTO_REFRESH_SECONDS) * 100 : 0}%`;
  }

  function startCountdown() {
    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
      updateSessionClock();
      updateNextCatalystCountdown();
      if (!autoEnabled || isFetching) return;
      const secs = getSecondsLeft();
      if (secs <= 0) {
        refreshDashboard(true);
      } else {
        updateCountdownUi();
      }
    }, 1000);
  }

  // ---- Event Listeners ----
  el.toggleAutoBtn.addEventListener("click", () => {
    if (autoEnabled) {
      pausedRemainingSeconds = getSecondsLeft();
      autoEnabled = false;
    } else {
      autoEnabled = true;
      nextSyncAt = Date.now() + pausedRemainingSeconds * 1000;
    }
    el.toggleAutoBtn.textContent = autoEnabled ? "Pause" : "Resume";
    updateCountdownUi();
  });

  el.refreshNowBtn.addEventListener("click", () => refreshDashboard(true));
  el.copyBriefBtn.addEventListener("click", copyDailyBrief);
  el.exportCsvBtn.addEventListener("click", exportCsvSnapshot);
  el.themeToggleBtn.addEventListener("click", () => {
    applyTheme(document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light");
  });
  el.dismissAlertBtn.addEventListener("click", () => el.alertBanner.classList.add("hidden"));

  el.topCatalystBtn.addEventListener("click", () => {
    setWorkspaceTab("calendar");
    el.workspaceTabs.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  el.workspaceTabs.querySelectorAll("[data-ws-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setWorkspaceTab(btn.getAttribute("data-ws-tab")));
  });

  el.calFilterGroup.querySelectorAll("[data-cal-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeCalFilter = btn.getAttribute("data-cal-filter");
      el.calFilterGroup.querySelectorAll("[data-cal-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      if (latestData) renderCalendar(latestData);
    });
  });

  el.newsFilterGroup.querySelectorAll("[data-news-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeNewsFilter = btn.getAttribute("data-news-filter");
      el.newsFilterGroup.querySelectorAll("[data-news-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      if (latestData) renderNews(latestData);
    });
  });

  document.querySelectorAll("[data-lab-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-lab-tab");
      document.querySelectorAll("[data-lab-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      el.labPanelWeights.classList.toggle("hidden", target !== "weights");
      el.labPanelSimulator.classList.toggle("hidden", target !== "simulator");
      el.labPanelAlerts.classList.toggle("hidden", target !== "alerts");
    });
  });

  document.querySelectorAll("[data-weight-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-weight-preset");
      if (!WEIGHT_PRESETS[key]) return;
      customWeights = { ...WEIGHT_PRESETS[key] };
      saveJsonStorage(STORAGE_KEYS.weights, customWeights);
      if (latestData) {
        renderIntradayAndSummary(latestData);
        renderWeightSliders(latestData);
        updateSimulatorOutput();
      }
      showToast(`Applied "${btn.textContent}" preset.`);
    });
  });

  el.simSyncLiveBtn.addEventListener("click", () => {
    if (latestData) {
      syncSimStateFromLive(latestData);
      showToast("Simulator synced to live readings.");
    }
  });

  el.alertBrowserNotifToggle.addEventListener("change", async () => {
    if (el.alertBrowserNotifToggle.checked && "Notification" in window) {
      if (Notification.permission === "default") {
        const res = await Notification.requestPermission();
        if (res !== "granted") {
          el.alertBrowserNotifToggle.checked = false;
          showToast("Browser notification permission denied.");
        }
      } else if (Notification.permission === "denied") {
        el.alertBrowserNotifToggle.checked = false;
        showToast("Browser notifications are blocked in browser settings.");
      }
    }
  });

  el.saveAlertsBtn.addEventListener("click", () => {
    alertConfig = {
      spotAbove: el.alertSpotAbove.value.trim(),
      spotBelow: el.alertSpotBelow.value.trim(),
      scoreAbove: el.alertScoreAbove.value.trim(),
      scoreBelow: el.alertScoreBelow.value.trim(),
      sound: el.alertSoundToggle.checked,
      browserNotif: el.alertBrowserNotifToggle.checked,
    };
    triggeredAlertFlags.clear();
    saveJsonStorage(STORAGE_KEYS.alerts, alertConfig);
    syncAlertsUiFromConfig();
    if (latestData) evaluateAlerts(latestData);
    showToast("Alert thresholds saved.");
  });

  el.testAlertBtn.addEventListener("click", () => {
    fireAlert("Test Alert: Gold Fundamental Terminal alerts are active.");
  });

  el.clearAlertsBtn.addEventListener("click", () => {
    alertConfig = { spotAbove: "", spotBelow: "", scoreAbove: "", scoreBelow: "", sound: true, browserNotif: false };
    triggeredAlertFlags.clear();
    saveJsonStorage(STORAGE_KEYS.alerts, alertConfig);
    syncAlertsUiFromConfig();
    el.alertBanner.classList.add("hidden");
    showToast("All alert thresholds cleared.");
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && autoEnabled && !isFetching && getSecondsLeft() <= 0) {
      refreshDashboard(true);
    }
  });

  // ---- Init ----
  let savedTheme = "dark";
  let savedTab = "pillars";
  try {
    savedTheme = window.localStorage.getItem(STORAGE_KEYS.theme) || "dark";
    savedTab = window.localStorage.getItem(STORAGE_KEYS.wsTab) || "pillars";
  } catch (_err) {
    // Ignore
  }
  applyTheme(savedTheme);
  setWorkspaceTab(savedTab);
  syncAlertsUiFromConfig();
  updateSessionClock();
  updateCountdownUi();
  startCountdown();
  refreshDashboard(false);
  connectSpotWebSocket();
})();
