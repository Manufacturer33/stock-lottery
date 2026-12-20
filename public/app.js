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
    filterMode: 'active_and_recent',
    searchQuery: '',
    maxBreakRiskPct: null,         // null (all) | 15 | 5
    sortKey: 'none',               // 'none' | 'ev' | 'eff'
    sortDir: 'desc',               // 'desc' | 'asc'
    esbPriceBasis: 'avg',          // 'avg' (興櫃加權均價，預設) | 'latest' (興櫃最後成交價)
    feeDiscount: 0.6,
    depositLeadDays: 1,            // 預設：扣款日前 1 天入帳
    accountCount: 1,
    conservativeAllWin: false,
    journalEntries: [],
    viewMode: 'desktop',           // 'desktop' | 'mobile'
    plannerDetailsExpanded: false,
    filtersExpanded: false,
    expandedStockIds: new Set(),
    hasSavedSelection: false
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
          if (p.esbBasisDefaultV2 === true && (p.esbPriceBasis === 'avg' || p.esbPriceBasis === 'latest')) {
            state.esbPriceBasis = p.esbPriceBasis;
          }
          if (p.maxBreakRiskPct === null || [5, 15].includes(Number(p.maxBreakRiskPct))) {
            state.maxBreakRiskPct = p.maxBreakRiskPct === null ? null : Number(p.maxBreakRiskPct);
          }
          if (['none', 'spread', 'win', 'risk', 'ev', 'eff'].includes(p.sortKey)) state.sortKey = p.sortKey;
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
        esbBasisDefaultV2: true,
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

  function setPlannerDetailsExpanded(expanded) {
    state.plannerDetailsExpanded = Boolean(expanded);
    const panel = document.getElementById('planner-advanced-details');
    const btn = document.getElementById('btn-toggle-planner-details');
    if (panel) panel.classList.toggle('is-expanded', state.plannerDetailsExpanded);
    if (btn) {
      btn.setAttribute('aria-expanded', state.plannerDetailsExpanded ? 'true' : 'false');
      btn.textContent = state.plannerDetailsExpanded
        ? '📊 收合資金排程與詳細試算 ▴'
        : '📊 展開資金排程與詳細試算 ▾';
    }
  }

  function setFiltersExpanded(expanded) {
    state.filtersExpanded = Boolean(expanded);
    const panel = document.getElementById('toolbar-advanced-panel');
    const btn = document.getElementById('btn-toggle-filters');
    if (panel) panel.classList.toggle('is-expanded', state.filtersExpanded);
    if (btn) {
      btn.setAttribute('aria-expanded', state.filtersExpanded ? 'true' : 'false');
      btn.textContent = state.filtersExpanded
        ? '⚙ 收合進階篩選 ＆ 快選 ▴'
        : '⚙ 進階篩選 ＆ 快選 ▾';
    }
  }

  function toggleStockDetail(id) {
    if (!id) return;
    const willOpen = !state.expandedStockIds.has(id);
    if (willOpen) state.expandedStockIds.add(id);
    else state.expandedStockIds.delete(id);

    const attrEsc = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
      ? CSS.escape(id)
      : id.replace(/["\\]/g, '\\$&');

    document.querySelectorAll(`[data-row-id="${attrEsc}"]`).forEach((row) => {
      row.classList.toggle('is-detail-open', willOpen);
    });
    document.querySelectorAll(`[data-detail-row="${attrEsc}"]`).forEach((row) => {
      row.classList.toggle('is-open', willOpen);
      row.hidden = !willOpen;
    });
    document.querySelectorAll(`[data-card-id="${attrEsc}"]`).forEach((card) => {
      card.classList.toggle('is-detail-open', willOpen);
    });
    document.querySelectorAll(`[data-mobile-detail="${attrEsc}"]`).forEach((drawer) => {
      drawer.hidden = !willOpen;
    });
    document.querySelectorAll(`.js-toggle-detail[data-id="${attrEsc}"]`).forEach((btn) => {
      btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (btn.classList.contains('m-detail-toggle-btn')) {
        btn.textContent = willOpen ? '收合詳細數據 ▴' : '展開更多數據（時程・EV・本金・市價） ▾';
      } else if (btn.classList.contains('btn-chevron-toggle')) {
        btn.textContent = willOpen ? '▴' : '▾';
      } else {
        btn.textContent = willOpen ? '收合 ▴' : '展開 ▾';
      }
    });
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

  function getStockCapitalReleaseDate(s, holidaySet, conservativeAllWin) {
    if (!s) return null;
    const refundDate = s.refundDate || (s.drawDate ? LotteryEngine.nextTradingDay(s.drawDate, holidaySet, 1) : null);
    const conservativeReleaseDate = s.listSellSettleDate
      || (s.listDate ? LotteryEngine.nextTradingDay(s.listDate, holidaySet, 2) : (refundDate ? LotteryEngine.addCalendarDays(refundDate, 7) : null));
    return conservativeAllWin ? conservativeReleaseDate : refundDate;
  }

  function isCapitalLockExpired(s, effectiveToday, holidaySet, conservativeAllWin) {
    const relDate = getStockCapitalReleaseDate(s, holidaySet, conservativeAllWin);
    return Boolean(effectiveToday && relDate && relDate < effectiveToday);
  }

  function computeActiveCapitalPlan(allStocks) {
    const effectiveToday = getEffectiveTaiwanTodayISO();
    const holidaySet = new Set(state.holidays);
    const selectedStocks = allStocks.filter((s) => state.selectedIds.has(s.id) && !s.isCancelled);
    const activeStocks = selectedStocks.filter((s) => !isCapitalLockExpired(s, effectiveToday, holidaySet, state.conservativeAllWin));
    const expiredStocks = selectedStocks.filter((s) => isCapitalLockExpired(s, effectiveToday, holidaySet, state.conservativeAllWin));

    const schedule = LotteryEngine.analyzeCapitalSchedule(activeStocks, {
      depositLeadDays: state.depositLeadDays,
      accountCount: state.accountCount,
      conservativeAllWin: state.conservativeAllWin,
      holidays: state.holidays
    });

    // Group by direct-overlap cliques (Helly's theorem on intervals [depositDate, effectiveReleaseDate)):
    // Every stock in the same group directly overlaps every other stock on [maxStart, minEnd) where maxStart < minEnd.
    // Prevents transitive chaining (e.g. A overlaps B, B overlaps C, but A & C do NOT overlap).
    const scheduledItems = [];
    for (const tr of (schedule.tracks || [])) {
      for (const item of tr.items) {
        scheduledItems.push(item);
      }
    }
    scheduledItems.sort((a, b) => {
      if (a.depositDate !== b.depositDate) return a.depositDate.localeCompare(b.depositDate);
      return a.effectiveReleaseDate.localeCompare(b.effectiveReleaseDate);
    });

    const conflictGroups = [];
    for (const item of scheduledItems) {
      let targetGroup = null;
      for (const g of conflictGroups) {
        const nextMaxStart = item.depositDate > g.maxStart ? item.depositDate : g.maxStart;
        const nextMinEnd = item.effectiveReleaseDate < g.minEnd ? item.effectiveReleaseDate : g.minEnd;
        if (nextMaxStart < nextMinEnd) {
          targetGroup = g;
          break;
        }
      }
      if (!targetGroup) {
        conflictGroups.push({
          groupIndex: conflictGroups.length + 1,
          colorSlot: (conflictGroups.length % 5) + 1,
          items: [item],
          maxStart: item.depositDate,
          minEnd: item.effectiveReleaseDate,
          minStart: item.depositDate,
          maxEnd: item.effectiveReleaseDate
        });
      } else {
        targetGroup.items.push(item);
        if (item.depositDate > targetGroup.maxStart) targetGroup.maxStart = item.depositDate;
        if (item.effectiveReleaseDate < targetGroup.minEnd) targetGroup.minEnd = item.effectiveReleaseDate;
        if (item.depositDate < targetGroup.minStart) targetGroup.minStart = item.depositDate;
        if (item.effectiveReleaseDate > targetGroup.maxEnd) targetGroup.maxEnd = item.effectiveReleaseDate;
      }
    }

    const groupIndexById = new Map();
    for (const g of conflictGroups) {
      for (const item of g.items) {
        groupIndexById.set(item.id, g.groupIndex);
      }
    }

    const groupById = new Map();
    for (const g of conflictGroups) {
      for (const item of g.items) {
        const peerNames = g.items.filter((other) => other.id !== item.id).map((other) => other.name);
        const crossGroupPeers = scheduledItems
          .filter((other) => {
            if (other.id === item.id) return false;
            if (groupIndexById.get(other.id) === g.groupIndex) return false;
            return item.depositDate < other.effectiveReleaseDate && other.depositDate < item.effectiveReleaseDate;
          })
          .map((other) => ({ name: other.name, groupIndex: groupIndexById.get(other.id) }));
        groupById.set(item.id, {
          groupIndex: g.groupIndex,
          colorSlot: g.colorSlot,
          itemCount: g.items.length,
          releaseDate: item.effectiveReleaseDate,
          overlapStart: g.maxStart,
          overlapEnd: g.minEnd,
          minStart: g.minStart,
          maxEnd: g.maxEnd,
          peerNames,
          crossGroupPeers
        });
      }
    }

    return {
      selectedStocks,
      activeStocks,
      expiredStocks,
      schedule,
      conflictGroups,
      groupById,
      effectiveToday
    };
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
      // 只使用真實人數：證交所最終合格件 > 市場盤後累計申購筆數；無資料則為 0（不估算）
      const effectiveApplicants = baseApplicants;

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

    if (state.sortKey && state.sortKey !== 'none') {
      const dir = state.sortDir === 'desc' ? -1 : 1;
      const getSortValue = (item) => {
        switch (state.sortKey) {
          case 'spread':
            return item.hasMarketPrice && Number.isFinite(item.spreadPct) ? item.spreadPct : null;
          case 'win':
            if (Number.isFinite(item.winProb)) return item.winProb;
            if (item.winRatePct !== null && item.winRatePct !== undefined && Number.isFinite(Number(item.winRatePct))) {
              return Number(item.winRatePct);
            }
            return null;
          case 'risk':
            return item.breakBelowProbPct !== null && item.breakBelowProbPct !== undefined && Number.isFinite(Number(item.breakBelowProbPct))
              ? Number(item.breakBelowProbPct)
              : null;
          case 'eff':
            return item.evPer10k !== null && item.evPer10k !== undefined && Number.isFinite(item.evPer10k)
              ? item.evPer10k
              : null;
          case 'ev':
            return item.expectedValue !== null && item.expectedValue !== undefined && Number.isFinite(item.expectedValue)
              ? item.expectedValue
              : null;
          default:
            return null;
        }
      };
      filtered.sort((a, b) => {
        const valA = getSortValue(a);
        const valB = getSortValue(b);
        if (valA === null && valB === null) return 0;
        if (valA === null) return 1;
        if (valB === null) return -1;
        if (valA === valB) return 0;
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

  function formatSlashDate(iso) {
    if (!iso || typeof iso !== 'string') return '—';
    return iso.replace(/-/g, '/');
  }

  function formatShortMarketType(marketType) {
    const raw = String(marketType || '').trim();
    if (!raw) return '公開申購';
    if (raw.includes('第一上市') && raw.includes('初上市')) return '初上市';
    if (raw.includes('第一上櫃') && raw.includes('初上櫃')) return '初上櫃';
    if (raw.includes('第一上市')) return '上市';
    if (raw.includes('第一上櫃')) return '上櫃';
    return raw;
  }

  function buildFlatMarketPriceHtml(s) {
    if (!s.hasMarketPrice) return '<span class="flat-muted">-</span>';
    return `<span class="flat-market-price mono">${fmtPrice.format(s.effectiveMarketPrice)}</span>`;
  }

  function buildFlatProfitHtml(s) {
    if (!s.hasMarketPrice) return '<span class="flat-muted">-</span>';
    const val = Math.round(s.grossProfit || 0);
    const cls = val > 0 ? 'spread-positive' : (val < 0 ? 'spread-negative' : '');
    return `<span class="mono ${cls}">${fmtInt.format(val)}</span>`;
  }

  function buildFlatSpreadPctHtml(s) {
    if (!s.hasMarketPrice) return '<span class="flat-muted">-</span>';
    const cls = s.spreadPct > 0 ? 'spread-positive' : (s.spreadPct < 0 ? 'spread-negative' : '');
    return `<span class="mono ${cls}">${s.spreadPct.toFixed(1)}%</span>`;
  }

  function buildFlatWinRateHtml(s) {
    if (s.winRatePct !== null && s.winRatePct !== undefined) {
      return `<span class="mono flat-win-val">${s.winRatePct}%</span>`;
    }
    return '<span class="flat-muted">-</span>';
  }

  function buildFlatRiskHtml(s) {
    if (s.breakBelowProbPct !== null && s.breakBelowProbPct !== undefined) {
      const icon = s.breakRiskLevel === 'high' ? '⚠ ' : '';
      const cls = s.breakRiskLevel === 'high'
        ? 'flat-risk-high'
        : (s.breakRiskLevel === 'moderate' ? 'flat-risk-mid' : 'flat-risk-low');
      const tip = `零漂移對數常態模型：以${s.volSource} 日波動 ${s.dailyVolPct}%、扣款至撥券 ${s.holdTradingDays} 交易日（期間 ±${s.periodVolPct}%）估算`;
      return `<span class="mono ${cls}" title="${escapeHtml(tip)}">${icon}${s.breakBelowProbPct}%</span>`;
    }
    return '<span class="flat-muted">-</span>';
  }

  function buildFlatStatusHtml(s) {
    if (s.isCustom) return '<span class="st-upcoming">自訂</span>';
    if (s.isCancelled) return '<span class="st-done">已取消</span>';
    switch (s.status) {
      case 'open':
        return '<span class="st-open">申購中</span>';
      case 'upcoming':
        return '<span class="st-upcoming">即將申購</span>';
      case 'pending_draw':
        return '<span class="st-closed" title="申購已截止，待抽籤">已截止</span>';
      case 'drawn_pending_list':
        return '<span class="st-done" title="已抽籤，待撥券">已抽籤</span>';
      default:
        return '<span class="st-done">已截止</span>';
    }
  }

  function buildPrimarySpreadHtml(s, compact = false) {
    if (!s.hasMarketPrice) {
      return s.isDirectKY
        ? '<span class="cell-sub" title="外國企業第一上市依規免登錄興櫃，展開明細可自填預估價">無興櫃價</span>'
        : '<span class="cell-sub">待市價</span>';
    }
    const isPos = s.spreadPct >= 0;
    const pillCls = isPos ? 'pos' : 'neg';
    const txtCls = isPos ? 'spread-positive' : 'spread-negative';
    const sign = s.spreadPct > 0 ? '+' : '';
    const compareLine = !compact
      ? `<div class="cell-sub mono">$${fmtPrice.format(s.offerPrice || 0)} → $${fmtPrice.format(s.effectiveMarketPrice)}</div>`
      : '';
    return `
      <div><span class="spread-pct-pill spread-hero ${pillCls}">${sign}${s.spreadPct.toFixed(2)}%</span></div>
      <div class="spread-amt mono ${txtCls}">${formatCompactTWD(s.grossProfit, true)}</div>
      ${compareLine}
    `;
  }

  function buildPrimaryWinRateHtml(s, compact = false) {
    if (s.winRatePct !== null) {
      let srcShort = '';
      if (!compact) {
        if (s.officialApplicants > 0) srcShort = '・證交所';
        else if (s.interimApplicants > 0) {
          const isClosed = s.status === 'pending_draw' || s.interimApplicantsNote === '已截止';
          srcShort = isClosed ? '・3日累計' : '・前日累計';
        }
      }
      return `
        <div class="metric-hero mono">${s.winRatePct}%</div>
        <div class="cell-sub">${fmtInt.format(s.effectiveApplicants)}人${srcShort}</div>
      `;
    }
    const waitNote = s.status === 'open' ? '首日尚無統計' : '尚未開跑';
    return `
      <div class="metric-hero-muted">待公布</div>
      <div class="cell-sub">${waitNote}</div>
    `;
  }

  function buildPrimaryRiskHtml(s, compact = false) {
    if (s.breakBelowProbPct !== null && s.breakBelowProbPct !== undefined) {
      const icon = s.breakRiskLevel === 'high' ? '⚠ ' : '';
      const levelText = s.breakRiskLevel === 'high'
        ? '高破發警示'
        : (s.breakRiskLevel === 'moderate' ? '中度風險' : '低風險');
      const tip = `零漂移對數常態模型：以${s.volSource} 日波動 ${s.dailyVolPct}%、扣款至撥券 ${s.holdTradingDays} 交易日估算`;
      return `
        <div><span class="risk-tag risk-tag-lg risk-${s.breakRiskLevel}" title="${escapeHtml(tip)}">${icon}${s.breakBelowProbPct}%</span></div>
        <div class="cell-sub">${levelText}</div>
      `;
    }
    return compact ? '<div class="metric-hero-muted">—</div>' : '<span class="cell-sub">—</span>';
  }

  function buildNetProfitDetailHtml(s) {
    if (!s.hasMarketPrice) return '<span class="cell-sub">—</span>';
    const isPos = s.netProfit >= 0;
    const txtCls = isPos ? 'spread-positive' : 'spread-negative';
    return `帳面 ${formatCompactTWD(s.grossProfit, true)}｜實拿 <span class="${txtCls}">${formatCompactTWD(s.netProfit, true)}</span>`;
  }

  function buildRiskDetailHtml(s) {
    if (s.breakBelowProbPct === null || s.breakBelowProbPct === undefined) {
      return '<span class="cell-sub">尚無波動率資料</span>';
    }
    const overallText = s.overallLossProbPct !== null ? `｜中籤並破發率 ${s.overallLossProbPct}%` : '';
    const omegaText = s.omegaRatio !== null ? `｜風報比 ${s.omegaRatio}x` : '';
    return `${escapeHtml(s.volSource)} 日波動 ${s.dailyVolPct}%｜扣款至撥券 ${s.holdTradingDays} 交易日（期間 ±${s.periodVolPct}%）｜若破發下行風險約 $${fmtInt.format(s.putRiskPerLot || 0)}${overallText}${omegaText}`;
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
      return '首日尚無統計';
    }
    return '尚未開跑';
  }

  function buildApplicantValueHtml(s) {
    return s.effectiveApplicants > 0
      ? `<span class="mono" style="font-weight: 700;">${fmtInt.format(s.effectiveApplicants)}</span>`
      : '<span class="cell-sub">—</span>';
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
    return `<div class="cell-sub">共 ${fmtInt.format(s.quotaCount)} 籤｜待公布人數</div>`;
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
        <span class="cell-sub">待公布人數</span>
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
    return '<span class="cell-sub">待公布人數</span>';
  }

  /**
   * Render Main Stock Table
   */
  function renderTable(allStocks, plan) {
    const activePlan = plan || computeActiveCapitalPlan(allStocks);
    const tbody = document.getElementById('lottery-tbody');
    const cardsContainer = document.getElementById('lottery-cards');
    const visible = filterStocks(allStocks);

    // Sync sort indicators & active column styles (desktop headers + unified dropdown)
    const sortCols = [
      { key: 'spread', thId: 'th-sort-spread', indId: 'spread-sort-indicator' },
      { key: 'win', thId: 'th-sort-win', indId: 'win-sort-indicator' },
      { key: 'risk', thId: 'th-sort-risk', indId: 'risk-sort-indicator' }
    ];
    for (const col of sortCols) {
      const th = document.getElementById(col.thId);
      const ind = document.getElementById(col.indId);
      if (ind && th) {
        const active = state.sortKey === col.key;
        ind.textContent = active ? (state.sortDir === 'desc' ? '↓' : '↑') : '⇅';
        th.classList.toggle('sort-active', active);
      }
    }
    const sortSel = document.getElementById('select-sort');
    if (sortSel) {
      const desired = state.sortKey === 'none' ? 'none' : `${state.sortKey}_${state.sortDir}`;
      const hasOpt = Array.from(sortSel.options).some((o) => o.value === desired);
      if (hasOpt) {
        sortSel.value = desired;
      } else {
        const fallback = state.sortKey === 'risk' ? 'risk_asc' : `${state.sortKey}_desc`;
        sortSel.value = Array.from(sortSel.options).some((o) => o.value === fallback) ? fallback : 'none';
      }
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
          <td colspan="14" style="text-align: center; padding: 2.2rem; color: var(--text-muted);">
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
    let rowIdx = 0;

    for (const s of visible) {
      const checked = state.selectedIds.has(s.id);
      const isExpanded = state.expandedStockIds.has(s.id);
      const isAlt = rowIdx % 2 === 1;
      rowIdx++;
      const disabledAttr = s.isCancelled ? 'disabled' : '';
      const groupInfo = checked ? activePlan.groupById.get(s.id) : null;
      const isExpiredChecked = checked && !groupInfo && !s.isCancelled;
      const rowClasses = [
        s.isCancelled ? 'is-cancelled' : '',
        groupInfo ? `track-bg-${groupInfo.colorSlot}` : '',
        isAlt ? 'row-alt' : ''
      ].filter(Boolean).join(' ');
      let checkCellTitle = '勾選加入資金接力試算';
      if (groupInfo) {
        const shortRel = LotteryEngine.formatShortDate(groupInfo.releaseDate, false);
        const crossNames = groupInfo.crossGroupPeers.length > 0
          ? groupInfo.crossGroupPeers.map((p) => p.name).join('、')
          : '';
        if (groupInfo.itemCount > 1) {
          const shortOvStart = LotteryEngine.formatShortDate(groupInfo.overlapStart, false);
          const shortOvEnd = LotteryEngine.formatShortDate(groupInfo.overlapEnd, false);
          const crossNote = crossNames ? `；另與他群 ${crossNames} 邊界重疊` : '';
          checkCellTitle = `資金撞期群 ${groupInfo.groupIndex}（與 ${groupInfo.peerNames.join('、')} 於 ${shortOvStart}~${shortOvEnd} 同時卡資金${crossNote}；${shortRel} 釋放後自動消除底色）`;
        } else if (crossNames) {
          checkCellTitle = `與 ${crossNames} 邊界重疊（${shortRel} 釋放後自動消除底色）`;
        } else {
          checkCellTitle = `獨立資金期（未與其他勾選標的卡到資金，${shortRel} 釋放後自動消除底色）`;
        }
      } else if (isExpiredChecked) {
        checkCellTitle = '已過資金釋放日，底色已自動消除';
      }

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

      const primarySpreadHtml = buildPrimarySpreadHtml(s, false);
      const primarySpreadCompactHtml = buildPrimarySpreadHtml(s, true);
      const primaryWinHtml = buildPrimaryWinRateHtml(s, false);
      const primaryWinCompactHtml = buildPrimaryWinRateHtml(s, true);
      const primaryRiskHtml = buildPrimaryRiskHtml(s, false);
      const primaryRiskCompactHtml = buildPrimaryRiskHtml(s, true);
      const netProfitDetailHtml = buildNetProfitDetailHtml(s);
      const riskDetailHtml = buildRiskDetailHtml(s);

      const appValueHtml = buildApplicantValueHtml(s);
      const appSourceTag = buildAppSourceTagHtml(s);
      const winMetaHtml = buildWinCellMetaHtml(s);
      const evCellHtml = buildEvCellHtml(s);
      const effCellHtml = buildEffCellHtml(s);

      const startShort = LotteryEngine.formatShortDate(s.startDate, false);
      const endShort = LotteryEngine.formatShortDate(s.endDate, false);
      const drawShort = LotteryEngine.formatShortDate(s.drawDate, false);
      const leadLabel = state.depositLeadDays === 0 ? '扣款日' : `扣前${state.depositLeadDays}天`;
      const idEsc = escapeHtml(s.id);
      const codeEsc = escapeHtml(s.code);
      const nameEsc = escapeHtml(s.name);
      const sharesLabel = `${fmtPrice.format((s.subShares || 1000) / 1000)} 張`;
      const underwriterHtml = s.underwriter
        ? `<span class="cell-sub">承銷券商：${escapeHtml(s.underwriter)}</span>`
        : '<span class="cell-sub">點擊整列皆可展開／收合明細</span>';

      const drawSlash = formatSlashDate(s.drawDate);
      const shortMarket = formatShortMarketType(s.marketType);
      const lotsCount = (s.subShares || 1000) / 1000;
      const offerTitleParts = [`承銷價 $${fmtPrice.format(s.offerPrice || 0)}`, `申購 ${sharesLabel}`, `總承銷 ${fmtInt.format(s.quotaCount)} 張`];
      if (s.isPriceProvisional) offerTitleParts.push('暫定價');
      else if (s.provisionalPrice && s.actualPrice && s.provisionalPrice !== s.actualPrice) {
        offerTitleParts.push(`原暫定 $${fmtPrice.format(s.provisionalPrice)}`);
      }
      if (s.auctionAvgPrice) offerTitleParts.push(`競拍均 $${fmtPrice.format(s.auctionAvgPrice)}`);
      else if (s.auctionFloorPrice) offerTitleParts.push(`底價 $${fmtPrice.format(s.auctionFloorPrice)}`);
      const offerTitle = offerTitleParts.join('｜');

      let appTitle = '尚未開跑';
      if (s.officialApplicants > 0) appTitle = '證交所抽籤日最終合格件數';
      else if (s.interimApplicants > 0) {
        appTitle = (s.status === 'pending_draw' || s.interimApplicantsNote === '已截止')
          ? '3 日截止累計申購筆數'
          : '截至前一交易日盤後累計筆數';
      } else if (s.status === 'open') {
        appTitle = '首日尚無統計';
      }

      const flatPriceHtml = buildFlatMarketPriceHtml(s);
      const flatProfitHtml = buildFlatProfitHtml(s);
      const flatSpreadPctHtml = buildFlatSpreadPctHtml(s);
      const flatWinHtml = buildFlatWinRateHtml(s);
      const flatRiskHtml = buildFlatRiskHtml(s);
      const flatStatusHtml = buildFlatStatusHtml(s);
      const mobilePriceLine = s.hasMarketPrice
        ? `承銷 $${fmtPrice.format(s.offerPrice || 0)} → 市價 <span class="flat-market-price">$${fmtPrice.format(s.effectiveMarketPrice)}</span>`
        : `承銷 $${fmtPrice.format(s.offerPrice || 0)} → <span class="flat-muted">暫無市價</span>`;

      rowParts.push(`
        <tr class="stock-main-row ${rowClasses} ${isExpanded ? 'is-detail-open' : ''}" data-row-id="${idEsc}">
          <td class="col-check" title="${escapeHtml(checkCellTitle)}">
            <input
              type="checkbox"
              class="row-check js-stock-check"
              data-id="${idEsc}"
              aria-label="勾選 ${codeEsc} ${nameEsc}"
              ${checked ? 'checked' : ''}
              ${disabledAttr}
            />
          </td>
          <td class="col-center mono">${drawSlash}</td>
          <td class="col-stock" title="${codeEsc} ${nameEsc}">
            <span class="flat-stock-title">${codeEsc} ${nameEsc}</span>
          </td>
          <td class="col-center">${escapeHtml(shortMarket)}</td>
          <td class="col-center mono ${s.status === 'open' ? 'flat-open-dates' : ''}">${startShort}~${endShort}</td>
          <td class="num mono" title="${escapeHtml(offerTitle)}">${fmtPrice.format(s.offerPrice || 0)}${lotsCount > 1 ? `<span class="flat-lot-tag" title="每人申購 ${lotsCount} 張">×${lotsCount}</span>` : ''}</td>
          <td class="num" data-cell-market-price="${idEsc}" title="${escapeHtml(priceSourceLabel)}">${flatPriceHtml}</td>
          <td class="num" data-cell-profit="${idEsc}">${flatProfitHtml}</td>
          <td class="num" data-cell-spread-pct="${idEsc}">${flatSpreadPctHtml}</td>
          <td class="num mono" title="${escapeHtml(appTitle)}">${s.effectiveApplicants > 0 ? fmtInt.format(s.effectiveApplicants) : '<span class="flat-muted">-</span>'}</td>
          <td class="num" data-cell-win="${idEsc}">${flatWinHtml}</td>
          <td class="num" data-cell-risk="${idEsc}">${flatRiskHtml}</td>
          <td class="col-center">${flatStatusHtml}</td>
          <td class="col-expand">
            <button
              type="button"
              class="btn-chevron-toggle js-toggle-detail"
              data-id="${idEsc}"
              aria-expanded="${isExpanded ? 'true' : 'false'}"
              aria-label="展開 ${codeEsc} ${nameEsc} 詳細數據"
            >${isExpanded ? '▴' : '▾'}</button>
          </td>
        </tr>
        <tr class="detail-row ${isExpanded ? 'is-open' : ''}" data-detail-row="${idEsc}" ${isExpanded ? '' : 'hidden'}>
          <td colspan="14">
            <div class="stock-detail-panel">
              <div class="detail-grid">
                <div class="detail-card">
                  <div class="detail-card-title">完整時程</div>
                  <div class="dates-stack mono">
                    <div class="dt-row"><span class="dt-tag">申購</span><span>${startShort} ~ <strong>${endShort}</strong></span></div>
                    <div class="dt-row"><span class="dt-tag deduct">入帳(${leadLabel})</span><strong>${LotteryEngine.formatShortDate(s.depositDate, true)}</strong></div>
                    <div class="dt-row"><span class="dt-tag">扣款</span><span>${LotteryEngine.formatShortDate(s.deductDate, false)}</span></div>
                    <div class="dt-row"><span class="dt-tag">抽籤</span><span>${LotteryEngine.formatShortDate(s.drawDate, false)}</span></div>
                    <div class="dt-row"><span class="dt-tag refund">退款</span><strong>${LotteryEngine.formatShortDate(s.refundDate, true)}</strong></div>
                    <div class="dt-row"><span class="dt-tag">撥券</span><span>${LotteryEngine.formatShortDate(s.listDate, false)}</span></div>
                  </div>
                </div>
                <div class="detail-card">
                  <div class="detail-card-title">價格與資金明細</div>
                  <div class="detail-kv-list">
                    <div class="detail-kv">
                      <span class="detail-k">承銷價 / 張數</span>
                      <span class="detail-v mono"><strong>$${fmtPrice.format(s.offerPrice || 0)}</strong> · 申購 ${sharesLabel} · 總承銷 ${fmtInt.format(s.quotaCount)} 張 ${offerTag}</span>
                    </div>
                    <div class="detail-kv">
                      <span class="detail-k">目前市價（可微調）</span>
                      <div class="detail-price-edit">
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
                    </div>
                    <div class="detail-kv">
                      <span class="detail-k">預估獲利（扣稅費）</span>
                      <span class="detail-v mono" data-cell-netprofit="${idEsc}">${netProfitDetailHtml}</span>
                    </div>
                    <div class="detail-kv">
                      <span class="detail-k">單戶扣款本金</span>
                      <span class="detail-v mono"><strong>${formatCompactTWD(s.lockAmount, false)}</strong> <span class="cell-sub">含 $20 費 + $50 郵</span></span>
                    </div>
                  </div>
                </div>
                <div class="detail-card">
                  <div class="detail-card-title">進階指標與建議</div>
                  <div class="detail-signal-row">
                    <span class="detail-k">決策建議：</span>
                    <span data-cell-signal="${idEsc}">${getSignalBadgeHtml(s.signal)}</span>
                  </div>
                  <div class="detail-metrics-pair">
                    <div class="detail-mini-box">
                      <span class="detail-k">期望值 (EV)</span>
                      <div class="mono" data-cell-ev="${idEsc}">${evCellHtml}</div>
                    </div>
                    <div class="detail-mini-box">
                      <span class="detail-k">每萬元效率</span>
                      <div class="mono" data-cell-eff="${idEsc}">${effCellHtml}</div>
                    </div>
                  </div>
                  <div class="detail-kv" style="margin-top: 0.55rem;">
                    <span class="detail-k">真實申購人數</span>
                    <div class="detail-v">
                      <span data-cell-app="${idEsc}">${appValueHtml}</span>
                      <span class="cell-sub">（${appSourceTag}）</span>
                      <div data-cell-win-detail="${idEsc}">${winMetaHtml}</div>
                    </div>
                  </div>
                  <div class="detail-risk-note" data-cell-risk-detail="${idEsc}">${riskDetailHtml}</div>
                </div>
              </div>
              <div class="detail-footer">
                ${underwriterHtml}
                <button type="button" class="btn btn-sm js-add-journal" data-id="${idEsc}">
                  ＋記帳
                </button>
              </div>
            </div>
          </td>
        </tr>
      `);

      cardParts.push(`
        <article class="m-stock-card ${rowClasses} ${isExpanded ? 'is-detail-open' : ''}" data-card-id="${idEsc}">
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
                  <span data-cell-signal="${idEsc}">${getSignalBadgeHtml(s.signal)}</span>
                </div>
              </div>
            </label>
            <div class="m-sub-date-badge mono ${s.status === 'open' ? 'is-open-now' : ''}">
              <span class="m-date-lbl">申購</span>
              <strong>${startShort}~${endShort}</strong>
              <div class="cell-sub">抽 ${drawShort}</div>
            </div>
          </div>

          <div class="m-price-line mono" data-cell-mobile-price="${idEsc}">${mobilePriceLine}</div>

          <div class="m-hero-grid">
            <div class="m-hero-box">
              <span class="m-metric-lbl">價差</span>
              <div class="m-hero-val" data-cell-spread-compact="${idEsc}">${primarySpreadCompactHtml}</div>
            </div>
            <div class="m-hero-box">
              <span class="m-metric-lbl">中籤率</span>
              <div class="m-hero-val" data-cell-win-compact="${idEsc}">${primaryWinCompactHtml}</div>
            </div>
            <div class="m-hero-box">
              <span class="m-metric-lbl">破發率</span>
              <div class="m-hero-val" data-cell-risk-compact="${idEsc}">${primaryRiskCompactHtml}</div>
            </div>
          </div>

          <button
            type="button"
            class="m-detail-toggle-btn js-toggle-detail"
            data-id="${idEsc}"
            aria-expanded="${isExpanded ? 'true' : 'false'}"
          >${isExpanded ? '收合詳細數據 ▴' : '展開更多數據（時程・EV・本金・市價） ▾'}</button>

          <div class="m-detail-drawer" data-mobile-detail="${idEsc}" ${isExpanded ? '' : 'hidden'}>
            <div class="m-detail-metrics-grid">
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
              <div class="m-metric-box">
                <span class="m-metric-lbl">獲利明細</span>
                <div class="m-metric-val mono" data-cell-netprofit="${idEsc}">${netProfitDetailHtml}</div>
              </div>
            </div>

            <div class="m-dates-grid mono">
              <div class="m-date-item">
                <span class="dt-tag">申購</span>
                <span>${startShort}~<strong>${endShort}</strong></span>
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

            <div class="m-detail-edit-row">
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
                <label>真實申購人數（${appSourceTag}）</label>
                <div class="m-app-value" data-cell-app="${idEsc}">${appValueHtml}</div>
                <div data-cell-win-detail="${idEsc}">${winMetaHtml}</div>
              </div>
            </div>

            <div class="detail-risk-note" data-cell-risk-detail="${idEsc}">${riskDetailHtml}</div>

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
  function renderCapitalPlanner(allStocks, plan) {
    const activePlan = plan || computeActiveCapitalPlan(allStocks);
    const { selectedStocks, activeStocks, expiredStocks, schedule: result, conflictGroups } = activePlan;
    const emptyEl = document.getElementById('planner-empty-state');
    const bodyEl = document.getElementById('planner-active-body');
    const legendEl = document.getElementById('planner-track-legend');
    const stickyBar = document.getElementById('sticky-summary-bar');
    const calBtnCountEl = document.getElementById('cal-btn-count');
    const stickyCalCountEl = document.getElementById('sticky-cal-count');

    if (calBtnCountEl) calBtnCountEl.textContent = String(selectedStocks.length);
    if (stickyCalCountEl) stickyCalCountEl.textContent = String(selectedStocks.length);

    if (selectedStocks.length === 0) {
      emptyEl.hidden = false;
      bodyEl.hidden = true;
      if (legendEl) legendEl.hidden = true;
      stickyBar.classList.remove('visible');
      return;
    }

    emptyEl.hidden = true;
    bodyEl.hidden = false;

    const sumCountEl = document.getElementById('planner-sum-count');
    const sumCapEl = document.getElementById('planner-sum-capital');
    const sumSavedEl = document.getElementById('planner-sum-saved');

    if (activeStocks.length === 0) {
      if (sumCountEl) sumCountEl.textContent = `${selectedStocks.length} 檔（皆已過退款日）`;
      if (sumCapEl) sumCapEl.textContent = 'NT$ 0';
      if (sumSavedEl) {
        sumSavedEl.textContent = '';
        sumSavedEl.hidden = true;
      }
      if (legendEl) {
        legendEl.innerHTML = '';
        legendEl.hidden = true;
      }
      document.getElementById('kpi-min-capital').textContent = 'NT$ 0';
      document.getElementById('kpi-saved-summary').textContent = '所選標的皆已過資金釋放日，底色已自動消除';
      document.getElementById('kpi-track-count').textContent = '需 0 套資金池';
      document.getElementById('kpi-track-sub').textContent = '無鎖定中標的';
      document.getElementById('kpi-combo-win').textContent = '--';
      document.getElementById('kpi-combo-ev').textContent = '無鎖定中標的';
      document.getElementById('kpi-fees-and-profit').textContent = '$0 費 / $0';
      document.getElementById('kpi-conservative-note').textContent = '極端全中籤峰值：$0';
      document.getElementById('gantt-grid').innerHTML = '';
      document.getElementById('relay-diag-list').innerHTML = '<li class="diag-item" style="color: var(--text-muted);">所選標的皆已過資金釋放日。</li>';
      document.getElementById('overlap-diag-list').innerHTML = '<li class="diag-item" style="color: var(--text-muted);">目前無資金重疊區間。</li>';
      document.getElementById('ledger-tbody').innerHTML = '';
      document.getElementById('sticky-count').textContent = `${selectedStocks.length} 檔`;
      document.getElementById('sticky-min-cap').textContent = 'NT$ 0';
      document.getElementById('sticky-saved').textContent = 'NT$ 0';
      document.getElementById('sticky-tracks').textContent = '0 套';
      updateStickyBarVisibility();
      return;
    }

    // Update slim always-visible planner summary bar
    if (sumCountEl) {
      sumCountEl.textContent = expiredStocks.length > 0
        ? `${activeStocks.length} 檔（另有 ${expiredStocks.length} 檔已過退款日）`
        : `${activeStocks.length} 檔`;
    }
    if (sumCapEl) sumCapEl.textContent = formatTWD(result.minRequiredCapital);
    if (sumSavedEl) {
      if (result.savedCapital > 0) {
        sumSavedEl.textContent = `退款接力省 ${formatCompactTWD(result.savedCapital)}`;
        sumSavedEl.hidden = false;
      } else {
        sumSavedEl.textContent = '';
        sumSavedEl.hidden = true;
      }
    }

    // Render color-coded capital-collision legend strip
    if (legendEl) {
      const chipsHtml = (conflictGroups || []).map((g) => {
        const names = g.items.map((it) => it.name).join('、');
        if (g.items.length > 1) {
          const ovLabel = `${LotteryEngine.formatShortDate(g.maxStart, false)}~${LotteryEngine.formatShortDate(g.minEnd, false)}`;
          const tip = `資金撞期群 ${g.groupIndex}：這 ${g.items.length} 檔於 ${ovLabel} 同時鎖定、互相卡到資金`;
          return `<span class="track-legend-chip track-chip-${g.colorSlot}" title="${escapeHtml(tip)}"><span class="track-dot track-dot-${g.colorSlot}"></span>撞期 ${g.groupIndex}（${ovLabel} 同卡）：${escapeHtml(names)}</span>`;
        }
        const rangeLabel = `${LotteryEngine.formatShortDate(g.minStart, false)}~${LotteryEngine.formatShortDate(g.maxEnd, false)}`;
        const tip = `獨立資金期（${rangeLabel}）：未與同色其他標的卡到資金，${LotteryEngine.formatShortDate(g.maxEnd, false)} 釋放後自動消除底色`;
        return `<span class="track-legend-chip track-chip-${g.colorSlot}" title="${escapeHtml(tip)}"><span class="track-dot track-dot-${g.colorSlot}"></span>獨立 ${g.groupIndex}（${rangeLabel}）：${escapeHtml(names)}</span>`;
      }).join('');
      legendEl.innerHTML = `<span class="track-legend-lbl">同底色＝資金撞期會卡到（過退款日自動消除）：</span>${chipsHtml}`;
      legendEl.hidden = false;
    }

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
      document.getElementById('kpi-combo-win').textContent = '待公布人數';
      document.getElementById('kpi-combo-ev').textContent = '所選標的尚無真實申購人數（申購開始後次一交易日盤後公布）';
    }

    // Update KPI 4: Handling fees & All-win net profit
    const sumNetProfit = activeStocks.reduce(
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
    const plan = computeActiveCapitalPlan(computed);
    renderTable(computed, plan);
    renderCapitalPlanner(computed, plan);
    renderCustomSandboxList();
    renderJournal();
  }

  /**
   * Update single row spread/win cells + capital planner WITHOUT destroying focused input DOM
   */
  function refreshCalculationsKeepFocus() {
    const computed = getComputedStocks();
    const byId = new Map(computed.map((s) => [s.id, s]));

    document.querySelectorAll('[data-cell-market-price]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-market-price');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildFlatMarketPriceHtml(s);
    });

    document.querySelectorAll('[data-cell-profit]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-profit');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildFlatProfitHtml(s);
    });

    document.querySelectorAll('[data-cell-spread-pct]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-spread-pct');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildFlatSpreadPctHtml(s);
    });

    document.querySelectorAll('[data-cell-mobile-price]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-mobile-price');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = s.hasMarketPrice
        ? `承銷 $${fmtPrice.format(s.offerPrice || 0)} → 市價 <span class="flat-market-price">$${fmtPrice.format(s.effectiveMarketPrice)}</span>`
        : `承銷 $${fmtPrice.format(s.offerPrice || 0)} → <span class="flat-muted">暫無市價</span>`;
    });

    document.querySelectorAll('[data-cell-spread-compact]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-spread-compact');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildPrimarySpreadHtml(s, true);
    });

    document.querySelectorAll('[data-cell-win]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-win');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildFlatWinRateHtml(s);
    });

    document.querySelectorAll('[data-cell-win-compact]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-win-compact');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildPrimaryWinRateHtml(s, true);
    });

    document.querySelectorAll('[data-cell-win-detail]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-win-detail');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildWinCellMetaHtml(s);
    });

    document.querySelectorAll('[data-cell-risk]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-risk');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildFlatRiskHtml(s);
    });

    document.querySelectorAll('[data-cell-risk-compact]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-risk-compact');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildPrimaryRiskHtml(s, true);
    });

    document.querySelectorAll('[data-cell-risk-detail]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-risk-detail');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildRiskDetailHtml(s);
    });

    document.querySelectorAll('[data-cell-netprofit]').forEach((cell) => {
      const id = cell.getAttribute('data-cell-netprofit');
      const s = byId.get(id);
      if (!s) return;
      cell.innerHTML = buildNetProfitDetailHtml(s);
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

    const plan = computeActiveCapitalPlan(computed);
    renderCapitalPlanner(computed, plan);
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
    const hintEl = document.getElementById('cal-gcal-hint');
    const groupsEl = document.getElementById('cal-google-groups');

    const acctNote = state.accountCount > 1 ? `・共 ${state.accountCount} 戶` : '';
    titleEl.textContent = `📅 勾選股票一起加行事曆（共 ${selectedStocks.length} 檔${acctNote}）`;
    subEl.textContent = groups.length === 1
      ? `所有勾選標的皆於 ${groups[0].shortDate} 截止，已合併為 1 則中午 12:00 推播提醒（含即時查詢網址）`
      : `分布於 ${groups.length} 個最後申購日，同日標的已自動合併為中午 12:00 提醒（含即時查詢網址）`;

    if (groups.length === 0) {
      hintEl.textContent = '目前勾選的標的缺少最後申購日資訊，無法建立行事曆提醒。';
      groupsEl.innerHTML = '';
    } else {
      hintEl.textContent = groups.length === 1
        ? `您勾選的 ${selectedStocks.length} 檔股票都在同一天截止，已自動打包成 1 則提醒，點一次即可全部加入 Google 行事曆：`
        : `您勾選的 ${selectedStocks.length} 檔股票分布於 ${groups.length} 個截止日，同日標的已自動合併，點擊即可直接加入 Google 行事曆：`;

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

    // Universal collapsible planner details & toolbar filters
    const plannerDetailsBtn = document.getElementById('btn-toggle-planner-details');
    if (plannerDetailsBtn) {
      plannerDetailsBtn.addEventListener('click', () => {
        setPlannerDetailsExpanded(!state.plannerDetailsExpanded);
      });
    }

    const filtersToggleBtn = document.getElementById('btn-toggle-filters');
    if (filtersToggleBtn) {
      filtersToggleBtn.addEventListener('click', () => {
        setFiltersExpanded(!state.filtersExpanded);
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
      const defaultDir = key === 'risk' ? 'asc' : 'desc';
      const altDir = key === 'risk' ? 'desc' : 'asc';
      if (state.sortKey !== key) {
        state.sortKey = key;
        state.sortDir = defaultDir;
      } else if (state.sortDir === defaultDir) {
        state.sortDir = altDir;
      } else {
        state.sortKey = 'none';
        state.sortDir = 'desc';
      }
      savePrefs();
      renderAll();
    };

    const thSpread = document.getElementById('th-sort-spread');
    if (thSpread) thSpread.addEventListener('click', () => toggleSortColumn('spread'));
    const thWin = document.getElementById('th-sort-win');
    if (thWin) thWin.addEventListener('click', () => toggleSortColumn('win'));
    const thRisk = document.getElementById('th-sort-risk');
    if (thRisk) thRisk.addEventListener('click', () => toggleSortColumn('risk'));

    const sortSel = document.getElementById('select-sort');
    if (sortSel) {
      sortSel.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val === 'none') {
          state.sortKey = 'none';
          state.sortDir = 'desc';
        } else {
          const [key, dir] = val.split('_');
          state.sortKey = ['spread', 'win', 'risk', 'ev', 'eff'].includes(key) ? key : 'none';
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
      setPlannerDetailsExpanded(true);
      document.getElementById('planner-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
      }
    });

    listContainer.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('.js-toggle-detail');
      if (toggleBtn) {
        toggleStockDetail(toggleBtn.getAttribute('data-id'));
        return;
      }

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
        return;
      }

      const mainRow = e.target.closest('.stock-main-row');
      if (mainRow && !e.target.closest('input, button, a, label, select')) {
        toggleStockDetail(mainRow.getAttribute('data-row-id'));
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
