/* global LotteryEngine */
(function () {
  'use strict';

  const STORAGE_KEYS = {
    THEME: 'lotcalc_theme_v1',
    VIEW_MODE: 'lotcalc_view_mode_v1',
    SELECTED_IDS: 'lotcalc_selected_ids_v1',
    PREFS: 'lotcalc_prefs_v1',
    CUSTOM_STOCKS: 'lotcalc_custom_stocks_v1',
    JOURNAL: 'lotcalc_journal_v1'
  };

  const state = {
    todayTW: '2026-12-05',
    holidays: ['2026-12-25', '2027-01-01'],
    officialStocks: [],
    customStocks: [],
    selectedIds: new Set(),
    priceOverrides: new Map(),     // stock.id -> number
    applicantOverrides: new Map(), // stock.id -> number
    filterMode: 'active_and_recent',
    searchQuery: '',
    maxBreakRiskPct: null,         // null (all) | 15 | 5
    sortKey: 'none',               // 'none' | 'ev' | 'eff'
    sortDir: 'desc',               // 'desc' | 'asc'
    esbPriceBasis: 'latest',       // 'latest' (興櫃最後成交價) | 'avg' (興櫃加權均價)
    feeDiscount: 0.6,
    depositLeadDays: 1,            // 預設：扣款日前 1 天入帳
    accountCount: 1,
    conservativeAllWin: false,
    journalEntries: [],
    viewMode: 'desktop',           // 'desktop' | 'mobile'
    mobileDetailsExpanded: false,
    mobileFiltersExpanded: false,
    hasSavedSelection: false,
    initializedApplicantEst: false
  };

  // Formatters
  const fmtInt = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 });
  const fmtPrice = new Intl.NumberFormat('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  function formatTWD(num, showPlus = false) {
    if (num === null || num === undefined || !Number.isFinite(num)) return '--';
    const rounded = Math.round(num);
    const prefix = showPlus && rounded > 0 ? '+' : '';
    return `${prefix}NT$ ${fmtInt.format(rounded)}`;
  }

  function formatCompactTWD(num, showPlus = false) {
    if (num === null || num === undefined || !Number.isFinite(num)) return '--';
    const rounded = Math.round(num);
    const sign = rounded < 0 ? '-' : (showPlus && rounded > 0 ? '+' : '');
    return `${sign}$${fmtInt.format(Math.abs(rounded))}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Load persisted local state
  function loadLocalStorage() {
    try {
      const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME);
      if (savedTheme === 'dark' || savedTheme === 'light') {
        document.documentElement.setAttribute('data-theme', savedTheme);
      }

      const savedView = localStorage.getItem(STORAGE_KEYS.VIEW_MODE);
      if (savedView === 'mobile' || savedView === 'desktop') {
        state.viewMode = savedView;
      } else {
        state.viewMode = (window.innerWidth && window.innerWidth <= 768) ? 'mobile' : 'desktop';
      }

      const savedSelected = localStorage.getItem(STORAGE_KEYS.SELECTED_IDS);
      if (savedSelected !== null) {
        const parsedSel = JSON.parse(savedSelected);
        if (Array.isArray(parsedSel)) {
          state.selectedIds = new Set(parsedSel.filter((id) => typeof id === 'string' && id.trim() !== ''));
          state.hasSavedSelection = true;
        }
      }

      const savedPrefs = localStorage.getItem(STORAGE_KEYS.PREFS);
      if (savedPrefs) {
        const p = JSON.parse(savedPrefs);
        if (p && typeof p === 'object') {
          if ([0, 1, 2].includes(Number(p.depositLeadDays))) state.depositLeadDays = Number(p.depositLeadDays);
          if (Number(p.accountCount) >= 1 && Number(p.accountCount) <= 8) state.accountCount = Math.floor(Number(p.accountCount));
          if (typeof p.conservativeAllWin === 'boolean') state.conservativeAllWin = p.conservativeAllWin;
          if ([0.28, 0.38, 0.6, 1].includes(Number(p.feeDiscount))) state.feeDiscount = Number(p.feeDiscount);
          if (p.esbPriceBasis === 'avg' || p.esbPriceBasis === 'latest') state.esbPriceBasis = p.esbPriceBasis;
          if (p.maxBreakRiskPct === null || [5, 15].includes(Number(p.maxBreakRiskPct))) {
            state.maxBreakRiskPct = p.maxBreakRiskPct === null ? null : Number(p.maxBreakRiskPct);
          }
          if (['none', 'ev', 'eff'].includes(p.sortKey)) state.sortKey = p.sortKey;
          if (p.sortDir === 'asc' || p.sortDir === 'desc') state.sortDir = p.sortDir;
          if (['active_and_recent', 'subscribable', 'selected_only'].includes(p.filterMode)) {
            state.filterMode = p.filterMode;
          } else if (p.filterMode === 'all') {
            state.filterMode = 'active_and_recent';
          }
        }
      }

      const savedCustom = localStorage.getItem(STORAGE_KEYS.CUSTOM_STOCKS);
      if (savedCustom) {
        const parsed = JSON.parse(savedCustom);
        if (Array.isArray(parsed)) state.customStocks = parsed;
      }
      const savedJournal = localStorage.getItem(STORAGE_KEYS.JOURNAL);
      if (savedJournal) {
        const parsedJ = JSON.parse(savedJournal);
        if (Array.isArray(parsedJ)) state.journalEntries = parsedJ;
      }
    } catch (_) {
      // Ignore storage errors
    }
  }

  function saveSelectedIds() {
    state.hasSavedSelection = true;
    try {
      localStorage.setItem(STORAGE_KEYS.SELECTED_IDS, JSON.stringify(Array.from(state.selectedIds)));
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEYS.PREFS, JSON.stringify({
        depositLeadDays: state.depositLeadDays,
        accountCount: state.accountCount,
        conservativeAllWin: state.conservativeAllWin,
        feeDiscount: state.feeDiscount,
        esbPriceBasis: state.esbPriceBasis,
        maxBreakRiskPct: state.maxBreakRiskPct,
        sortKey: state.sortKey,
        sortDir: state.sortDir,
        filterMode: state.filterMode
      }));
    } catch (_) {}
  }

  function saveCustomStocks() {
    try {
      localStorage.setItem(STORAGE_KEYS.CUSTOM_STOCKS, JSON.stringify(state.customStocks));
    } catch (_) {}
  }

  function saveJournal() {
    try {
      localStorage.setItem(STORAGE_KEYS.JOURNAL, JSON.stringify(state.journalEntries));
    } catch (_) {}
  }

  function applyViewMode(mode, persist = false) {
    const next = mode === 'mobile' ? 'mobile' : 'desktop';
    state.viewMode = next;
    document.documentElement.setAttribute('data-view-mode', next);

    const desktopBtn = document.getElementById('btn-view-desktop');
    const mobileBtn = document.getElementById('btn-view-mobile');
    if (desktopBtn && mobileBtn) {
      const isMobile = next === 'mobile';
      desktopBtn.classList.toggle('active', !isMobile);
      desktopBtn.setAttribute('aria-pressed', !isMobile ? 'true' : 'false');
      mobileBtn.classList.toggle('active', isMobile);
      mobileBtn.setAttribute('aria-pressed', isMobile ? 'true' : 'false');
    }

    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEYS.VIEW_MODE, next);
      } catch (_) {}
    }

    updateStickyBarVisibility();
  }

  function setMobileDetailsExpanded(expanded) {
    state.mobileDetailsExpanded = Boolean(expanded);
    const panel = document.getElementById('planner-advanced-details');
    const btn = document.getElementById('btn-mobile-toggle-details');
    if (panel) panel.classList.toggle('is-expanded', state.mobileDetailsExpanded);
    if (btn) {
      btn.setAttribute('aria-expanded', state.mobileDetailsExpanded ? 'true' : 'false');
      btn.textContent = state.mobileDetailsExpanded
        ? '📊 收合排程甘特圖、接力診斷與逐日明細 ▴'
        : '📊 展開排程甘特圖、接力診斷與逐日明細 ▾';
    }
  }

  function setMobileFiltersExpanded(expanded) {
    state.mobileFiltersExpanded = Boolean(expanded);
    const panel = document.getElementById('toolbar-advanced-panel');
    const btn = document.getElementById('btn-mobile-toggle-filters');
    if (panel) panel.classList.toggle('is-expanded', state.mobileFiltersExpanded);
    if (btn) {
      btn.setAttribute('aria-expanded', state.mobileFiltersExpanded ? 'true' : 'false');
      btn.textContent = state.mobileFiltersExpanded
        ? '⚙ 收合進階篩選 ＆ 智慧勾選 ▴'
        : '⚙ 進階篩選 ＆ 智慧勾選 ▾';
    }
  }

  function syncControlsFromState() {
    const leadSel = document.getElementById('select-lead-days');
    if (leadSel) leadSel.value = String(state.depositLeadDays);
    const acctSel = document.getElementById('select-account-count');
    if (acctSel) acctSel.value = String(state.accountCount);
    const modeSel = document.getElementById('select-capital-mode');
    if (modeSel) modeSel.value = state.conservativeAllWin ? 'conservative' : 'normal';
    const feeSel = document.getElementById('input-fee-discount');
    if (feeSel) feeSel.value = String(state.feeDiscount);
    const esbSel = document.getElementById('select-esb-basis');
    if (esbSel) esbSel.value = state.esbPriceBasis;
    const riskSel = document.getElementById('select-max-break-risk');
    if (riskSel) riskSel.value = state.maxBreakRiskPct === null ? 'all' : String(state.maxBreakRiskPct);

    document.querySelectorAll('#status-filter-group .pill-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-filter') === state.filterMode);
    });
  }

  function getEffectiveTaiwanTodayISO() {
    let browserToday = '';
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(new Date());
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const d = parts.find((p) => p.type === 'day')?.value;
      if (y && m && d) browserToday = `${y}-${m}-${d}`;
    } catch (_) {}
    if (browserToday && state.todayTW) {
      return browserToday > state.todayTW ? browserToday : state.todayTW;
    }
    return browserToday || state.todayTW;
  }

  function isAlreadyListed(s, todayISO) {
    if (!s || s.isCustom) return false;
    if (s.listDate && todayISO && s.listDate < todayISO) return true;
    if (!s.listDate && s.drawDate && todayISO && s.drawDate < todayISO) return true;
    return s.status === 'completed';
  }

  /**
   * Compute dynamic stock view combining official TWSE data + 興櫃 basis + user inline overrides
   */
  function getComputedStocks() {
    const holidaySet = new Set(state.holidays);
    const effectiveToday = getEffectiveTaiwanTodayISO();
    const activeOfficial = state.officialStocks.filter((s) => !isAlreadyListed(s, effectiveToday));
    const combinedRaw = [...state.customStocks, ...activeOfficial];

    return combinedRaw.map((raw) => {
      const hasPriceOverride = state.priceOverrides.has(raw.id);
      let baseMarketPrice = raw.marketPrice;
      if (raw.isEmergingQuote) {
        if (state.esbPriceBasis === 'avg' && raw.esbAvgPrice > 0) {
          baseMarketPrice = raw.esbAvgPrice;
        } else if (raw.esbLatestPrice > 0) {
          baseMarketPrice = raw.esbLatestPrice;
        }
      }
      const effectiveMarketPrice = hasPriceOverride ? state.priceOverrides.get(raw.id) : baseMarketPrice;

      const baseApplicants = raw.officialApplicants > 0
        ? raw.officialApplicants
        : (raw.interimApplicants > 0 ? raw.interimApplicants : 0);
      const hasAppOverride = state.applicantOverrides.has(raw.id);
      const effectiveApplicants = hasAppOverride
        ? state.applicantOverrides.get(raw.id)
        : baseApplicants;

      const dates = LotteryEngine.computeSubscriptionDates(
        {
          startDate: raw.startDate,
          endDate: raw.endDate,
          drawDate: raw.drawDate,
          listDate: raw.listDate
        },
        holidaySet
      );

      const depositDate = state.depositLeadDays > 0 && dates.deductDate
        ? LotteryEngine.addCalendarDays(dates.deductDate, -state.depositLeadDays)
        : dates.deductDate;
      const lockDays = depositDate && dates.refundDate
        ? Math.max(1, LotteryEngine.diffCalendarDays(depositDate, dates.refundDate))
        : null;
      const holdTradingDays = dates.deductDate && dates.listDate
        ? Math.max(1, LotteryEngine.countTradingDays(dates.deductDate, dates.listDate, holidaySet))
        : null;

      const spread = LotteryEngine.calcSpreadMetrics({
        offerPrice: raw.offerPrice,
        marketPrice: effectiveMarketPrice,
        subShares: raw.subShares || 1000,
        feeDiscount: state.feeDiscount
      });

      const win = LotteryEngine.calcWinRateAndEV({
        underwritingShares: raw.underwritingShares,
        subShares: raw.subShares || 1000,
        applicantCount: effectiveApplicants,
        grossProfit: spread.grossProfit,
        netProfit: spread.netProfit,
        lockAmount: spread.lockAmount,
        lockDays,
        accountCount: state.accountCount
      });

      const risk = LotteryEngine.calcBreakBelowRisk({
        marketPrice: effectiveMarketPrice,
        breakEvenPrice: spread.breakEvenPrice,
        subShares: raw.subShares || 1000,
        winProb: win.winProb,
        dailyVol: raw.realizedDailyVol || null,
        volSource: raw.realizedVolSource || null,
        holdTradingDays,
        marketType: raw.marketType
      });

      const signal = LotteryEngine.getDecisionSignal({
        isCancelled: raw.isCancelled,
        hasMarketPrice: spread.hasMarketPrice,
        spreadPct: spread.spreadPct,
        grossProfit: spread.grossProfit,
        expectedValue: win.expectedValue,
        evPer10k: win.evPer10k,
        breakBelowProbPct: risk.breakBelowProbPct
      });

      return {
        ...raw,
        ...dates,
        depositDate,
        effectiveMarketPrice,
        hasPriceOverride,
        baseApplicants,
        effectiveApplicants,
        hasAppOverride,
        ...spread,
        ...win,
        ...risk,
        signal
      };
    });
  }

  function filterStocks(allStocks) {
    const q = state.searchQuery.trim().toLowerCase();
    const effectiveToday = getEffectiveTaiwanTodayISO();
    const filtered = allStocks.filter((s) => {
      if (isAlreadyListed(s, effectiveToday)) return false;
      if (q) {
        const hay = `${s.code} ${s.name} ${s.marketType || ''} ${s.underwriter || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (state.maxBreakRiskPct !== null) {
        if (s.breakBelowProbPct !== null && s.breakBelowProbPct >= state.maxBreakRiskPct) {
          return false;
        }
      }
      if (state.filterMode === 'selected_only') {
        return state.selectedIds.has(s.id);
      }
      if (state.filterMode === 'subscribable') {
        return !s.isCancelled && (s.status === 'open' || s.status === 'upcoming' || s.isCustom);
      }
      return true;
    });

    if (state.sortKey === 'ev' || state.sortKey === 'eff') {
      const dir = state.sortDir === 'desc' ? -1 : 1;
      const field = state.sortKey === 'eff' ? 'evPer10k' : 'expectedValue';
      filtered.sort((a, b) => {
        const valA = a[field] !== null && a[field] !== undefined ? a[field] : -Infinity;
        const valB = b[field] !== null && b[field] !== undefined ? b[field] : -Infinity;
        if (valA === valB) return 0;
        if (valA === -Infinity) return 1;
        if (valB === -Infinity) return -1;
        return (valA - valB) * dir;
      });
    }
    return filtered;
  }

  function getStatusBadgeHtml(s) {
    if (s.isCustom) return '<span class="badge badge-status-upcoming">自訂模擬</span>';
    if (s.isCancelled) return '<span class="badge signal-cancelled">已取消</span>';
    switch (s.status) {
      case 'open':
        return '<span class="badge badge-status-open">開放申購中</span>';
      case 'upcoming':
        return '<span class="badge badge-status-upcoming">即將申購</span>';
      case 'pending_draw':
        return '<span class="badge badge-status-open">待扣款/抽籤</span>';
      case 'drawn_pending_list':
        return '<span class="badge badge-market">已抽籤待撥券</span>';
      default:
        return '<span class="badge badge-status-done">已結束</span>';
    }
  }

  function getSignalBadgeHtml(sig) {
    return `<span class="badge signal-${sig.level}" title="${escapeHtml(sig.reason)}">${escapeHtml(sig.label)}</span>`;
  }

  function buildSpreadCellHtml(s) {
    if (!s.hasMarketPrice) {
      return s.isDirectKY
        ? '<span class="cell-sub" title="外國企業第一上市依規免登錄興櫃，無興櫃市價，可輸入預估價試算">無興櫃價（可自填預估）</span>'
        : '<span class="cell-sub">輸入市價即算價差</span>';
    }
    const isPos = s.spreadPct >= 0;
    const pillCls = isPos ? 'pos' : 'neg';
    const txtCls = isPos ? 'spread-positive' : 'spread-negative';
    const sign = s.spreadPct > 0 ? '+' : '';

    let riskBadgeHtml = '';
    if (s.breakBelowProbPct !== null && s.breakBelowProbPct !== undefined) {
      const icon = s.breakRiskLevel === 'high' ? '⚠ ' : '';
      const overallText = s.overallLossProbPct !== null ? `｜中籤並破發率 ${s.overallLossProbPct}%` : '';
      const omegaText = s.omegaRatio !== null ? `｜零漂移風報比 ${s.omegaRatio}` : '';
      const tip = `零漂移對數常態模型（不預估漲跌方向）：以${s.volSource} 日波動 ${s.dailyVolPct}%、扣款至撥券 ${s.holdTradingDays} 交易日（期間波動 ±${s.periodVolPct}%）估算，中籤後到撥券日跌破損益兩平價機率約 ${s.breakBelowProbPct}%（若破發下行Put風險約 $${fmtInt.format(s.putRiskPerLot || 0)}${overallText}${omegaText}）`;
      riskBadgeHtml = `<div><span class="risk-tag risk-${s.breakRiskLevel}" title="${escapeHtml(tip)}">${icon}破發 ${s.breakBelowProbPct}%</span></div>`;
    }

    return `
      <div><span class="spread-pct-pill ${pillCls}">${sign}${s.spreadPct.toFixed(2)}%</span></div>
      <div class="mono ${txtCls}" style="font-size: 0.79rem; margin-top: 0.18rem;">
        帳面 ${formatCompactTWD(s.grossProfit, true)} <span class="cell-sub">(實拿 ${formatCompactTWD(s.netProfit, true)})</span>
      </div>
      ${riskBadgeHtml}
    `;
  }

  function buildAppSourceTagHtml(s) {
    if (s.hasAppOverride) {
      return '<span class="app-source-override" title="您手動輸入或套用試算的人數（點「還原真實人數」可恢復）">手動試算人數</span>';
    }
    if (s.officialApplicants > 0) {
      return '<span class="app-source-official" title="臺灣證券交易所抽籤日公布之最終總合格件數">證交所合格件</span>';
    }
    if (s.interimApplicants > 0) {
      const isClosed = s.status === 'pending_draw' || s.interimApplicantsNote === '已截止';
      if (isClosed) {
        return '<span class="app-source-interim" title="市場盤後統計之 3 日截止累計申購筆數（抽籤日剔除重複及餘額不足後為證交所最終合格件）">3日累計筆數</span>';
      }
      return '<span class="app-source-interim" title="截至前一交易日盤後之實際累計申購筆數（申購截止前仍會持續增加）">前日累計筆數</span>';
    }
    if (s.status === 'open') {
      return '首日尚無統計/可試算';
    }
    return '尚未開跑/可輸入試算';
  }

  function buildWinCellMetaHtml(s) {
    if (s.winRatePct !== null) {
      const multiNote = state.accountCount > 1 && s.multiAccountWinPct !== null
        ? `｜${state.accountCount}戶 ${s.multiAccountWinPct.toFixed(2)}%`
        : '';
      return `
        <div class="mono" style="font-weight: 700; font-size: 0.85rem; margin-top: 0.2rem;">
          中籤率 ${s.winRatePct}%
        </div>
        <div class="cell-sub">共 ${fmtInt.format(s.quotaCount)} 籤${multiNote}</div>
      `;
    }
    return `<div class="cell-sub">共 ${fmtInt.format(s.quotaCount)} 籤｜輸入人數算中籤率</div>`;
  }

  function buildEvCellHtml(s) {
    if (s.expectedValue !== null && s.expectedValue !== undefined) {
      const isPos = s.expectedValue >= 0;
      const isHighRiskTrap = isPos && s.breakRiskLevel === 'high';
      const pillCls = isHighRiskTrap ? 'warn' : (isPos ? 'pos' : 'neg');
      const warnIcon = isHighRiskTrap ? ' ⚠' : '';
      const grossLine = s.grossExpectedValue !== null && s.grossExpectedValue !== undefined
        ? `<div class="cell-sub" title="純價差期望值 = 中籤率 × 帳面價差 - $20 手續費">價差EV ${formatCompactTWD(s.grossExpectedValue, true)}</div>`
        : '';
      const omegaLine = s.omegaRatio !== null && s.omegaRatio !== undefined
        ? `<div class="cell-sub" title="零漂移風報比 = 期望獲利 ÷ (中籤破發下行風險 + $20 處理費)">風報比 ${s.omegaRatio}x</div>`
        : (s.breakEvenApplicants && s.breakEvenApplicants > 0
            ? `<div class="cell-sub" title="申購人數低於此門檻時，單次期望值為正">兩平 &le; ${(s.breakEvenApplicants / 10000).toFixed(1)}萬人</div>`
            : '');
      const titleTip = isHighRiskTrap
        ? `⚠ 注意：帳面期望值受超高中籤率放大，但中籤破發機率高達 ${s.breakBelowProbPct}%（扣款至撥券 ${s.holdTradingDays} 交易日）`
        : '實拿期望值 = 中籤率 × 扣稅費實拿淨利 - 未中籤率 × $20';
      return `
        <div><span class="spread-pct-pill ${pillCls}" title="${escapeHtml(titleTip)}">${formatCompactTWD(s.expectedValue, true)}${warnIcon}</span></div>
        ${grossLine}
        ${omegaLine}
      `;
    }
    if (!s.hasMarketPrice) {
      return '<span class="cell-sub">待輸入市價</span>';
    }
    if (s.breakEvenApplicants && s.breakEvenApplicants > 0) {
      return `
        <span class="cell-sub">待輸入人數</span>
        <div class="cell-sub">兩平 &le; ${(s.breakEvenApplicants / 10000).toFixed(1)}萬人</div>
      `;
    }
    return '<span class="cell-sub">--</span>';
  }

  function buildEffCellHtml(s) {
    if (s.evPer10k !== null && s.evPer10k !== undefined) {
      const isPos = s.evPer10k >= 0;
      const isHighRiskTrap = isPos && s.breakRiskLevel === 'high';
      const pillCls = isHighRiskTrap ? 'warn' : (isPos ? 'pos' : 'neg');
      const warnIcon = isHighRiskTrap ? ' ⚠' : '';
      const sign = s.evPer10k > 0 ? '+' : (s.evPer10k < 0 ? '-' : '');
      const absEff = Math.abs(s.evPer10k).toFixed(1);
      const retSign = s.evCapitalReturnPct > 0 ? '+' : '';
      const retLine = isHighRiskTrap && s.overallLossProbPct !== null
        ? `<div class="cell-sub" style="color: var(--overlap-color); font-weight: 600;">中籤破發率 ${s.overallLossProbPct}%</div>`
        : (s.evCapitalReturnPct !== null && s.evCapitalReturnPct !== undefined
            ? `<div class="cell-sub">資金率 ${retSign}${s.evCapitalReturnPct.toFixed(2)}%</div>`
            : '');
      const annLine = s.annualizedEvPct !== null && s.annualizedEvPct !== undefined && s.lockDays
        ? `<div class="cell-sub" title="假設本金從入帳截止日鎖定至退款日共 ${s.lockDays} 天的換算年化期望報酬率">鎖${s.lockDays}天・年化${s.annualizedEvPct > 0 ? '+' : ''}${s.annualizedEvPct}%</div>`
        : '';
      const tip = isHighRiskTrap
        ? `⚠ 高破發警告：雖每萬元效率帳面達 ${sign}$${absEff}/萬，但中籤破發機率高達 ${s.breakBelowProbPct}%（整體實質賠錢機率 ${s.overallLossProbPct}%）`
        : '每投入 NT$10,000 扣款本金所創造的單次期望值';
      return `
        <div><span class="spread-pct-pill ${pillCls}" title="${escapeHtml(tip)}">${sign}$${absEff}/萬${warnIcon}</span></div>
        ${retLine}
        ${annLine}
      `;
    }
    if (!s.hasMarketPrice) {
      return '<span class="cell-sub">待輸入市價</span>';
    }
    return '<span class="cell-sub">待輸入人數</span>';
  }

  /**
   * Render Main Stock Table
   */
  function renderTable(allStocks) {
    const tbody = document.getElementById('lottery-tbody');
    const cardsContainer = document.getElementById('lottery-cards');
    const visible = filterStocks(allStocks);

    // Sync sort indicators & active column styles (desktop + mobile)
    const thEv = document.getElementById('th-sort-ev');
    const thEff = document.getElementById('th-sort-eff');
    const evInd = document.getElementById('ev-sort-indicator');
    const effInd = document.getElementById('eff-sort-indicator');
    if (evInd && thEv) {
      const active = state.sortKey === 'ev';
      evInd.textContent = active ? (state.sortDir === 'desc' ? '↓' : '↑') : '⇅';
      thEv.classList.toggle('sort-active', active);
    }
    if (effInd && thEff) {
      const active = state.sortKey === 'eff';
      effInd.textContent = active ? (state.sortDir === 'desc' ? '↓' : '↑') : '⇅';
      thEff.classList.toggle('sort-active', active);
    }
    const mobileSortSel = document.getElementById('mobile-sort-select');
    if (mobileSortSel) {
      mobileSortSel.value = state.sortKey === 'none' ? 'none' : `${state.sortKey}_${state.sortDir}`;
    }

    // Update upcoming count badge in nav & mobile visible count
    const subscribableCount = allStocks.filter(
      (s) => !s.isCancelled && (s.status === 'open' || s.status === 'upcoming' || s.isCustom)
    ).length;
    document.getElementById('badge-upcoming-count').textContent = String(subscribableCount);

    const mobileCountEl = document.getElementById('mobile-visible-count');
    if (mobileCountEl) mobileCountEl.textContent = String(visible.length);

    if (visible.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="10" style="text-align: center; padding: 2.2rem; color: var(--text-muted);">
            沒有符合目前篩選條件的股票標的，請切換上方篩選標籤或清空搜尋關鍵字。
          </td>
        </tr>
      `;
      if (cardsContainer) {
        cardsContainer.innerHTML = `
          <div class="m-empty-state">
            沒有符合目前篩選條件的股票標的，請切換上方篩選標籤或清空搜尋關鍵字。
          </div>
        `;
      }
      document.getElementById('check-visible-all').checked = false;
      const mobileAllCheck = document.getElementById('mobile-check-all');
      if (mobileAllCheck) mobileAllCheck.checked = false;
      return;
    }

    const rowParts = [];
    const cardParts = [];

    for (const s of visible) {
      const checked = state.selectedIds.has(s.id);
      const disabledAttr = s.isCancelled ? 'disabled' : '';
      const rowClasses = [
        checked ? 'is-selected' : '',
        s.isCancelled ? 'is-cancelled' : ''
      ].filter(Boolean).join(' ');

      // Price & spread display
      const auctionSub = s.auctionAvgPrice
        ? `｜競拍均 $${fmtPrice.format(s.auctionAvgPrice)}`
        : (s.auctionFloorPrice ? `｜底價 $${fmtPrice.format(s.auctionFloorPrice)}` : '');
      const offerTag = s.isPriceProvisional
        ? `<span class="cell-sub" title="競拍完成後將公告實際承銷價">暫定價${escapeHtml(auctionSub)}</span>`
        : (s.provisionalPrice && s.actualPrice && s.provisionalPrice !== s.actualPrice
            ? `<span class="cell-sub">原暫定 ${fmtPrice.format(s.provisionalPrice)}</span>`
            : `<span class="cell-sub">已定價${escapeHtml(auctionSub)}</span>`);

      const priceVal = s.effectiveMarketPrice !== null && s.effectiveMarketPrice !== undefined
        ? s.effectiveMarketPrice
        : '';

      let priceSourceLabel = '點擊輸入參考價';
      const qtSuffix = s.quoteTime ? ` ${s.quoteTime}` : '';
      if (s.hasPriceOverride) {
        priceSourceLabel = '手動微調價';
      } else if (s.isEmergingQuote) {
        if (state.esbPriceBasis === 'avg' && s.esbAvgPrice > 0) {
          priceSourceLabel = s.esbLatestPrice
            ? `興櫃均價${qtSuffix} (成交 $${fmtPrice.format(s.esbLatestPrice)})`
            : `興櫃加權均價${qtSuffix}`;
        } else {
          priceSourceLabel = s.esbAvgPrice
            ? `興櫃即時${qtSuffix} (均價 $${fmtPrice.format(s.esbAvgPrice)})`
            : `興櫃即時${qtSuffix}`;
        }
      } else if (s.isDirectKY) {
        priceSourceLabel = s.auctionFloorPrice
          ? `KY免興櫃｜底價 $${fmtPrice.format(s.auctionFloorPrice)}`
          : 'KY外國企業免興櫃';
      } else if (s.priceSource) {
        priceSourceLabel = `${s.priceSource}${qtSuffix}`;
      }

      const spreadCellHtml = buildSpreadCellHtml(s);

      // Applicant count & win rate display
      const appVal = s.effectiveApplicants > 0 ? s.effectiveApplicants : '';
      const appSourceTag = buildAppSourceTagHtml(s);

      const winMetaHtml = buildWinCellMetaHtml(s);
      const evCellHtml = buildEvCellHtml(s);
      const effCellHtml = buildEffCellHtml(s);

      const leadLabel = state.depositLeadDays === 0 ? '扣款日' : `扣前${state.depositLeadDays}天`;
      const idEsc = escapeHtml(s.id);
      const codeEsc = escapeHtml(s.code);
      const nameEsc = escapeHtml(s.name);
      const sharesLabel = `${fmtPrice.format((s.subShares || 1000) / 1000)} 張`;

      rowParts.push(`
        <tr class="${rowClasses}" data-row-id="${idEsc}">
          <td style="text-align: center;">
            <input
              type="checkbox"
              class="row-check js-stock-check"
              data-id="${idEsc}"
              aria-label="勾選 ${codeEsc} ${nameEsc}"
              ${checked ? 'checked' : ''}
              ${disabledAttr}
            />
          </td>
          <td>
            <div class="stock-cell-top">
              <span class="stock-code">${codeEsc}</span>
              <span class="stock-name">${nameEsc}</span>
            </div>
            <div class="stock-tags">
              ${getStatusBadgeHtml(s)}
              <span class="badge badge-market">${escapeHtml(s.marketType || '公開申購')}</span>
              <span data-cell-signal="${idEsc}">${getSignalBadgeHtml(s.signal)}</span>
            </div>
          </td>
          <td>
            <div class="dates-stack mono">
              <div class="dt-row">
                <span class="dt-tag">申購</span>
                <span>${LotteryEngine.formatShortDate(s.startDate, false)} ~ <strong>${LotteryEngine.formatShortDate(s.endDate, false)}</strong></span>
              </div>
              <div class="dt-row">
                <span class="dt-tag deduct">入帳(${leadLabel})</span>
                <strong>${LotteryEngine.formatShortDate(s.depositDate, true)}</strong>
                <span class="cell-sub">扣 ${LotteryEngine.formatShortDate(s.deductDate, false)}</span>
              </div>
              <div class="dt-row">
                <span class="dt-tag refund">抽 ${LotteryEngine.formatShortDate(s.drawDate, false)}</span>
                <span>退 <strong>${LotteryEngine.formatShortDate(s.refundDate, true)}</strong></span>
                <span class="cell-sub">撥 ${LotteryEngine.formatShortDate(s.listDate, false)}</span>
              </div>
            </div>
          </td>
          <td class="num mono">
            <div style="font-weight: 700; font-size: 0.9rem;">$${fmtPrice.format(s.offerPrice || 0)}</div>
            <div class="cell-sub">${sharesLabel} (${fmtInt.format(s.subShares || 1000)}股)</div>
            <div>${offerTag}</div>
          </td>
          <td class="num">
            <div class="inline-edit-wrap">
              <input
                type="number"
                step="0.01"
                min="0"
                class="inline-input price-input js-price-input"
                data-id="${idEsc}"
                placeholder="輸入市價"
                value="${priceVal}"
                aria-label="${nameEsc} 目前市價"
              />
              <span class="cell-sub">${escapeHtml(priceSourceLabel)}</span>
            </div>
          </td>
          <td class="num" data-cell-spread="${idEsc}">
            ${spreadCellHtml}
          </td>
          <td class="num">
            <div class="inline-edit-wrap">
              <input
                type="number"
                step="100"
                min="0"
                class="inline-input js-applicant-input"
                data-id="${idEsc}"
                placeholder="輸入申購人數"
                value="${appVal}"
                aria-label="${nameEsc} 申購人數"
              />
              <span class="cell-sub">${appSourceTag}</span>
              <div data-cell-win="${idEsc}">${winMetaHtml}</div>
            </div>
          </td>
          <td class="num mono" data-cell-ev="${idEsc}">
            ${evCellHtml}
          </td>
          <td class="num mono" data-cell-eff="${idEsc}">
            ${effCellHtml}
          </td>
          <td class="num mono">
            <div style="font-weight: 700; font-size: 0.9rem;">${formatCompactTWD(s.lockAmount, false)}</div>
            <div class="cell-sub">含 $20 費 + $50 郵</div>
            <div style="margin-top: 0.3rem; display: inline-flex; gap: 0.28rem; flex-wrap: wrap; justify-content: flex-end;">
              <button type="button" class="btn btn-sm js-add-journal" data-id="${idEsc}" style="padding: 0.16rem 0.45rem; font-size: 0.72rem;">
                ＋記帳
              </button>
            </div>
          </td>
        </tr>
      `);

      cardParts.push(`
        <article class="m-stock-card ${rowClasses}" data-card-id="${idEsc}">
          <div class="m-card-head">
            <label class="m-card-title-group" style="cursor: ${s.isCancelled ? 'default' : 'pointer'};">
              <input
                type="checkbox"
                class="row-check m-card-check js-stock-check"
                data-id="${idEsc}"
                aria-label="勾選 ${codeEsc} ${nameEsc}"
                ${checked ? 'checked' : ''}
                ${disabledAttr}
              />
              <div class="m-card-identity">
                <div class="m-card-name-row">
                  <span class="stock-code">${codeEsc}</span>
                  <span class="stock-name">${nameEsc}</span>
                </div>
                <div class="stock-tags">
                  ${getStatusBadgeHtml(s)}
                  <span class="badge badge-market">${escapeHtml(s.marketType || '公開申購')}</span>
                  <span data-cell-signal="${idEsc}">${getSignalBadgeHtml(s.signal)}</span>
                </div>
              </div>
            </label>
            <div class="m-card-spread" data-cell-spread="${idEsc}">
              ${spreadCellHtml}
            </div>
          </div>

          <div class="m-metrics-grid">
            <div class="m-metric-box">
              <span class="m-metric-lbl">期望值 (EV)</span>
              <div class="m-metric-val mono" data-cell-ev="${idEsc}">${evCellHtml}</div>
            </div>
            <div class="m-metric-box">
              <span class="m-metric-lbl">每萬元效率</span>
              <div class="m-metric-val mono" data-cell-eff="${idEsc}">${effCellHtml}</div>
            </div>
            <div class="m-metric-box">
              <span class="m-metric-lbl">單戶扣款本金</span>
              <div class="m-metric-val mono">
                <div style="font-weight: 700;">${formatCompactTWD(s.lockAmount, false)}</div>
                <div class="cell-sub">承銷 $${fmtPrice.format(s.offerPrice || 0)} × ${sharesLabel}</div>
                <div>${offerTag}</div>
              </div>
            </div>
          </div>

          <div class="m-dates-grid mono">
            <div class="m-date-item">
              <span class="dt-tag">申購</span>
              <span>${LotteryEngine.formatShortDate(s.startDate, false)}~<strong>${LotteryEngine.formatShortDate(s.endDate, false)}</strong></span>
            </div>
            <div class="m-date-item">
              <span class="dt-tag deduct">入帳(${leadLabel})</span>
              <strong>${LotteryEngine.formatShortDate(s.depositDate, true)}</strong>
            </div>
            <div class="m-date-item">
              <span class="dt-tag">扣款</span>
              <span>${LotteryEngine.formatShortDate(s.deductDate, false)}</span>
            </div>
            <div class="m-date-item">
              <span class="dt-tag">抽籤</span>
              <span>${LotteryEngine.formatShortDate(s.drawDate, false)}</span>
            </div>
            <div class="m-date-item">
              <span class="dt-tag refund">退款</span>
              <strong>${LotteryEngine.formatShortDate(s.refundDate, true)}</strong>
            </div>
            <div class="m-date-item">
              <span class="dt-tag">撥券</span>
              <span>${LotteryEngine.formatShortDate(s.listDate, false)}</span>
            </div>
          </div>

          <div class="m-edit-footer">
            <div class="m-input-field">
              <label>目前市價（${escapeHtml(priceSourceLabel)}）</label>
              <input
                type="number"
                step="0.01"
                min="0"
                class="inline-input js-price-input"
                data-id="${idEsc}"
                placeholder="輸入市價"
                value="${priceVal}"
                aria-label="${nameEsc} 目前市價（手機版）"
              />
            </div>
            <div class="m-input-field">
              <label>申購人數（${appSourceTag}）</label>
              <input
                type="number"
                step="100"
                min="0"
                class="inline-input js-applicant-input"
                data-id="${idEsc}"
                placeholder="輸入申購人數"
                value="${appVal}"
                aria-label="${nameEsc} 申購人數（手機版）"
              />
              <div data-cell-win="${idEsc}">${winMetaHtml}</div>
            </div>
            <button type="button" class="btn btn-sm m-journal-btn js-add-journal" data-id="${idEsc}">
              ＋記帳
            </button>
          </div>
        </article>
      `);
    }

    tbody.innerHTML = rowParts.join('');
    if (cardsContainer) cardsContainer.innerHTML = cardParts.join('');

    // Sync select-all checkboxes (desktop + mobile)
    const selectableVisible = visible.filter((s) => !s.isCancelled);
    const allChecked = selectableVisible.length > 0 && selectableVisible.every((s) => state.selectedIds.has(s.id));
    document.getElementById('check-visible-all').checked = allChecked;
    const mobileAllCheck = document.getElementById('mobile-check-all');
    if (mobileAllCheck) mobileAllCheck.checked = allChecked;
  }

  /**
   * Render Multi-Stock Capital Overlap & Relay Planner (Core Requirement #3)
   */
  function renderCapitalPlanner(allStocks) {
    const selectedStocks = allStocks.filter((s) => state.selectedIds.has(s.id) && !s.isCancelled);
    const emptyEl = document.getElementById('planner-empty-state');
    const bodyEl = document.getElementById('planner-active-body');
    const stickyBar = document.getElementById('sticky-summary-bar');
    const calBtnCountEl = document.getElementById('cal-btn-count');
    const stickyCalCountEl = document.getElementById('sticky-cal-count');

    if (calBtnCountEl) calBtnCountEl.textContent = String(selectedStocks.length);
    if (stickyCalCountEl) stickyCalCountEl.textContent = String(selectedStocks.length);

    if (selectedStocks.length === 0) {
      emptyEl.hidden = false;
      bodyEl.hidden = true;
      stickyBar.classList.remove('visible');
      return;
    }

    emptyEl.hidden = true;
    bodyEl.hidden = false;

    const result = LotteryEngine.analyzeCapitalSchedule(selectedStocks, {
      depositLeadDays: state.depositLeadDays,
      accountCount: state.accountCount,
      conservativeAllWin: state.conservativeAllWin,
      holidays: state.holidays
    });

    // Update KPI 1: Minimum Required Capital
    const leadDesc = state.depositLeadDays === 0
      ? '扣款日凌晨前入帳'
      : `扣款日前 ${state.depositLeadDays} 天入帳`;
    const acctDesc = state.accountCount > 1 ? `・共 ${state.accountCount} 戶` : '';
    document.getElementById('kpi-min-cap-label').textContent = `最低需準備總本金（${leadDesc}${acctDesc}）`;
    document.getElementById('kpi-min-capital').textContent = formatTWD(result.minRequiredCapital);

    if (result.savedCapital > 0) {
      document.getElementById('kpi-saved-summary').innerHTML =
        `獨立全備需 ${formatCompactTWD(result.naiveSumCapital)}｜<span class="saved-tag">退款接力省下 ${formatCompactTWD(result.savedCapital)}</span>`;
    } else {
      document.getElementById('kpi-saved-summary').textContent =
        result.count > 1
          ? `所選 ${result.count} 檔扣款期完全重疊，需全額備妥`
          : (state.accountCount > 1 ? `單戶需備 ${formatCompactTWD(result.minRequiredPerAccount)}` : '含 $20 申購處理費與 $50 郵寄工本費');
    }

    // Update KPI 2: Track Count
    document.getElementById('kpi-track-count').textContent =
      `需 ${result.tracks.length} 套資金池`;
    document.getElementById('kpi-track-sub').textContent =
      `勾選 ${result.count} 檔股票・成功退款接力 ${result.relays.length} 次`;

    // Update KPI 3: Combined Win Probability, Total EV & Portfolio Per-10k Efficiency
    if (result.combinedAtLeastOneWinPct !== null) {
      document.getElementById('kpi-combo-win').textContent =
        `${result.combinedAtLeastOneWinPct.toFixed(2)}%`;
      if (result.totalExpectedValue !== null) {
        const effSign = result.portfolioEvPer10k > 0 ? '+' : (result.portfolioEvPer10k < 0 ? '-' : '');
        const effTag = result.portfolioEvPer10k !== null
          ? `｜<span class="saved-tag" title="依「實際最低需備本金」計算之資金效率；若無退款接力僅 ${result.naivePortfolioEvPer10k !== null ? (result.naivePortfolioEvPer10k > 0 ? '+' : '') + '$' + result.naivePortfolioEvPer10k.toFixed(1) + '/萬' : '--'}">每萬 ${effSign}$${Math.abs(result.portfolioEvPer10k).toFixed(1)}/萬</span>`
          : '';
        document.getElementById('kpi-combo-ev').innerHTML =
          `總 EV ${formatCompactTWD(result.totalExpectedValue, true)}${effTag}`;
      } else {
        document.getElementById('kpi-combo-ev').textContent = '輸入市價即可計算組合期望值與每萬元效率';
      }
    } else {
      document.getElementById('kpi-combo-win').textContent = '待輸入人數';
      document.getElementById('kpi-combo-ev').textContent = '所選標的尚無人數統計，可點「預估未開跑股人數」或手動輸入試算';
    }

    // Update KPI 4: Handling fees & All-win net profit
    const sumNetProfit = selectedStocks.reduce(
      (acc, s) => acc + ((s.netProfit || 0) * state.accountCount),
      0
    );
    document.getElementById('kpi-fees-and-profit').textContent =
      `${formatCompactTWD(result.totalHandlingFees)} 費 / ${formatCompactTWD(sumNetProfit, true)}`;
    document.getElementById('kpi-conservative-note').textContent =
      `若極端幸運檔檔中籤峰值：${formatCompactTWD(result.conservativePeakCapital)}`;

    // Render Swimlane Gantt Chart
    renderGanttChart(result);

    // Render Relay & Overlap Diagnostics
    const relayList = document.getElementById('relay-diag-list');
    if (result.relays.length === 0) {
      relayList.innerHTML = `
        <li class="diag-item" style="color: var(--text-muted);">
          目前勾選的股票之間沒有可接力的時間差（前檔退款日皆晚於下檔入帳截止日）。可嘗試勾選跨週標的（如 8058 耐特 + 7874 禾碩康-KY）查看退款接力效果！
        </li>
      `;
    } else {
      relayList.innerHTML = result.relays.map((r) => {
        const diffNote = r.topUpNeeded > 0
          ? `再補差額 <strong>${formatCompactTWD(r.topUpNeeded)}</strong> 即可接力抽`
          : `<strong>免補差額</strong>直接全額覆蓋`;
        return `
          <li class="diag-item">
            <span class="diag-badge-relay">第 ${r.trackIndex} 套資金接力</span>
            <strong>${escapeHtml(r.fromCode)} ${escapeHtml(r.fromName)}</strong> 於
            <span class="mono">${LotteryEngine.formatShortDate(r.fromReleaseDate, true)}</span> 早上退回
            <span class="mono">${formatCompactTWD(r.fromRefundAmount)}</span>，來得及供應
            <strong>${escapeHtml(r.toCode)} ${escapeHtml(r.toName)}</strong> 於
            <span class="mono">${LotteryEngine.formatShortDate(r.toDepositDate, true)}</span> 入帳（${LotteryEngine.formatShortDate(r.toDeductDate, false)} 扣款），${diffNote}！
          </li>
        `;
      }).join('');
    }

    const overlapList = document.getElementById('overlap-diag-list');
    if (result.overlaps.length === 0) {
      overlapList.innerHTML = `
        <li class="diag-item" style="color: var(--relay-color);">
          🎉 太棒了！您勾選的 ${result.count} 檔股票完全沒有扣款撞期，僅需 <strong>1 套資金池（${formatTWD(result.minRequiredCapital)}）</strong> 就能從頭抽到尾！
        </li>
      `;
    } else {
      overlapList.innerHTML = result.overlaps.slice(0, 8).map((ov) => `
        <li class="diag-item">
          <span class="diag-badge-overlap">撞期重疊</span>
          <strong>${escapeHtml(ov.stockA.code)} ${escapeHtml(ov.stockA.name)}</strong> 與
          <strong>${escapeHtml(ov.stockB.code)} ${escapeHtml(ov.stockB.name)}</strong> 在
          <span class="mono">${LotteryEngine.formatShortDate(ov.overlapStart, false)} ~ ${LotteryEngine.formatShortDate(ov.overlapEndInclusive, false)}</span>
          同時鎖住資金（前者 ${LotteryEngine.formatShortDate(ov.stockA.releaseDate, false)} 才退，趕不上下者 ${LotteryEngine.formatShortDate(ov.stockB.depositDate, false)} 入帳）。
        </li>
      `).join('') + (result.overlaps.length > 8
        ? `<li class="diag-item" style="color: var(--text-muted);">…及其他 ${result.overlaps.length - 8} 組重疊區間（詳見上方甘特圖泳道）</li>`
        : '');
    }

    // Render Daily Cash-Flow Ledger
    const ledgerTbody = document.getElementById('ledger-tbody');
    ledgerTbody.innerHTML = result.dailyLedger.map((row) => {
      const refHtml = row.refunds.length > 0
        ? row.refunds.map((r) => `<span style="color: var(--relay-color); font-weight: 600;">+${formatCompactTWD(r.amount)} (${escapeHtml(r.code)} ${escapeHtml(r.name)} 退款)</span>`).join('<br/>')
        : '<span class="cell-sub">—</span>';

      const lockHtml = row.locks.length > 0
        ? row.locks.map((l) => `<span style="color: var(--overlap-color); font-weight: 600;">-${formatCompactTWD(l.amount)} (${escapeHtml(l.code)} ${escapeHtml(l.name)} 備款，${LotteryEngine.formatShortDate(l.deductDate, false)}扣)</span>`).join('<br/>')
        : '<span class="cell-sub">—</span>';

      return `
        <tr>
          <td class="mono" style="font-weight: 600;">${escapeHtml(row.dateLabel)}</td>
          <td class="mono">${refHtml}</td>
          <td class="mono">${lockHtml}</td>
          <td class="num mono">${formatCompactTWD(row.lockedCapitalAfterDay)}</td>
          <td class="num mono" style="font-weight: 700; color: var(--brand-primary);">${formatCompactTWD(row.remainingAccountCash)}</td>
        </tr>
      `;
    }).join('');

    // Sync Sticky Bar
    document.getElementById('sticky-count').textContent = `${result.count} 檔`;
    document.getElementById('sticky-min-cap').textContent = formatTWD(result.minRequiredCapital);
    document.getElementById('sticky-saved').textContent = formatTWD(result.savedCapital);
    document.getElementById('sticky-tracks').textContent = `${result.tracks.length} 套`;
    updateStickyBarVisibility();
  }

  function renderGanttChart(result) {
    const gridEl = document.getElementById('gantt-grid');
    if (!result.calendarRange) {
      gridEl.innerHTML = '';
      return;
    }

    const { start: rangeStart, totalDays, days } = result.calendarRange;
    gridEl.style.setProperty('--total-days', String(totalDays));
    gridEl.style.minWidth = `${Math.max(700, 155 + totalDays * 52)}px`;

    const headerCellsHtml = days.map((d) => `
      <div class="gantt-day-cell mono ${d.isHolidayOrWeekend ? 'weekend' : ''}">
        <span>${escapeHtml(d.shortLabel)}</span>
        <span class="wk">${escapeHtml(d.weekday)}</span>
      </div>
    `).join('');

    const tracksHtml = result.tracks.map((tr) => {
      const colorClass = `track-c${((tr.trackIndex - 1) % 5) + 1}`;
      const bgCells = days.map((d) => `<div class="gantt-lane-bg-cell ${d.isHolidayOrWeekend ? 'weekend' : ''}"></div>`).join('');

      const barsHtml = tr.items.map((it) => {
        const startIdx = LotteryEngine.diffCalendarDays(rangeStart, it.depositDate);
        const endIdx = LotteryEngine.diffCalendarDays(rangeStart, it.effectiveReleaseDate);
        const spanDays = Math.max(1, endIdx - startIdx);

        const leftPct = (startIdx / totalDays) * 100;
        const widthPct = (spanDays / totalDays) * 100;
        const relayTag = it.relayedFrom
          ? `↺ 接力${it.relayedFrom.name} `
          : '';
        const tooltip = `${it.code} ${it.name}｜需備款 ${formatCompactTWD(it.totalLockAmount)}｜入帳 ${LotteryEngine.formatShortDate(it.depositDate)} ➔ 扣款 ${LotteryEngine.formatShortDate(it.deductDate)} ➔ 抽籤 ${LotteryEngine.formatShortDate(it.drawDate)} ➔ 退款 ${LotteryEngine.formatShortDate(it.effectiveReleaseDate)}早`;

        return `
          <div
            class="gantt-bar ${colorClass}"
            style="left: calc(${leftPct.toFixed(4)}% + 2px); width: calc(${widthPct.toFixed(4)}% - 4px);"
            title="${escapeHtml(tooltip)}"
          >
            <div class="gantt-bar-title">${escapeHtml(relayTag)}${escapeHtml(it.code)} ${escapeHtml(it.name)}</div>
            <div class="gantt-bar-meta">${formatCompactTWD(it.totalLockAmount)}｜${LotteryEngine.formatShortDate(it.depositDate, false)}入➔${LotteryEngine.formatShortDate(it.effectiveReleaseDate, false)}退</div>
          </div>
        `;
      }).join('');

      return `
        <div class="gantt-track-row">
          <div class="gantt-track-label">
            <span class="track-title">第 ${tr.trackIndex} 套資金池</span>
            <span class="track-cap">峰值 ${formatCompactTWD(tr.trackRequiredCapital)}</span>
          </div>
          <div class="gantt-lane">
            ${bgCells}
            ${barsHtml}
          </div>
        </div>
      `;
    }).join('');

    gridEl.innerHTML = `
      <div class="gantt-header-row">
        <div class="gantt-track-label">
          <span class="track-title" style="font-size: 0.78rem; color: var(--text-secondary);">資金套數 / 日期</span>
        </div>
        <div class="gantt-days-header">${headerCellsHtml}</div>
      </div>
      ${tracksHtml}
    `;
  }

  /**
   * Render Custom Sandbox List (Tab 2)
   */
  function renderCustomSandboxList() {
    const container = document.getElementById('custom-stocks-list');
    if (state.customStocks.length === 0) {
      container.innerHTML = '<p style="color: var(--text-muted); font-size: 0.85rem; margin: 0;">尚未新增自訂標的。使用上方表單即可建立模擬抽籤股票！</p>';
      return;
    }

    container.innerHTML = `
      <div class="table-scroll">
        <table class="lottery-table" style="min-width: 600px;">
          <thead>
            <tr>
              <th>代號 / 名稱</th>
              <th class="num">承銷價</th>
              <th class="num">市價</th>
              <th>申購截止日</th>
              <th>抽籤日</th>
              <th class="num">操作</th>
            </tr>
          </thead>
          <tbody>
            ${state.customStocks.map((c) => `
              <tr>
                <td><strong>${escapeHtml(c.code)} ${escapeHtml(c.name)}</strong></td>
                <td class="num mono">$${fmtPrice.format(c.offerPrice)}</td>
                <td class="num mono">$${fmtPrice.format(c.marketPrice)}</td>
                <td class="mono">${escapeHtml(c.endDate)}</td>
                <td class="mono">${escapeHtml(c.drawDate)}</td>
                <td class="num">
                  <button type="button" class="btn btn-sm js-del-custom" data-id="${escapeHtml(c.id)}">刪除</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  /**
   * Render Personal Lottery Journal (Tab 3)
   */
  function renderJournal() {
    const countBadge = document.getElementById('badge-journal-count');
    countBadge.textContent = String(state.journalEntries.length);

    let totalApps = 0;
    let totalWins = 0;
    let totalFees = 0;
    let totalGrossWin = 0;

    for (const j of state.journalEntries) {
      const accts = Math.max(1, Number(j.accounts) || 1);
      totalApps += accts;
      const won = j.result === 'won';
      if (won) totalWins += 1;
      const fee = accts * 20 + (won ? 50 : 0);
      totalFees += fee;
      if (won) totalGrossWin += Number(j.profit) || 0;
    }

    const netPnl = totalGrossWin - totalFees;
    const winPct = totalApps > 0 ? (totalWins / totalApps) * 100 : 0;
    const avgRet = totalApps > 0 ? netPnl / totalApps : 0;

    document.getElementById('j-total-runs').textContent = `${fmtInt.format(totalApps)} 次`;
    document.getElementById('j-win-rate').textContent = `中籤 ${totalWins} 次（勝率 ${winPct.toFixed(2)}%）`;
    document.getElementById('j-total-fees').textContent = formatTWD(totalFees);
    document.getElementById('j-net-pnl').textContent = formatTWD(netPnl, true);
    document.getElementById('j-avg-return').textContent = formatTWD(avgRet, true);

    const tbody = document.getElementById('journal-tbody');
    if (state.journalEntries.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" style="text-align: center; padding: 1.8rem; color: var(--text-muted);">
            尚無抽籤紀錄。您可以在「公開申購總覽」點擊任一股票右側的「＋記帳」，或用上方表單手動新增！
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = state.journalEntries.map((j) => {
      const accts = Math.max(1, Number(j.accounts) || 1);
      const won = j.result === 'won';
      const fee = accts * 20 + (won ? 50 : 0);
      const net = (won ? (Number(j.profit) || 0) : 0) - fee;
      const netCls = net >= 0 ? 'spread-positive' : 'spread-negative';
      return `
        <tr>
          <td class="mono">${escapeHtml(j.date)}</td>
          <td><strong>${escapeHtml(j.stock)}</strong></td>
          <td class="num mono">${accts} 戶</td>
          <td>${won ? '<span class="badge signal-strong">🎉 中籤</span>' : '<span class="badge badge-market">未中籤</span>'}</td>
          <td class="num mono">-$${fmtInt.format(fee)}</td>
          <td class="num mono ${netCls}">${formatCompactTWD(net, true)}</td>
          <td class="num">
            <button type="button" class="btn btn-sm js-del-journal" data-jid="${escapeHtml(j.jid)}">移除</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderAll() {
    const computed = getComputedStocks();
    renderTable(computed);
    renderCapitalPlanner(computed);
    renderCustomSandboxList();
    renderJournal();
  }

  /**
   * Update single row spread/win cells + capital planner WITHOUT destroying focused input DOM
   */
  function refreshCalculationsKeepFocus() {
    const computed = getComputedStocks();
    const byId = new Map(computed.map((s) => [s.id, s]));

    document.querySelectorAll('[data-cell-spread]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-spread');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildSpreadCellHtml(s);
    });

    document.querySelectorAll('[data-cell-win]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-win');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildWinCellMetaHtml(s);
    });

    document.querySelectorAll('[data-cell-ev]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-ev');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildEvCellHtml(s);
    });

    document.querySelectorAll('[data-cell-eff]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-eff');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildEffCellHtml(s);
    });

    document.querySelectorAll('[data-cell-signal]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-signal');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = getSignalBadgeHtml(s.signal);
    });

    // Keep desktop & mobile peer inputs in sync without touching the currently focused element
    document.querySelectorAll('.js-price-input').forEach((inp) => {
      if (inp === document.activeElement) return;
      const id = inp.getAttribute('data-id');
      const s = byId.get(id);
      if (!s) return;
      inp.value = s.effectiveMarketPrice !== null && s.effectiveMarketPrice !== undefined ? s.effectiveMarketPrice : '';
    });

    document.querySelectorAll('.js-applicant-input').forEach((inp) => {
      if (inp === document.activeElement) return;
      const id = inp.getAttribute('data-id');
      const s = byId.get(id);
      if (!s) return;
      inp.value = s.effectiveApplicants > 0 ? s.effectiveApplicants : '';
    });

    renderCapitalPlanner(computed);
  }

  /**
   * Smart Demo Preset: Select 3 real cross-date stocks showing both overlap & refund relay!
   */
  function applyCrossDateDemo3() {
    const all = getComputedStocks().filter((s) => !s.isCancelled);
    state.selectedIds.clear();

    // Try finding 8058 耐特 (12/10 deduct, 12/14 refund) + 4565 宏偉 (12/11 deduct) + 7874 禾碩康-KY (12/15 deduct)
    const targetCodes = ['8058', '4565', '7874'];
    const matched = [];
    for (const code of targetCodes) {
      const found = all.find((s) => s.code === code && (s.status === 'upcoming' || s.status === 'open'));
      if (found) matched.push(found);
    }

    if (matched.length >= 2) {
      matched.forEach((s) => state.selectedIds.add(s.id));
    } else {
      all.slice(0, 3).forEach((s) => state.selectedIds.add(s.id));
    }
    saveSelectedIds();
    renderAll();
  }

  /**
   * Rough applicant estimator for stocks WITHOUT any real count yet (not started / day 1).
   * Calibrated on recent real final counts (e.g. 碩禾 42k profit/8萬本金 → 17.8萬件, 天二 21k → 8.8萬件,
   * 耐特 12.7k/6萬 → 4.8萬件, 貝爾威勒 94k/45萬 → 約 1.8萬件):
   *   est ≈ 3.6 × 帳面價差 × 本金門檻係數，高本金（> 10 萬）以平方反比大幅過濾散戶。
   * Never overrides official TWSE counts or real market daily cumulative counts.
   */
  function estimateApplicantsForStock(s) {
    const lock = s.lockAmount > 0 ? s.lockAmount : 100000;
    const capitalFactor = lock > 100000
      ? Math.pow(100000 / lock, 2)
      : Math.min(1.4, Math.pow(100000 / lock, 0.2));
    if (s.hasMarketPrice && s.spreadPct <= 0) return 3000;
    const profitBasis = s.hasMarketPrice ? Math.max(0, s.grossProfit || 0) : 10000;
    const raw = 3.6 * profitBasis * capitalFactor;
    return Math.round(Math.max(3000, Math.min(250000, raw)) / 1000) * 1000;
  }

  function applySmartApplicantEstimate() {
    const computed = getComputedStocks();
    for (const s of computed) {
      if (s.isCancelled || s.baseApplicants > 0) continue;
      state.applicantOverrides.set(s.id, estimateApplicantsForStock(s));
    }
    renderAll();
  }

  /**
   * Export selected stocks to iCalendar (.ics) file with notification at 12:00 PM on final subscription day (endDate)
   */
  function exportSelectedToICS() {
    const computed = getComputedStocks().filter((s) => state.selectedIds.has(s.id) && !s.isCancelled);
    if (computed.length === 0) {
      window.alert('請先勾選至少 1 檔股票再匯出行事曆！');
      return;
    }

    const icsContent = LotteryEngine.buildLotteryCalendarICS(computed, {
      accountCount: state.accountCount
    });

    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `taiwan-stock-lottery-${state.todayTW}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * Open Batch Add-to-Calendar Modal grouping all checked stocks by final subscription date (endDate)
   */
  function openCalendarModal() {
    const selectedStocks = getComputedStocks().filter((s) => state.selectedIds.has(s.id) && !s.isCancelled);
    if (selectedStocks.length === 0) {
      window.alert('請先在下方清單勾選至少 1 檔股票，再一起加入行事曆！');
      return;
    }

    const groups = LotteryEngine.groupStocksByDeadline(selectedStocks, state.accountCount);
    const modal = document.getElementById('calendar-modal');
    const titleEl = document.getElementById('cal-modal-title');
    const subEl = document.getElementById('cal-modal-sub');
    const icsCountEl = document.getElementById('cal-modal-ics-count');
    const hintEl = document.getElementById('cal-gcal-hint');
    const groupsEl = document.getElementById('cal-google-groups');

    const acctNote = state.accountCount > 1 ? `・共 ${state.accountCount} 戶` : '';
    titleEl.textContent = `📅 勾選股票一起加行事曆（共 ${selectedStocks.length} 檔${acctNote}）`;
    subEl.textContent = groups.length === 1
      ? `所有勾選標的皆於 ${groups[0].shortDate} 截止，已合併為 1 則中午 12:00 推播提醒（含即時查詢網址）`
      : `分布於 ${groups.length} 個最後申購日，同日標的已自動合併為中午 12:00 提醒（含即時查詢網址）`;
    icsCountEl.textContent = String(selectedStocks.length);

    if (groups.length === 0) {
      hintEl.textContent = '目前勾選的標的缺少最後申購日資訊，請改用上方 .ics 匯出或補齊日期。';
      groupsEl.innerHTML = '';
    } else {
      hintEl.textContent = groups.length === 1
        ? `您勾選的 ${selectedStocks.length} 檔股票都在同一天截止，已自動打包成 1 則提醒，點一次即可全部加入 Google 行事曆：`
        : `您勾選的 ${selectedStocks.length} 檔股票分布於 ${groups.length} 個截止日；同日已自動合併，或直接用上方「方式一」一鍵匯入全部日期：`;

      groupsEl.innerHTML = groups.map((grp) => {
        const isPast = state.todayTW && grp.endDate < state.todayTW;
        const pastBadge = isPast ? '<span class="cal-past-pill">已過最後申購日</span>' : '';
        const countLabel = grp.stockCount > 1 ? `合併 ${grp.stockCount} 檔` : '1 檔';
        const btnLabel = grp.stockCount > 1
          ? `＋ 一次加入這 ${grp.stockCount} 檔`
          : '＋ 加入 Google 行事曆';

        return `
          <div class="cal-group-card">
            <div class="cal-group-info">
              <div class="cal-group-top">
                <span class="cal-date-pill">${escapeHtml(grp.shortDate)} 12:00 提醒</span>
                <span class="cal-count-pill">${escapeHtml(countLabel)}</span>
                ${pastBadge}
              </div>
              <div class="cal-group-stocks">${escapeHtml(grp.stockNamesSummary)}</div>
              <div class="cal-group-meta mono">
                最後申購日 ${escapeHtml(grp.endDate)} 13:30 截止｜該批合計需備款 ${formatTWD(grp.totalLockAmount)}
              </div>
            </div>
            <a href="${escapeHtml(grp.googleCalendarUrl)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">
              ${escapeHtml(btnLabel)}
            </a>
          </div>
        `;
      }).join('');
    }

    modal.hidden = false;
  }

  function closeCalendarModal() {
    const modal = document.getElementById('calendar-modal');
    if (modal) modal.hidden = true;
  }

  function updateStickyBarVisibility() {
    const stickyBar = document.getElementById('sticky-summary-bar');
    const plannerEl = document.getElementById('planner-panel');
    const overviewActive = document.getElementById('tab-overview').classList.contains('active');
    if (!overviewActive || state.selectedIds.size === 0 || !plannerEl) {
      stickyBar.classList.remove('visible');
      return;
    }
    const rect = plannerEl.getBoundingClientRect();
    if (rect.bottom < 80) {
      stickyBar.classList.add('visible');
    } else {
      stickyBar.classList.remove('visible');
    }
  }

  function formatTaipeiDateTime(unixSec) {
    const ts = Number(unixSec);
    if (!Number.isFinite(ts) || ts <= 0) return { quoteDate: null, quoteTime: null };
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).formatToParts(new Date(ts * 1000));
      const get = (t) => parts.find((p) => p.type === t)?.value || '';
      const y = get('year');
      const m = get('month');
      const d = get('day');
      const hh = get('hour');
      const mm = get('minute');
      return {
        quoteDate: y && m && d ? `${y}-${m}-${d}` : null,
        quoteTime: hh && mm ? `${hh}:${mm}` : null
      };
    } catch (_) {
      return { quoteDate: null, quoteTime: null };
    }
  }

  /**
   * Fetch live real-time quotes directly from browser (works on static GitHub Pages via CORS!)
   * Covers 上市 / 上櫃 (TWS:code:STOCK) and 興櫃 ESB (TWG:code:STOCK) in one sub-second request.
   */
  async function refreshLiveQuotesInBrowser(stocks) {
    const active = (stocks || []).filter((s) => s && !s.isCancelled && s.code);
    if (active.length === 0) return { updatedCount: 0 };

    const uniqueCodes = Array.from(new Set(active.map((s) => String(s.code).trim()).filter(Boolean)));
    const symbols = [];
    for (const code of uniqueCodes) {
      symbols.push(`TWS:${code}:STOCK`, `TWG:${code}:STOCK`);
    }

    const liveMap = new Map();
    const chunkSize = 40;
    for (let i = 0; i < symbols.length; i += chunkSize) {
      const chunk = symbols.slice(i, i + chunkSize);
      const url = `https://ws.api.cnyes.com/ws/api/v1/quote/quotes/${encodeURIComponent(chunk.join(','))}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        if (!json || !Array.isArray(json.data)) continue;
        for (const d of json.data) {
          const sym = String(d?.['0'] || '').trim();
          const parts = sym.split(':');
          if (parts.length < 2) continue;
          const market = parts[0];
          const code = parts[1].trim();
          if (!code || (market !== 'TWS' && market !== 'TWG')) continue;

          const last = LotteryEngine.parseCleanNumber(d['6']);
          const prevClose = LotteryEngine.parseCleanNumber(d['21']);
          const price = (last && last > 0) ? last : ((prevClose && prevClose > 0) ? prevClose : null);
          if (!price) continue;

          const isEmerging = market === 'TWG';
          let esbLatestPrice = null;
          let esbAvgPrice = null;
          if (isEmerging) {
            esbLatestPrice = price;
            const shares = LotteryEngine.parseCleanNumber(d['200013']) || LotteryEngine.parseCleanNumber(d['800001']) || 0;
            const turnover = LotteryEngine.parseCleanNumber(d['200067']) || 0;
            if (shares > 0 && turnover > 0) {
              esbAvgPrice = Number((turnover / shares).toFixed(2));
            } else {
              esbAvgPrice = (prevClose && prevClose > 0) ? prevClose : price;
            }
          }

          const { quoteDate, quoteTime } = formatTaipeiDateTime(d['200007']);
          const existing = liveMap.get(code);
          // Prefer TWS (上市/上櫃) over TWG (興櫃) if a stock just listed today
          if (!existing || (existing.market === 'TWG' && market === 'TWS')) {
            liveMap.set(code, {
              market,
              price,
              esbLatestPrice,
              esbAvgPrice,
              isEmerging,
              quoteDate,
              quoteTime
            });
          }
        }
      } catch (_) {
        // Non-fatal: gracefully keep snapshot quotes if browser cannot reach live quote API
      } finally {
        clearTimeout(timer);
      }
    }

    let updatedCount = 0;
    for (const s of stocks) {
      const rt = liveMap.get(String(s.code || '').trim());
      if (!rt) continue;
      // Do not overwrite a newer snapshot date with an older date
      if (s.quoteDate && rt.quoteDate && rt.quoteDate < s.quoteDate) continue;

      s.marketPrice = rt.price;
      s.isEmergingQuote = rt.isEmerging;
      s.esbLatestPrice = rt.esbLatestPrice;
      s.esbAvgPrice = rt.esbAvgPrice;
      s.quoteDate = rt.quoteDate || s.quoteDate;
      s.quoteTime = rt.quoteTime || s.quoteTime || null;
      if (rt.isEmerging) {
        s.priceSource = '興櫃即時';
      } else if (String(s.marketType || '').includes('上櫃')) {
        s.priceSource = '上櫃即時';
      } else if (String(s.marketType || '').includes('上市')) {
        s.priceSource = '上市即時';
      } else {
        s.priceSource = '即時報價';
      }
      s.isDirectKY = false;
      updatedCount++;
    }

    return { updatedCount };
  }

  /**
   * Fetch Live Data from Server API / Static Snapshot + Real-Time Browser Quotes
   */
  async function loadLotteryData(forceRefresh = false) {
    const statusText = document.getElementById('sync-status-text');
    const refreshBtn = document.getElementById('btn-refresh-data');
    statusText.textContent = forceRefresh ? '正在更新最新即時報價與申購名單...' : '載入公開申購日程與即時報價中...';
    refreshBtn.disabled = true;

    try {
      let data = null;
      const isStaticHost = window.location.hostname.endsWith('.github.io') || window.location.protocol === 'file:';
      if (!forceRefresh && window.__INITIAL_LOTTERY_PAYLOAD__) {
        data = window.__INITIAL_LOTTERY_PAYLOAD__;
      } else if (isStaticHost) {
        try {
          const snapRes = await fetch(`./data/snapshot.json?t=${Date.now()}`, { cache: 'no-store' });
          if (snapRes.ok) data = await snapRes.json();
        } catch (_) {}
      } else {
        try {
          const res = await fetch(`/api/lottery${forceRefresh ? '?refresh=1' : ''}`);
          if (res.ok) data = await res.json();
        } catch (_) {}
        if (!data || !data.ok) {
          try {
            const snapRes = await fetch(`./data/snapshot.json?t=${Date.now()}`, { cache: 'no-store' });
            if (snapRes.ok) data = await snapRes.json();
          } catch (_) {}
        }
      }
      if ((!data || !data.ok) && window.__INITIAL_LOTTERY_PAYLOAD__) {
        data = window.__INITIAL_LOTTERY_PAYLOAD__;
      }
      if (!data || !data.ok) throw new Error(data?.error || '無法取得申購資料');

      state.todayTW = data.todayTW || state.todayTW;
      state.holidays = Array.isArray(data.holidays) ? data.holidays : state.holidays;
      const effectiveToday = getEffectiveTaiwanTodayISO();
      const rawStocks = Array.isArray(data.stocks) ? data.stocks : [];
      state.officialStocks = rawStocks.filter((s) => !isAlreadyListed(s, effectiveToday));

      const formatShortTW = (dateObj) => new Intl.DateTimeFormat('zh-TW', {
        timeZone: 'Asia/Taipei',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(dateObj);

      const snapTime = formatShortTW(new Date(data.fetchedAt));

      // Pre-fill sandbox default dates based on Taiwan today
      const custEnd = document.getElementById('cust-end-date');
      const custDraw = document.getElementById('cust-draw-date');
      if (custEnd && !custEnd.value) {
        const dEnd = LotteryEngine.nextTradingDay(state.todayTW, new Set(state.holidays), 3);
        const dDraw = LotteryEngine.nextTradingDay(dEnd, new Set(state.holidays), 2);
        custEnd.value = dEnd;
        custDraw.value = dDraw;
      }
      const jDate = document.getElementById('j-input-date');
      if (jDate && !jDate.value) jDate.value = state.todayTW;

      // Prune stale saved IDs that no longer exist in current official + custom dataset
      if (state.officialStocks.length > 0 && state.selectedIds.size > 0) {
        const validIds = new Set([
          ...state.customStocks.map((s) => s.id),
          ...state.officialStocks.map((s) => s.id)
        ]);
        let pruned = false;
        for (const id of Array.from(state.selectedIds)) {
          if (!validIds.has(id)) {
            state.selectedIds.delete(id);
            pruned = true;
          }
        }
        if (pruned) saveSelectedIds();
      }

      // Render snapshot immediately so page is instant, then overlay real-time browser quotes
      state.initializedApplicantEst = true;
      statusText.textContent = `已載入名單 (${snapTime})，正在更新即時報價...`;
      renderAll();

      const liveRes = await refreshLiveQuotesInBrowser(state.officialStocks);
      if (liveRes.updatedCount > 0) {
        const liveTime = formatShortTW(new Date());
        statusText.textContent = `即時報價已更新 (${liveTime} 台北)｜名單同步 ${snapTime}`;
        renderAll();
      } else {
        statusText.textContent = `已同步證交所・櫃買・興櫃 (${snapTime} 台北)`;
      }
    } catch (err) {
      statusText.textContent = `連線異常：${err.message}`;
      renderAll();
    } finally {
      refreshBtn.disabled = false;
    }
  }

  /**
   * Event Listeners Setup
   */
  function bindEvents() {
    // Theme toggle
    document.getElementById('btn-toggle-theme').addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem(STORAGE_KEYS.THEME, next);
      } catch (_) {}
    });

    // Mobile / Desktop Segmented View Mode Switcher
    const viewSwitch = document.getElementById('view-mode-switch');
    if (viewSwitch) {
      viewSwitch.addEventListener('click', (e) => {
        const segBtn = e.target.closest('.view-seg-btn');
        if (!segBtn) return;
        const targetMode = segBtn.getAttribute('data-mode');
        if (targetMode && targetMode !== state.viewMode) {
          applyViewMode(targetMode, true);
        }
      });
    }

    // Mobile collapsible planner details & toolbar filters
    const mobileDetailsBtn = document.getElementById('btn-mobile-toggle-details');
    if (mobileDetailsBtn) {
      mobileDetailsBtn.addEventListener('click', () => {
        setMobileDetailsExpanded(!state.mobileDetailsExpanded);
      });
    }

    const mobileFiltersBtn = document.getElementById('btn-mobile-toggle-filters');
    if (mobileFiltersBtn) {
      mobileFiltersBtn.addEventListener('click', () => {
        setMobileFiltersExpanded(!state.mobileFiltersExpanded);
      });
    }

    // Refresh data
    document.getElementById('btn-refresh-data').addEventListener('click', () => {
      loadLotteryData(true);
    });

    // Navigation Tabs
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-tab');
        document.querySelectorAll('.nav-tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(targetId).classList.add('active');
        updateStickyBarVisibility();
      });
    });

    // Planner Controls
    document.getElementById('select-lead-days').addEventListener('change', (e) => {
      state.depositLeadDays = Number(e.target.value);
      savePrefs();
      renderAll();
    });

    document.getElementById('select-account-count').addEventListener('change', (e) => {
      state.accountCount = Math.max(1, Number(e.target.value) || 1);
      savePrefs();
      renderAll();
    });

    document.getElementById('select-capital-mode').addEventListener('change', (e) => {
      state.conservativeAllWin = e.target.value === 'conservative';
      savePrefs();
      renderAll();
    });

    // Batch Add to Calendar Modal (Planner header + Sticky bar + Modal controls)
    document.getElementById('btn-open-calendar').addEventListener('click', openCalendarModal);
    document.getElementById('btn-sticky-calendar').addEventListener('click', openCalendarModal);
    document.getElementById('btn-download-batch-ics').addEventListener('click', exportSelectedToICS);
    document.getElementById('btn-close-cal-modal').addEventListener('click', closeCalendarModal);
    document.getElementById('calendar-modal').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeCalendarModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeCalendarModal();
    });

    // Filter pills & search & fee discount
    document.getElementById('status-filter-group').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill-btn');
      if (!btn) return;
      document.querySelectorAll('#status-filter-group .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filterMode = btn.getAttribute('data-filter');
      savePrefs();
      renderAll();
    });

    document.getElementById('input-search').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderAll();
    });

    document.getElementById('select-max-break-risk').addEventListener('change', (e) => {
      state.maxBreakRiskPct = e.target.value === 'all' ? null : Number(e.target.value);
      savePrefs();
      renderAll();
    });

    document.getElementById('select-esb-basis').addEventListener('change', (e) => {
      state.esbPriceBasis = e.target.value === 'avg' ? 'avg' : 'latest';
      savePrefs();
      renderAll();
    });

    document.getElementById('input-fee-discount').addEventListener('change', (e) => {
      state.feeDiscount = Number(e.target.value) || 0.6;
      savePrefs();
      renderAll();
    });

    const toggleSortColumn = (key) => {
      if (state.sortKey !== key) {
        state.sortKey = key;
        state.sortDir = 'desc';
      } else if (state.sortDir === 'desc') {
        state.sortDir = 'asc';
      } else {
        state.sortKey = 'none';
        state.sortDir = 'desc';
      }
      savePrefs();
      renderAll();
    };

    document.getElementById('th-sort-ev').addEventListener('click', () => toggleSortColumn('ev'));
    document.getElementById('th-sort-eff').addEventListener('click', () => toggleSortColumn('eff'));

    const mobileSortSel = document.getElementById('mobile-sort-select');
    if (mobileSortSel) {
      mobileSortSel.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val === 'none') {
          state.sortKey = 'none';
          state.sortDir = 'desc';
        } else {
          const [key, dir] = val.split('_');
          state.sortKey = key === 'ev' || key === 'eff' ? key : 'none';
          state.sortDir = dir === 'asc' ? 'asc' : 'desc';
        }
        savePrefs();
        renderAll();
      });
    }

    // Quick Select Buttons
    document.getElementById('btn-demo-3stocks').addEventListener('click', applyCrossDateDemo3);
    document.getElementById('btn-empty-demo-3').addEventListener('click', applyCrossDateDemo3);

    const selectPositiveHandler = () => {
      const computed = getComputedStocks();
      state.selectedIds.clear();
      for (const s of computed) {
        if (!s.isCancelled && (s.status === 'upcoming' || s.status === 'open') && s.hasMarketPrice && s.spreadPct > 3) {
          state.selectedIds.add(s.id);
        }
      }
      saveSelectedIds();
      renderAll();
    };
    document.getElementById('btn-select-positive').addEventListener('click', selectPositiveHandler);
    document.getElementById('btn-empty-select-pos').addEventListener('click', selectPositiveHandler);

    document.getElementById('btn-select-budget').addEventListener('click', () => {
      const computed = getComputedStocks();
      state.selectedIds.clear();
      for (const s of computed) {
        if (
          !s.isCancelled &&
          (s.status === 'upcoming' || s.status === 'open') &&
          s.hasMarketPrice &&
          s.spreadPct >= 25 &&
          s.lockAmount <= 100000
        ) {
          state.selectedIds.add(s.id);
        }
      }
      saveSelectedIds();
      renderAll();
    });

    document.getElementById('btn-select-high-eff').addEventListener('click', () => {
      const computed = getComputedStocks();
      state.selectedIds.clear();
      for (const s of computed) {
        if (
          !s.isCancelled &&
          (s.status === 'upcoming' || s.status === 'open') &&
          s.evPer10k !== null &&
          s.evPer10k >= 15 &&
          (s.breakBelowProbPct === null || s.breakBelowProbPct < 15)
        ) {
          state.selectedIds.add(s.id);
        }
      }
      state.sortKey = 'eff';
      state.sortDir = 'desc';
      saveSelectedIds();
      savePrefs();
      renderAll();
    });

    const clearSelection = () => {
      state.selectedIds.clear();
      saveSelectedIds();
      renderAll();
    };
    document.getElementById('btn-clear-selection').addEventListener('click', clearSelection);
    document.getElementById('btn-sticky-clear').addEventListener('click', clearSelection);

    document.getElementById('btn-scroll-planner').addEventListener('click', () => {
      if (state.viewMode === 'mobile') setMobileDetailsExpanded(true);
      document.getElementById('planner-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Applicant Simulation Presets
    document.getElementById('btn-sim-smart').addEventListener('click', applySmartApplicantEstimate);
    document.getElementById('btn-sim-80k').addEventListener('click', () => {
      for (const s of getComputedStocks()) {
        if (!s.isCancelled && s.baseApplicants === 0) state.applicantOverrides.set(s.id, 80000);
      }
      renderAll();
    });
    document.getElementById('btn-sim-180k').addEventListener('click', () => {
      for (const s of getComputedStocks()) {
        if (!s.isCancelled && s.officialApplicants === 0) state.applicantOverrides.set(s.id, 180000);
      }
      renderAll();
    });
    document.getElementById('btn-sim-reset').addEventListener('click', () => {
      state.applicantOverrides.clear();
      renderAll();
    });

    // Select-all visible checkbox (Desktop table header + Mobile bar)
    const handleSelectAllVisible = (checked) => {
      const visible = filterStocks(getComputedStocks()).filter((s) => !s.isCancelled);
      if (checked) {
        visible.forEach((s) => state.selectedIds.add(s.id));
      } else {
        visible.forEach((s) => state.selectedIds.delete(s.id));
      }
      saveSelectedIds();
      renderAll();
    };

    document.getElementById('check-visible-all').addEventListener('change', (e) => {
      handleSelectAllVisible(e.target.checked);
    });
    const mobileCheckAll = document.getElementById('mobile-check-all');
    if (mobileCheckAll) {
      mobileCheckAll.addEventListener('change', (e) => {
        handleSelectAllVisible(e.target.checked);
      });
    }

    // Unified Delegated List Events (works for BOTH Desktop Table and Mobile Cards)
    const listContainer = document.getElementById('lottery-list-container');

    listContainer.addEventListener('change', (e) => {
      const check = e.target.closest('.js-stock-check');
      if (check) {
        const id = check.getAttribute('data-id');
        if (check.checked) state.selectedIds.add(id);
        else state.selectedIds.delete(id);
        saveSelectedIds();
        renderAll();
      }
    });

    listContainer.addEventListener('input', (e) => {
      const priceInput = e.target.closest('.js-price-input');
      if (priceInput) {
        const id = priceInput.getAttribute('data-id');
        const raw = priceInput.value.trim();
        if (raw === '') {
          state.priceOverrides.delete(id);
        } else {
          const val = Number(raw);
          if (Number.isFinite(val) && val >= 0) state.priceOverrides.set(id, val);
        }
        refreshCalculationsKeepFocus();
        return;
      }

      const appInput = e.target.closest('.js-applicant-input');
      if (appInput) {
        const id = appInput.getAttribute('data-id');
        const raw = appInput.value.trim();
        if (raw === '') {
          state.applicantOverrides.delete(id);
        } else {
          const val = Math.max(0, Math.round(Number(raw)));
          if (Number.isFinite(val)) state.applicantOverrides.set(id, val);
        }
        refreshCalculationsKeepFocus();
      }
    });

    listContainer.addEventListener('click', (e) => {
      const journalBtn = e.target.closest('.js-add-journal');
      if (journalBtn) {
        const id = journalBtn.getAttribute('data-id');
        const s = getComputedStocks().find((it) => it.id === id);
        if (!s) return;
        document.getElementById('j-input-date').value = s.drawDate || state.todayTW;
        document.getElementById('j-input-stock').value = `${s.code} ${s.name}`;
        document.getElementById('j-input-accounts').value = String(state.accountCount);
        document.getElementById('j-input-profit').value = '0';
        document.getElementById('nav-journal').click();
      }
    });

    // Custom Sandbox Form (Tab 2)
    document.getElementById('form-custom-stock').addEventListener('submit', (e) => {
      e.preventDefault();
      const holidaySet = new Set(state.holidays);
      const code = document.getElementById('cust-code').value.trim();
      const name = document.getElementById('cust-name').value.trim();
      const offerPrice = Number(document.getElementById('cust-offer').value);
      const marketPrice = Number(document.getElementById('cust-market').value);
      const subShares = Number(document.getElementById('cust-shares').value) || 1000;
      const quotaLots = Number(document.getElementById('cust-quota-lots').value) || 1000;
      const endDate = document.getElementById('cust-end-date').value;
      const drawDate = document.getElementById('cust-draw-date').value;
      const applicants = Number(document.getElementById('cust-applicants').value) || 0;

      const startDate = LotteryEngine.prevTradingDay(endDate, holidaySet, 2);
      const listDate = LotteryEngine.nextTradingDay(drawDate, holidaySet, 4);
      const id = `custom_${Date.now()}`;

      state.customStocks.unshift({
        id,
        isCustom: true,
        status: 'upcoming',
        code,
        name,
        marketType: '自訂模擬',
        underwriter: '自訂',
        startDate,
        endDate,
        drawDate,
        listDate,
        offerPrice,
        isPriceProvisional: false,
        underwritingShares: quotaLots * 1000,
        subShares,
        officialApplicants: applicants,
        marketPrice,
        priceSource: '自訂市價',
        isCancelled: false
      });

      state.selectedIds.add(id);
      saveCustomStocks();
      saveSelectedIds();
      renderAll();
      document.getElementById('nav-overview').click();
    });

    document.getElementById('custom-stocks-list').addEventListener('click', (e) => {
      const btn = e.target.closest('.js-del-custom');
      if (!btn) return;
      const id = btn.getAttribute('data-id');
      state.customStocks = state.customStocks.filter((c) => c.id !== id);
      state.selectedIds.delete(id);
      saveCustomStocks();
      saveSelectedIds();
      renderAll();
    });

    // Personal Journal Form (Tab 3)
    document.getElementById('form-journal').addEventListener('submit', (e) => {
      e.preventDefault();
      state.journalEntries.unshift({
        jid: `j_${Date.now()}`,
        date: document.getElementById('j-input-date').value,
        stock: document.getElementById('j-input-stock').value.trim(),
        accounts: Math.max(1, Number(document.getElementById('j-input-accounts').value) || 1),
        result: document.getElementById('j-input-result').value,
        profit: Number(document.getElementById('j-input-profit').value) || 0
      });
      saveJournal();
      renderJournal();
    });

    document.getElementById('journal-tbody').addEventListener('click', (e) => {
      const btn = e.target.closest('.js-del-journal');
      if (!btn) return;
      const jid = btn.getAttribute('data-jid');
      state.journalEntries = state.journalEntries.filter((j) => j.jid !== jid);
      saveJournal();
      renderJournal();
    });

    document.getElementById('btn-clear-journal').addEventListener('click', () => {
      if (state.journalEntries.length === 0) return;
      state.journalEntries = [];
      saveJournal();
      renderJournal();
    });

    window.addEventListener('scroll', updateStickyBarVisibility, { passive: true });
  }

  // Boot
  loadLocalStorage();
  syncControlsFromState();
  applyViewMode(state.viewMode, false);
  bindEvents();
  loadLotteryData(false);
})();
