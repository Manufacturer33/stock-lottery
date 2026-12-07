/**
 * Taiwan Stock Public Subscription (股票抽籤 / 公開申購) Core Calculation Engine
 * Shared by both backend server.js and frontend app.js (UMD-compatible).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LotteryEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HANDLING_FEE = 20; // 申購處理費 20 元 (未中籤不退)
  const POSTAGE_FEE = 50;  // 中籤通知郵寄工本費 50 元 (未中籤會退還)
  const SELL_TAX_RATE = 0.003; // 台股證交稅 0.3%
  const BROKER_FEE_RATE = 0.001425; // 券商手續費牌告 0.1425%

  /**
   * Parse numbers from TWSE formatted strings like "1,449,000", "59.8", "未訂出", "---"
   */
  function parseCleanNumber(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    if (val === null || val === undefined) return null;
    const cleaned = String(val).replace(/,/g, '').trim();
    if (!cleaned || cleaned === '未訂出' || cleaned === '---' || cleaned === '-' || cleaned === 'N/A') {
      return null;
    }
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }

  /**
   * Convert ROC date string ("115/12/14" or "1151214") or ISO date to "YYYY-MM-DD"
   */
  function parseTwDateToISO(str) {
    if (!str) return null;
    const s = String(str).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(s)) {
      const [y, m, d] = s.split('/');
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    if (/^\d{2,3}\/\d{1,2}\/\d{1,2}$/.test(s)) {
      const [rocY, m, d] = s.split('/');
      const year = Number(rocY) + 1911;
      return `${year}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    if (/^\d{7}$/.test(s)) {
      const year = Number(s.slice(0, 3)) + 1911;
      const m = s.slice(3, 5);
      const d = s.slice(5, 7);
      return `${year}-${m}-${d}`;
    }
    return null;
  }

  /**
   * Date arithmetic in UTC to avoid local timezone DST shifts on YYYY-MM-DD strings
   */
  function isoToUTCDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  function utcDateToISO(dt) {
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addCalendarDays(iso, deltaDays) {
    const dt = isoToUTCDate(iso);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return utcDateToISO(dt);
  }

  function getWeekdayUTC(iso) {
    return isoToUTCDate(iso).getUTCDay(); // 0 = Sun, 6 = Sat
  }

  const WEEKDAY_NAMES_ZH = ['日', '一', '二', '三', '四', '五', '六'];

  function formatShortDate(iso, withWeekday = true) {
    if (!iso) return '-';
    const [, m, d] = iso.split('-');
    if (!withWeekday) return `${m}/${d}`;
    const wk = WEEKDAY_NAMES_ZH[getWeekdayUTC(iso)];
    return `${m}/${d}(${wk})`;
  }

  function diffCalendarDays(isoA, isoB) {
    const a = isoToUTCDate(isoA).getTime();
    const b = isoToUTCDate(isoB).getTime();
    return Math.round((b - a) / 86400000);
  }

  /**
   * Check whether a YYYY-MM-DD date is a Taiwan stock market trading/settlement business day
   * @param {string} iso
   * @param {Set<string>} holidaySet - Set of YYYY-MM-DD market closed dates
   */
  function isTradingDay(iso, holidaySet = new Set()) {
    const day = getWeekdayUTC(iso);
    if (day === 0 || day === 6) return false;
    if (holidaySet && holidaySet.has(iso)) return false;
    return true;
  }

  function nextTradingDay(iso, holidaySet = new Set(), steps = 1) {
    let cur = iso;
    let count = 0;
    while (count < steps) {
      cur = addCalendarDays(cur, 1);
      if (isTradingDay(cur, holidaySet)) count++;
    }
    return cur;
  }

  function prevTradingDay(iso, holidaySet = new Set(), steps = 1) {
    let cur = iso;
    let count = 0;
    while (count < steps) {
      cur = addCalendarDays(cur, -1);
      if (isTradingDay(cur, holidaySet)) count++;
    }
    return cur;
  }

  /**
   * Count market trading days strictly after isoStart up to and including isoEnd
   */
  function countTradingDays(isoStart, isoEnd, holidaySet = new Set()) {
    if (!isoStart || !isoEnd || isoEnd <= isoStart) return 0;
    let cur = isoStart;
    let count = 0;
    let safety = 0;
    while (cur < isoEnd && safety < 120) {
      cur = addCalendarDays(cur, 1);
      if (isTradingDay(cur, holidaySet)) count++;
      safety++;
    }
    return count;
  }

  /**
   * Compute full Taiwan IPO subscription schedule dates from TWSE fields:
   * - startDate: 申購開始日
   * - endDate: 申購結束日
   * - deductDate: 扣款日 = 申購結束日次一營業日 (亦即抽籤日前一營業日)
   * - drawDate: 抽籤日
   * - refundDate: 未中籤退款日 = 抽籤日次一營業日早上
   * - listDate: 撥券(掛牌)日
   */
  function computeSubscriptionDates({ startDate, endDate, drawDate, listDate }, holidaySet = new Set()) {
    const deductDate = endDate
      ? nextTradingDay(endDate, holidaySet, 1)
      : (drawDate ? prevTradingDay(drawDate, holidaySet, 1) : null);
    const refundDate = drawDate ? nextTradingDay(drawDate, holidaySet, 1) : null;
    // If won and sold on listDate, T+2 settlement day for proceeds:
    const listSellSettleDate = listDate ? nextTradingDay(listDate, holidaySet, 2) : null;

    return {
      startDate,
      endDate,
      deductDate,
      drawDate,
      refundDate,
      listDate,
      listSellSettleDate
    };
  }

  /**
   * Calculate spread %, gross profit, net profit (after tax/fees), and safety margin
   */
  function calcSpreadMetrics({ offerPrice, marketPrice, subShares = 1000, feeDiscount = 0.6 }) {
    const principal = Math.round((offerPrice || 0) * subShares);
    const lockAmount = principal + HANDLING_FEE + POSTAGE_FEE; // 預扣總額 = 承銷價款 + 20 + 50
    const refundAmount = principal + POSTAGE_FEE;              // 未中籤退款 = 承銷價款 + 50 (20不退)

    if (!offerPrice || offerPrice <= 0 || marketPrice === null || marketPrice === undefined || marketPrice <= 0) {
      return {
        principal,
        lockAmount,
        refundAmount,
        hasMarketPrice: false,
        spreadPerShare: null,
        spreadPct: null,
        grossProfit: null,
        sellTax: null,
        sellFee: null,
        netProfit: null,
        safetyMarginPct: null
      };
    }

    const spreadPerShare = marketPrice - offerPrice;
    const spreadPct = ((marketPrice - offerPrice) / offerPrice) * 100;
    const marketValue = marketPrice * subShares;
    const grossProfit = Math.round(spreadPerShare * subShares);
    const sellTax = Math.floor(marketValue * SELL_TAX_RATE);
    const sellFee = Math.max(20, Math.floor(marketValue * BROKER_FEE_RATE * feeDiscount));
    const netProfit = grossProfit - sellTax - sellFee - HANDLING_FEE - POSTAGE_FEE;
    // Safety margin: how many % marketPrice can fall before hitting break-even (offerPrice + costs)
    const breakEvenPrice = (lockAmount + sellTax + sellFee) / subShares;
    const safetyMarginPct = ((marketPrice - breakEvenPrice) / marketPrice) * 100;

    return {
      principal,
      lockAmount,
      refundAmount,
      hasMarketPrice: true,
      spreadPerShare,
      spreadPct,
      grossProfit,
      sellTax,
      sellFee,
      netProfit,
      breakEvenPrice,
      safetyMarginPct
    };
  }

  /**
   * Calculate win rate (%) and Expected Value (EV) based on TWSE or custom applicant count
   * Official TWSE rule:
   * - quotaCount (可中籤總件數) = floor(實際承銷股數 / 申購股數)
   * - winRatePct = min(100, floor((quotaCount / applicantCount) * 10000) / 100)
   */
  function calcWinRateAndEV({
    underwritingShares,
    subShares = 1000,
    applicantCount = 0,
    grossProfit = null,
    netProfit = null,
    lockAmount = null,
    lockDays = null,
    accountCount = 1
  }) {
    const quotaCount = subShares > 0 ? Math.floor((underwritingShares || 0) / subShares) : 0;
    let winRatePct = null;
    let winProb = null;

    if (applicantCount && applicantCount > 0 && quotaCount > 0) {
      if (applicantCount <= quotaCount) {
        winRatePct = 100;
        winProb = 1;
      } else {
        const rawPct = (quotaCount / applicantCount) * 100;
        // Match TWSE 2-decimal truncation (with high-precision fallback when < 0.01%)
        winRatePct = rawPct >= 0.01 ? Math.floor(rawPct * 100) / 100 : Number(rawPct.toFixed(4));
        winProb = quotaCount / applicantCount;
      }
    }

    // Multi-account probability of winning at least 1 lot: 1 - (1 - p)^N
    const n = Math.max(1, Math.floor(accountCount || 1));
    const multiAccountWinPct = winProb !== null ? (1 - Math.pow(1 - winProb, n)) * 100 : null;

    // Pure Spread Expected Value: p * (grossProfit - 20) - (1 - p) * 20 = p * grossProfit - 20
    let grossExpectedValue = null;
    if (winProb !== null && grossProfit !== null) {
      grossExpectedValue = Math.round(winProb * grossProfit - HANDLING_FEE);
    }

    // Net Expected Value (after sell tax, broker fee, $20 handling & $50 postage): p * netProfit - (1 - p) * 20
    let rawExpectedValue = null;
    let expectedValue = null;
    if (winProb !== null && netProfit !== null) {
      rawExpectedValue = winProb * netProfit - (1 - winProb) * HANDLING_FEE;
      expectedValue = Math.round(rawExpectedValue);
    }

    // Capital Efficiency: EV per NT$10,000 locked capital (每萬元本金效率)
    let evPer10k = null;
    let evCapitalReturnPct = null;
    let annualizedEvPct = null;
    if (rawExpectedValue !== null && lockAmount && lockAmount > 0) {
      evPer10k = Number(((rawExpectedValue / lockAmount) * 10000).toFixed(1));
      evCapitalReturnPct = Number(((rawExpectedValue / lockAmount) * 100).toFixed(3));
      if (lockDays && lockDays > 0) {
        annualizedEvPct = Number((((rawExpectedValue / lockAmount) * (365 / lockDays)) * 100).toFixed(1));
      }
    }

    // Max applicant count where EV >= 0:
    let breakEvenApplicants = null;
    if (netProfit !== null && quotaCount > 0) {
      breakEvenApplicants = netProfit > 0 ? Math.floor((quotaCount * (netProfit + HANDLING_FEE)) / HANDLING_FEE) : 0;
    }

    return {
      quotaCount,
      applicantCount: applicantCount || 0,
      winRatePct,
      winProb,
      multiAccountWinPct,
      grossExpectedValue,
      expectedValue,
      evPer10k,
      evCapitalReturnPct,
      annualizedEvPct,
      lockDays: lockDays || null,
      breakEvenApplicants
    };
  }

  /**
   * Standard Normal CDF Phi(x) via Abramowitz & Stegun 7.1.26 (max error < 1.5e-7)
   */
  function normalCDF(x) {
    if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * ax);
    const poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    const erf = 1 - poly * Math.exp(-ax * ax);
    return 0.5 * (1 + sign * erf);
  }

  /**
   * Zero-Drift Log-Normal Break-Below Risk Model (破發機率與風報比模型)
   * Purely driven by observable volatility (realized 3-month daily vol or market baseline)
   * and exact trading days from deductDate (last point of escape) to listDate (first day to sell).
   * Assumes ZERO arbitrary price drift (mu = 0).
   */
  function calcBreakBelowRisk({
    marketPrice,
    breakEvenPrice,
    subShares = 1000,
    winProb = null,
    dailyVol = null,
    volSource = null,
    holdTradingDays = null,
    marketType = ''
  }) {
    const isIPO = String(marketType || '').includes('初上');
    const defaultVol = isIPO ? 0.032 : 0.022;
    const hasRealizedVol = typeof dailyVol === 'number' && Number.isFinite(dailyVol) && dailyVol > 0;
    const effectiveDailyVol = Math.max(0.01, Math.min(0.10, hasRealizedVol ? dailyVol : defaultVol));
    const effectiveVolSource = hasRealizedVol
      ? (volSource || '近3月歷史波動')
      : (isIPO ? '初上市櫃基準波動' : '現增股基準波動');
    const effectiveHoldDays = (typeof holdTradingDays === 'number' && holdTradingDays > 0)
      ? holdTradingDays
      : (isIPO ? 5 : 7);

    if (!marketPrice || marketPrice <= 0 || !breakEvenPrice || breakEvenPrice <= 0) {
      return {
        dailyVol: effectiveDailyVol,
        dailyVolPct: Number((effectiveDailyVol * 100).toFixed(2)),
        volSource: effectiveVolSource,
        holdTradingDays: effectiveHoldDays,
        periodVolPct: Number((effectiveDailyVol * Math.sqrt(effectiveHoldDays) * 100).toFixed(1)),
        breakBelowProb: null,
        breakBelowProbPct: null,
        overallLossProbPct: null,
        putRiskPerLot: null,
        omegaRatio: null,
        breakRiskLevel: 'unknown'
      };
    }

    const sigmaT = effectiveDailyVol * Math.sqrt(effectiveHoldDays);
    const d1 = (Math.log(marketPrice / breakEvenPrice) + 0.5 * sigmaT * sigmaT) / sigmaT;
    const d2 = d1 - sigmaT;

    const breakBelowProb = Math.max(0, Math.min(1, normalCDF(-d2)));
    const breakBelowProbPct = Number((breakBelowProb * 100).toFixed(1));
    const overallLossProbPct = winProb !== null && winProb !== undefined
      ? Number((winProb * breakBelowProb * 100).toFixed(2))
      : null;

    // Exact Zero-Drift Black-Scholes expected loss below break-even (Protective Put value)
    const putPerShare = breakEvenPrice * normalCDF(-d2) - marketPrice * normalCDF(-d1);
    const callPerShare = marketPrice * normalCDF(d1) - breakEvenPrice * normalCDF(d2);
    const putRiskPerLot = Math.max(0, Math.round(putPerShare * subShares));
    const callGainPerLot = Math.max(0, Math.round(callPerShare * subShares));

    let omegaRatio = null;
    if (winProb !== null && winProb !== undefined) {
      const expGain = winProb * callGainPerLot;
      const expLoss = winProb * putRiskPerLot + (1 - winProb) * HANDLING_FEE;
      omegaRatio = expLoss > 0 ? Number((expGain / expLoss).toFixed(1)) : 999;
    }

    let breakRiskLevel = 'low';
    if (breakBelowProbPct >= 15) breakRiskLevel = 'high';
    else if (breakBelowProbPct >= 5) breakRiskLevel = 'moderate';

    return {
      dailyVol: effectiveDailyVol,
      dailyVolPct: Number((effectiveDailyVol * 100).toFixed(2)),
      volSource: effectiveVolSource,
      holdTradingDays: effectiveHoldDays,
      periodVolPct: Number((sigmaT * 100).toFixed(1)),
      breakBelowProb,
      breakBelowProbPct,
      overallLossProbPct,
      putRiskPerLot,
      omegaRatio,
      breakRiskLevel
    };
  }

  /**
   * Generate smart recommendation badge driven by break-below risk, Expected Value (EV), and per-10k efficiency
   */
  function getDecisionSignal({
    isCancelled,
    hasMarketPrice,
    spreadPct,
    grossProfit,
    expectedValue,
    evPer10k = null,
    breakBelowProbPct = null
  }) {
    if (isCancelled) {
      return { level: 'cancelled', label: '取消申購', reason: '主辦承銷商或發行公司已公告取消本次公開申購' };
    }
    if (!hasMarketPrice) {
      return { level: 'unknown', label: '待估市價', reason: '無興櫃或現股報價（如 KY 初上市），可點擊市價輸入預估價試算' };
    }
    if (spreadPct <= 0 || grossProfit <= 150) {
      return { level: 'avoid', label: '折價避開', reason: '市價低於或貼近承銷價，扣稅費後虧損，建議避開（已申購可於扣款前轉出資金取消）' };
    }
    if (expectedValue !== null && expectedValue < 0) {
      return { level: 'caution', label: '負期望值', reason: '申購人數過多且價差偏小，長期期望值小於 20 元手續費' };
    }
    if (breakBelowProbPct !== null && breakBelowProbPct >= 15) {
      return {
        level: 'caution',
        label: '高破發風險',
        reason: `價差偏薄或股價波動偏大，中籤後到撥券日破發虧損機率高達 ${breakBelowProbPct}%，小心高勝率逆向選擇陷阱`
      };
    }

    // Primary quantitative rating when EV & per-10k efficiency are available
    if (expectedValue !== null && evPer10k !== null) {
      const isLowBreakRisk = breakBelowProbPct === null || breakBelowProbPct < 10;
      if (isLowBreakRisk && ((expectedValue >= 100 && evPer10k >= 10) || evPer10k >= 20)) {
        return {
          level: 'strong',
          label: '強力推薦',
          reason: `低破發風險（${breakBelowProbPct ?? 0}%）且具高期望值（+$${expectedValue}）或高每萬元效率（+$${evPer10k}/萬），性價比與安全邊際俱佳`
        };
      }
      if (expectedValue >= 30 || evPer10k >= 8) {
        const riskNote = breakBelowProbPct !== null && breakBelowProbPct >= 10
          ? `（留意中度破發風險 ${breakBelowProbPct}%）`
          : '';
        return {
          level: 'good',
          label: '值得參與',
          reason: `正向期望值（+$${expectedValue}）與合理資金效率（+$${evPer10k}/萬）${riskNote}`
        };
      }
      return {
        level: 'caution',
        label: '效益偏低',
        reason: `雖為正期望值（+$${expectedValue}，每萬 +$${evPer10k}/萬），但報酬偏薄，扣除資金機會成本與時間心力後吸引力有限`
      };
    }

    // Fallback rating before applicant count is known (EV not yet computed)
    if (spreadPct >= 20 && grossProfit >= 10000 && (breakBelowProbPct === null || breakBelowProbPct < 10)) {
      return { level: 'strong', label: '高價差推薦', reason: '價差超過 20%、單籤獲利破萬且破發風險低（待補申購人數算 EV）' };
    }
    if (spreadPct >= 15 && grossProfit >= 3000) {
      return { level: 'good', label: '值得關注', reason: '價差逾 15% 具安全緩衝（待補申購人數算 EV）' };
    }
    if (spreadPct < 8) {
      return { level: 'caution', label: '留意波動', reason: '價差小於 8%，撥券前股價若回檔易破發，請留意扣款日前市價表現' };
    }
    return { level: 'good', label: '正向可抽', reason: '具正向價差空間，可依閒置資金參與抽籤' };
  }

  /**
   * Core Feature #3: Multi-Stock Capital Overlap, Relay & Minimum Required Funds Engine
   *
   * Models exact cash-flow mechanics of Taiwan Stock Subscription:
   * - Each stock i must have funds deposited by `depositDate`:
   *     depositDate = deductDate - depositLeadDays (default depositLeadDays = 1 -> "扣款日前一天要入帳")
   * - Funds are unlocked on `releaseDate` morning:
   *     - Normal rollover mode (`conservativeAllWin = false`): `releaseDate = refundDate` (抽籤日次一營業日早上退回 承銷價款+50元郵資，20元處理費不退)
   *     - Conservative all-win mode (`conservativeAllWin = true`): `releaseDate = listSellSettleDate` (假設每檔都抽中，需等撥券日賣出 T+2 交割款回流，或壓住全部本金)
   * - Key non-overlap condition:
   *     If Stock A's `refundDate <= Stock B's depositDate`, Stock A's refund arrives on `refundDate` morning BEFORE
   *     Stock B's end-of-day deposit deadline on `depositDate`! Thus Stock A's returned principal CAN fund Stock B!
   *     Otherwise (`refundDate > depositDate`), Stock A and Stock B overlap and require concurrent capital!
   */
  function analyzeCapitalSchedule(selectedStocks, options = {}) {
    const depositLeadDays = options.depositLeadDays !== undefined ? Number(options.depositLeadDays) : 1;
    const accountCount = Math.max(1, Math.floor(Number(options.accountCount) || 1));
    const conservativeAllWin = Boolean(options.conservativeAllWin);
    const holidaySet = options.holidaySet instanceof Set ? options.holidaySet : new Set(options.holidays || []);

    const active = (selectedStocks || []).filter((s) => s && !s.isCancelled && s.deductDate && s.drawDate);
    if (active.length === 0) {
      return {
        count: 0,
        accountCount,
        depositLeadDays,
        conservativeAllWin,
        minRequiredCapital: 0,
        minRequiredPerAccount: 0,
        naiveSumCapital: 0,
        savedCapital: 0,
        conservativePeakCapital: 0,
        totalHandlingFees: 0,
        combinedAtLeastOneWinPct: 0,
        totalExpectedValue: 0,
        tracks: [],
        relays: [],
        overlaps: [],
        dailyLedger: [],
        items: [],
        calendarRange: null
      };
    }

    // Enrich each stock with exact schedule window [startLockDate, releaseDate)
    const items = active.map((s) => {
      const depositDate = depositLeadDays > 0
        ? addCalendarDays(s.deductDate, -depositLeadDays)
        : s.deductDate;
      // Practical banking note if depositDate lands on weekend:
      const depositWeekday = getWeekdayUTC(depositDate);
      const recommendedBankDay = !isTradingDay(depositDate, holidaySet)
        ? prevTradingDay(depositDate, holidaySet, 1)
        : depositDate;

      const refundDate = s.refundDate || nextTradingDay(s.drawDate, holidaySet, 1);
      const conservativeReleaseDate = s.listSellSettleDate || (s.listDate ? nextTradingDay(s.listDate, holidaySet, 2) : addCalendarDays(refundDate, 7));

      const singleLock = s.lockAmount;
      const singleRefund = s.refundAmount;

      return {
        ...s,
        depositDate,
        depositWeekday,
        recommendedBankDay,
        refundDate,
        conservativeReleaseDate,
        effectiveReleaseDate: conservativeAllWin ? conservativeReleaseDate : refundDate,
        totalLockAmount: singleLock * accountCount,
        totalRefundAmount: singleRefund * accountCount,
        totalFeeCost: HANDLING_FEE * accountCount
      };
    });

    // Sort chronologically by depositDate asc, then effectiveReleaseDate asc, then totalLockAmount desc
    items.sort((a, b) => {
      if (a.depositDate !== b.depositDate) return a.depositDate.localeCompare(b.depositDate);
      if (a.effectiveReleaseDate !== b.effectiveReleaseDate) return a.effectiveReleaseDate.localeCompare(b.effectiveReleaseDate);
      return b.totalLockAmount - a.totalLockAmount;
    });

    // 1. Exact Bank Cash-Flow Simulation (Normal Rollover vs Conservative Mode)
    function simulateCashPeak(modeConservative) {
      const events = [];
      for (const item of items) {
        events.push({
          date: item.depositDate,
          phase: 2, // Afternoon/EOD deposit lock (processed AFTER morning refunds on same date)
          type: 'lock',
          amount: -item.totalLockAmount,
          stock: item
        });
        const relDate = modeConservative ? item.conservativeReleaseDate : item.refundDate;
        const relAmount = modeConservative ? item.totalLockAmount - item.totalFeeCost : item.totalRefundAmount;
        events.push({
          date: relDate,
          phase: 1, // Morning 08:30 refund (processed BEFORE EOD deposit locks on same date!)
          type: 'refund',
          amount: +relAmount,
          stock: item
        });
      }

      events.sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return a.phase - b.phase;
      });

      let netFlow = 0;
      let maxDeficit = 0;
      const byDateMap = new Map();

      for (const ev of events) {
        netFlow += ev.amount;
        if (-netFlow > maxDeficit) {
          maxDeficit = -netFlow;
        }
        if (!byDateMap.has(ev.date)) {
          byDateMap.set(ev.date, {
            date: ev.date,
            refundEvents: [],
            lockEvents: [],
            endNetFlow: netFlow,
            minNetFlowOnDay: netFlow
          });
        }
        const dayEntry = byDateMap.get(ev.date);
        if (ev.type === 'refund') dayEntry.refundEvents.push(ev);
        else dayEntry.lockEvents.push(ev);
        dayEntry.endNetFlow = netFlow;
        if (netFlow < dayEntry.minNetFlowOnDay) dayEntry.minNetFlowOnDay = netFlow;
      }

      // Second pass with initialBalance = maxDeficit to show intuitive account cash balance >= 0 each day!
      const dailyLedger = Array.from(byDateMap.values()).map((d) => ({
        date: d.date,
        dateLabel: formatShortDate(d.date, true),
        refunds: d.refundEvents.map((e) => ({
          code: e.stock.code,
          name: e.stock.name,
          amount: e.amount
        })),
        locks: d.lockEvents.map((e) => ({
          code: e.stock.code,
          name: e.stock.name,
          deductDate: e.stock.deductDate,
          amount: Math.abs(e.amount)
        })),
        lockedCapitalAfterDay: -d.endNetFlow,
        remainingAccountCash: maxDeficit + d.endNetFlow
      }));

      return { requiredCapital: maxDeficit, dailyLedger };
    }

    const normalSim = simulateCashPeak(false);
    const conservativeSim = simulateCashPeak(true);
    const activeSim = conservativeAllWin ? conservativeSim : normalSim;

    const naiveSumCapital = items.reduce((acc, it) => acc + it.totalLockAmount, 0);
    const minRequiredCapital = activeSim.requiredCapital;
    const savedCapital = Math.max(0, naiveSumCapital - minRequiredCapital);

    // 2. Swimlane Track Assignment (資金池套數分配 & 退款接力配對)
    // Assign each item to an existing track whose last item released on or before item.depositDate.
    // Prefer the available track whose refunded amount best covers item.totalLockAmount (largest freed pool first).
    const tracks = []; // [{ trackIndex, items: [], peakTrackCapital }]
    const relays = [];

    for (const item of items) {
      let chosenTrack = null;
      for (const tr of tracks) {
        const lastItem = tr.items[tr.items.length - 1];
        if (lastItem.effectiveReleaseDate <= item.depositDate) {
          if (
            !chosenTrack ||
            lastItem.totalRefundAmount > chosenTrack.items[chosenTrack.items.length - 1].totalRefundAmount
          ) {
            chosenTrack = tr;
          }
        }
      }

      if (chosenTrack) {
        const prevItem = chosenTrack.items[chosenTrack.items.length - 1];
        const reusedAmount = Math.min(prevItem.totalRefundAmount, item.totalLockAmount);
        const topUpNeeded = Math.max(0, item.totalLockAmount - prevItem.totalRefundAmount);
        item.trackIndex = chosenTrack.trackIndex;
        item.relayedFrom = {
          code: prevItem.code,
          name: prevItem.name,
          releaseDate: prevItem.effectiveReleaseDate,
          refundedAmount: prevItem.totalRefundAmount,
          reusedAmount,
          topUpNeeded
        };
        chosenTrack.items.push(item);
        relays.push({
          trackIndex: chosenTrack.trackIndex,
          fromCode: prevItem.code,
          fromName: prevItem.name,
          fromReleaseDate: prevItem.effectiveReleaseDate,
          fromRefundAmount: prevItem.totalRefundAmount,
          toCode: item.code,
          toName: item.name,
          toDepositDate: item.depositDate,
          toDeductDate: item.deductDate,
          toLockAmount: item.totalLockAmount,
          reusedAmount,
          topUpNeeded
        });
      } else {
        const newTrackIndex = tracks.length + 1;
        item.trackIndex = newTrackIndex;
        item.relayedFrom = null;
        tracks.push({
          trackIndex: newTrackIndex,
          items: [item]
        });
      }
    }

    // Enrich tracks with per-track required funding
    for (const tr of tracks) {
      let net = 0;
      let peak = 0;
      for (let idx = 0; idx < tr.items.length; idx++) {
        const it = tr.items[idx];
        net -= it.totalLockAmount;
        if (-net > peak) peak = -net;
        const relAmt = conservativeAllWin ? (it.totalLockAmount - it.totalFeeCost) : it.totalRefundAmount;
        net += relAmt;
      }
      tr.trackRequiredCapital = peak;
    }

    // 3. Pairwise Overlap Detection (找出哪些股票扣款鎖定期重疊、無法共用同一筆錢)
    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        // Intervals [a.depositDate, a.effectiveReleaseDate) and [b.depositDate, b.effectiveReleaseDate)
        const overlapStart = a.depositDate > b.depositDate ? a.depositDate : b.depositDate;
        const overlapEndExclusive = a.effectiveReleaseDate < b.effectiveReleaseDate
          ? a.effectiveReleaseDate
          : b.effectiveReleaseDate;
        if (overlapStart < overlapEndExclusive) {
          overlaps.push({
            stockA: { code: a.code, name: a.name, amount: a.totalLockAmount, depositDate: a.depositDate, releaseDate: a.effectiveReleaseDate },
            stockB: { code: b.code, name: b.name, amount: b.totalLockAmount, depositDate: b.depositDate, releaseDate: b.effectiveReleaseDate },
            overlapStart,
            overlapEndInclusive: addCalendarDays(overlapEndExclusive, -1),
            combinedAmount: a.totalLockAmount + b.totalLockAmount
          });
        }
      }
    }

    // 4. Calendar Range for Gantt Chart visualization
    let minDate = items[0].startDate || items[0].depositDate;
    let maxDate = items[0].effectiveReleaseDate;
    for (const it of items) {
      const candidateStart = it.startDate && it.startDate < it.depositDate ? it.depositDate : it.depositDate;
      if (candidateStart < minDate) minDate = candidateStart;
      if (it.effectiveReleaseDate > maxDate) maxDate = it.effectiveReleaseDate;
      if (it.listDate && it.listDate > maxDate && diffCalendarDays(it.effectiveReleaseDate, it.listDate) <= 6) {
        maxDate = it.listDate;
      }
    }
    // Add 1 day padding on both ends for clean visual timeline
    const rangeStart = addCalendarDays(minDate, -1);
    const rangeEnd = addCalendarDays(maxDate, 1);
    const calendarDays = [];
    let cursor = rangeStart;
    while (cursor <= rangeEnd) {
      calendarDays.push({
        iso: cursor,
        shortLabel: formatShortDate(cursor, false),
        weekday: WEEKDAY_NAMES_ZH[getWeekdayUTC(cursor)],
        isHolidayOrWeekend: !isTradingDay(cursor, holidaySet)
      });
      cursor = addCalendarDays(cursor, 1);
    }

    // Combined probability of winning at least 1 stock across all selected stocks & accounts
    let probWinNone = 1;
    let hasAnyWinProb = false;
    let hasAnyEv = false;
    let totalExpectedValue = 0;
    for (const it of items) {
      if (it.winProb !== null && it.winProb !== undefined) {
        hasAnyWinProb = true;
        probWinNone *= Math.pow(1 - it.winProb, accountCount);
      }
      if (it.expectedValue !== null && it.expectedValue !== undefined) {
        hasAnyEv = true;
        totalExpectedValue += it.expectedValue * accountCount;
      }
    }

    const portfolioEvPer10k = hasAnyEv && minRequiredCapital > 0
      ? Number(((totalExpectedValue / minRequiredCapital) * 10000).toFixed(1))
      : null;
    const naivePortfolioEvPer10k = hasAnyEv && naiveSumCapital > 0
      ? Number(((totalExpectedValue / naiveSumCapital) * 10000).toFixed(1))
      : null;

    return {
      count: items.length,
      accountCount,
      depositLeadDays,
      conservativeAllWin,
      minRequiredCapital,
      minRequiredPerAccount: Math.ceil(minRequiredCapital / accountCount),
      naiveSumCapital,
      savedCapital,
      normalRequiredCapital: normalSim.requiredCapital,
      conservativePeakCapital: conservativeSim.requiredCapital,
      totalHandlingFees: items.length * HANDLING_FEE * accountCount,
      combinedAtLeastOneWinPct: hasAnyWinProb ? (1 - probWinNone) * 100 : null,
      totalExpectedValue: hasAnyEv ? totalExpectedValue : null,
      portfolioEvPer10k,
      naivePortfolioEvPer10k,
      tracks,
      relays,
      overlaps,
      dailyLedger: activeSim.dailyLedger,
      items,
      calendarRange: {
        start: rangeStart,
        end: rangeEnd,
        totalDays: calendarDays.length,
        days: calendarDays
      }
    };
  }

  const SITE_URL = 'https://manufacturer33.github.io/stock-lottery/';

  function formatStockNamesShort(stocks, maxShown = 3) {
    const list = (stocks || []).filter(Boolean);
    if (list.length === 0) return '';
    const labels = list.map((s) => `${s.code} ${s.name}`);
    if (labels.length <= maxShown) return labels.join('、');
    return `${labels.slice(0, maxShown).join('、')}等 ${labels.length} 檔`;
  }

  /**
   * Build Google Calendar quick-add URL scheduled at 12:00 PM Taiwan Time on endDate (最後申購日中午12點).
   * Supports either a single stock object or an array of stocks sharing the same endDate.
   */
  function buildGoogleCalendarUrl(stockOrStocks, accountCount = 1, siteUrl = SITE_URL) {
    const count = Math.max(1, Math.floor(Number(accountCount) || 1));
    const list = (Array.isArray(stockOrStocks) ? stockOrStocks : [stockOrStocks])
      .filter((s) => s && !s.isCancelled && s.endDate);
    if (list.length === 0) return null;

    const endDate = list[0].endDate;
    const ymd = endDate.replace(/-/g, '');
    const totalLock = list.reduce((sum, s) => sum + ((s.lockAmount || 0) * count), 0);

    let title;
    let details;

    if (list.length === 1) {
      const s = list[0];
      title = `[股票抽籤截止提醒] ${s.code} ${s.name} (13:30截止申購｜需備款 $${totalLock.toLocaleString('en-US')})`;
      details = [
        `即時價差＆破發機率查詢：${siteUrl}`,
        `最後申購日：${s.endDate}（13:30 截止收件，請確認市價仍具正價差）`,
        `需備妥扣款總額：NT$ ${totalLock.toLocaleString('en-US')}（共 ${count} 戶）`,
        `扣款日：${s.deductDate || '-'}｜抽籤日：${s.drawDate || '-'}｜未中籤退款日：${s.refundDate || '-'}`
      ].join('\n');
    } else {
      const shortNames = formatStockNamesShort(list, 3);
      title = `[股票抽籤截止提醒] ${list.length}檔：${shortNames} (13:30截止｜總備款 $${totalLock.toLocaleString('en-US')})`;
      const itemLines = list.map((s, idx) => {
        const lock = (s.lockAmount || 0) * count;
        return `${idx + 1}. ${s.code} ${s.name}｜備款 $${lock.toLocaleString('en-US')}｜扣款 ${s.deductDate || '-'}｜抽籤 ${s.drawDate || '-'}｜退款 ${s.refundDate || '-'}`;
      });
      details = [
        `即時價差＆破發機率查詢：${siteUrl}`,
        `最後申購日：${endDate}（13:30 截止收件，請確認市價仍具正價差）`,
        `本批共勾選 ${list.length} 檔（共 ${count} 戶），合計需備款：NT$ ${totalLock.toLocaleString('en-US')}`,
        '',
        '【勾選標的明細】',
        ...itemLines
      ].join('\n');
    }

    const params = new URLSearchParams({
      action: 'TEMPLATE',
      text: title,
      dates: `${ymd}T120000/${ymd}T123000`,
      ctz: 'Asia/Taipei',
      location: siteUrl,
      details
    });
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  /**
   * Group selected stocks by their final subscription date (endDate) so stocks sharing the same
   * deadline can be added to Google Calendar or .ics together as one consolidated 12:00 PM reminder.
   */
  function groupStocksByDeadline(stocks, accountCount = 1, siteUrl = SITE_URL) {
    const count = Math.max(1, Math.floor(Number(accountCount) || 1));
    const byEndDate = new Map();

    for (const s of (stocks || [])) {
      if (!s || s.isCancelled || !s.endDate) continue;
      if (!byEndDate.has(s.endDate)) byEndDate.set(s.endDate, []);
      byEndDate.get(s.endDate).push(s);
    }

    return Array.from(byEndDate.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([endDate, groupStocks]) => {
        const sortedStocks = [...groupStocks].sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
        const totalLockAmount = sortedStocks.reduce((sum, s) => sum + ((s.lockAmount || 0) * count), 0);
        return {
          endDate,
          shortDate: formatShortDate(endDate, true),
          stocks: sortedStocks,
          stockCount: sortedStocks.length,
          totalLockAmount,
          stockNamesSummary: sortedStocks.map((s) => `${s.code} ${s.name}`).join('、'),
          shortNamesSummary: formatStockNamesShort(sortedStocks, 3),
          googleCalendarUrl: buildGoogleCalendarUrl(sortedStocks, count, siteUrl)
        };
      });
  }

  /**
   * Build RFC 5545 iCalendar (.ics) content with consolidated 12:00 PM Taiwan Time reminders
   * grouped by endDate (最後申購日中午12點), plus grouped drawDate & listDate events.
   */
  function buildLotteryCalendarICS(stocks, options = {}) {
    const accountCount = Math.max(1, Math.floor(Number(options.accountCount) || 1));
    const siteUrl = options.siteUrl || SITE_URL;
    const dtstamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const toYmd = (iso) => iso.replace(/-/g, '');
    const activeStocks = (stocks || []).filter((s) => s && !s.isCancelled);

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//抽籤賺價差//Taiwan Stock Lottery Planner//ZH',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VTIMEZONE',
      'TZID:Asia/Taipei',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0800',
      'TZOFFSETTO:+0800',
      'TZNAME:CST',
      'END:STANDARD',
      'END:VTIMEZONE'
    ];

    // 1. Consolidated Primary Notification Events: grouped by 最後申購日 (endDate) 中午 12:00
    const deadlineGroups = groupStocksByDeadline(activeStocks, accountCount, siteUrl);
    for (const grp of deadlineGroups) {
      const ymd = toYmd(grp.endDate);
      const codesKey = grp.stocks.map((s) => s.code || s.id).join('-');
      const totalLockStr = grp.totalLockAmount.toLocaleString('en-US');

      let summary;
      let description;
      let alarmDesc;

      if (grp.stockCount === 1) {
        const s = grp.stocks[0];
        summary = `[最後申購提醒] ${s.code} ${s.name} (13:30截止｜備款 $${totalLockStr})`;
        description = `即時價差＆破發機率查詢：${siteUrl}\\n今日 13:30 截止申購！請確認目前市價未破發後送出申購，並確認交割戶已備妥 NT$ ${totalLockStr}（隔營業日 ${s.deductDate || '-'} 扣款｜${s.drawDate || '-'} 抽籤｜未中籤 ${s.refundDate || '-'} 退款）。`;
        alarmDesc = `${s.code} ${s.name} 最後申購日 12:00 提醒（13:30截止｜備款 $${totalLockStr}）查看即時價差：${siteUrl}`;
      } else {
        summary = `[最後申購提醒] ${grp.stockCount}檔：${grp.shortNamesSummary} (13:30截止｜總備款 $${totalLockStr})`;
        const detailRows = grp.stocks.map((s, idx) => {
          const lock = ((s.lockAmount || 0) * accountCount).toLocaleString('en-US');
          return `${idx + 1}. ${s.code} ${s.name}｜備款 $${lock}｜扣款 ${s.deductDate || '-'}｜抽籤 ${s.drawDate || '-'}｜退款 ${s.refundDate || '-'}`;
        });
        description = [
          `即時價差＆破發機率查詢：${siteUrl}`,
          `今日 13:30 截止申購共 ${grp.stockCount} 檔（${accountCount} 戶）｜合計需備款 NT$ ${totalLockStr}`,
          '【勾選標的明細】',
          ...detailRows
        ].join('\\n');
        alarmDesc = `${grp.stockCount}檔最後申購日 12:00 提醒（${grp.shortNamesSummary}｜總備款 $${totalLockStr}）查看即時價差：${siteUrl}`;
      }

      lines.push(
        'BEGIN:VEVENT',
        `UID:sub-deadline-${ymd}-${codesKey}@lotcalc.tw`,
        `DTSTAMP:${dtstamp}`,
        `DTSTART;TZID=Asia/Taipei:${ymd}T120000`,
        `DTEND;TZID=Asia/Taipei:${ymd}T123000`,
        `URL:${siteUrl}`,
        `LOCATION:${siteUrl}`,
        `SUMMARY:${summary}`,
        `DESCRIPTION:${description}`,
        'BEGIN:VALARM',
        'TRIGGER:PT0S',
        'ACTION:DISPLAY',
        `DESCRIPTION:${alarmDesc}`,
        'END:VALARM',
        'END:VEVENT'
      );
    }

    // 2. Consolidated Draw Day Events: grouped by drawDate
    const byDrawDate = new Map();
    for (const s of activeStocks) {
      if (!s.drawDate) continue;
      if (!byDrawDate.has(s.drawDate)) byDrawDate.set(s.drawDate, []);
      byDrawDate.get(s.drawDate).push(s);
    }
    for (const [drawDate, group] of Array.from(byDrawDate.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      const sorted = [...group].sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
      const ymd = toYmd(drawDate);
      const codesKey = sorted.map((s) => s.code || s.id).join('-');
      const summary = sorted.length === 1
        ? `[抽籤開獎] ${sorted[0].code} ${sorted[0].name} 公開抽籤日`
        : `[抽籤開獎] ${sorted.length}檔：${formatStockNamesShort(sorted, 3)} 公開抽籤日`;
      const descLines = sorted.map((s) => `${s.code} ${s.name}（未中籤 ${s.refundDate || '-'} 早上退還本金與 $50 郵資）`);
      lines.push(
        'BEGIN:VEVENT',
        `UID:draw-${ymd}-${codesKey}@lotcalc.tw`,
        `DTSTAMP:${dtstamp}`,
        `DTSTART;VALUE=DATE:${ymd}`,
        `URL:${siteUrl}`,
        `LOCATION:${siteUrl}`,
        `SUMMARY:${summary}`,
        `DESCRIPTION:${descLines.join('\\n')}\\n抽籤賺價差：${siteUrl}`,
        'END:VEVENT'
      );
    }

    // 3. Consolidated Listing / Share Distribution Events: grouped by listDate (08:30)
    const byListDate = new Map();
    for (const s of activeStocks) {
      if (!s.listDate) continue;
      if (!byListDate.has(s.listDate)) byListDate.set(s.listDate, []);
      byListDate.get(s.listDate).push(s);
    }
    for (const [listDate, group] of Array.from(byListDate.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      const sorted = [...group].sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
      const ymd = toYmd(listDate);
      const codesKey = sorted.map((s) => s.code || s.id).join('-');
      const summary = sorted.length === 1
        ? `[撥券掛牌] ${sorted[0].code} ${sorted[0].name} 中籤新股撥券 (08:30 可委託賣出)`
        : `[撥券掛牌] ${sorted.length}檔：${formatStockNamesShort(sorted, 3)} 新股撥券 (08:30 可委託賣出)`;
      const descLines = sorted.map((s) => `${s.code} ${s.name}（承銷價 ${s.offerPrice} 元）`);
      lines.push(
        'BEGIN:VEVENT',
        `UID:list-${ymd}-${codesKey}@lotcalc.tw`,
        `DTSTAMP:${dtstamp}`,
        `DTSTART;TZID=Asia/Taipei:${ymd}T083000`,
        `DTEND;TZID=Asia/Taipei:${ymd}T090000`,
        `URL:${siteUrl}`,
        `LOCATION:${siteUrl}`,
        `SUMMARY:${summary}`,
        `DESCRIPTION:${descLines.join('\\n')}\\n中籤者今日新股撥入集保帳戶。\\n抽籤賺價差：${siteUrl}`,
        'END:VEVENT'
      );
    }

    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  return {
    HANDLING_FEE,
    POSTAGE_FEE,
    SELL_TAX_RATE,
    BROKER_FEE_RATE,
    SITE_URL,
    parseCleanNumber,
    parseTwDateToISO,
    addCalendarDays,
    diffCalendarDays,
    getWeekdayUTC,
    formatShortDate,
    isTradingDay,
    nextTradingDay,
    prevTradingDay,
    countTradingDays,
    computeSubscriptionDates,
    calcSpreadMetrics,
    calcWinRateAndEV,
    normalCDF,
    calcBreakBelowRisk,
    getDecisionSignal,
    analyzeCapitalSchedule,
    buildGoogleCalendarUrl,
    groupStocksByDeadline,
    buildLotteryCalendarICS
  };
});
