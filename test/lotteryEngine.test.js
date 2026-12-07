const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('../lib/lotteryEngine');

test('ROC date parsing and Taiwan holiday-aware trading days', () => {
  assert.equal(Engine.parseTwDateToISO('115/12/14'), '2026-12-14');
  assert.equal(Engine.parseTwDateToISO('115/11/05'), '2026-11-05');
  assert.equal(Engine.parseTwDateToISO('1151204'), '2026-12-04');

  const holidays = new Set(['2026-12-25']); // 行憲紀念日休市
  // Friday 2026-12-11 -> next trading day is Monday 2026-12-14
  assert.equal(Engine.nextTradingDay('2026-12-11', holidays, 1), '2026-12-14');
  // Thursday 2026-12-24 -> 12/25 is holiday, 12/26-27 weekend -> Monday 2026-12-28
  assert.equal(Engine.nextTradingDay('2026-12-24', holidays, 1), '2026-12-28');
});

test('Spread %, gross profit, net profit & break-even calculations', () => {
  // 8058 耐特: 承銷價 59.8, 興櫃市價 76.2, 申購 1,000 股
  const m = Engine.calcSpreadMetrics({ offerPrice: 59.8, marketPrice: 76.2, subShares: 1000, feeDiscount: 0.6 });
  assert.equal(m.principal, 59800);
  assert.equal(m.lockAmount, 59870);   // 59,800 + 20 + 50
  assert.equal(m.refundAmount, 59850); // 59,800 + 50
  assert.equal(m.grossProfit, 16400);
  assert.ok(Math.abs(m.spreadPct - 27.4247) < 0.01);
  // Sell tax = floor(76200 * 0.003) = 228; Sell fee = max(20, floor(76200 * 0.001425 * 0.6)) = 65
  assert.equal(m.sellTax, 228);
  assert.equal(m.sellFee, 65);
  assert.equal(m.netProfit, 16400 - 228 - 65 - 70);
});

test('TWSE win-rate truncation & multi-share subscription (2890 永豐金 & 1711 永光)', () => {
  // 2890 永豐金: 承銷股數 54,420,000, 申購股數 3,000 -> 18,140 籤; 合格件 170,805 -> 10.62%
  const sino = Engine.calcWinRateAndEV({
    underwritingShares: 54420000,
    subShares: 3000,
    applicantCount: 170805,
    netProfit: 14000,
    accountCount: 2
  });
  assert.equal(sino.quotaCount, 18140);
  assert.equal(sino.winRatePct, 10.62);
  assert.ok(sino.multiAccountWinPct > 20.1 && sino.multiAccountWinPct < 20.2);

  // 1711 永光: 4,250 籤, 合格件 1,073 -> 100%
  const everlight = Engine.calcWinRateAndEV({
    underwritingShares: 4250000,
    subShares: 1000,
    applicantCount: 1073,
    netProfit: -500
  });
  assert.equal(everlight.winRatePct, 100);
});

test('Multi-stock capital overlap & refund relay schedule (耐特 + 宏偉 + 禾碩康-KY)', () => {
  const holidays = new Set(['2026-12-25']);

  // 1. 8058 耐特: 申購 12/07~12/09, 扣款 12/10(入帳12/09), 抽籤 12/11, 退款 12/14
  const d1 = Engine.computeSubscriptionDates(
    { startDate: '2026-12-07', endDate: '2026-12-09', drawDate: '2026-12-11', listDate: '2026-12-17' },
    holidays
  );
  // 2. 4565 宏偉: 申購 12/08~12/10, 扣款 12/11(入帳12/10), 抽籤 12/14, 退款 12/15
  const d2 = Engine.computeSubscriptionDates(
    { startDate: '2026-12-08', endDate: '2026-12-10', drawDate: '2026-12-14', listDate: '2026-12-18' },
    holidays
  );
  // 3. 7874 禾碩康-KY: 申購 12/10~12/14, 扣款 12/15(入帳12/14), 抽籤 12/16, 退款 12/17
  const d3 = Engine.computeSubscriptionDates(
    { startDate: '2026-12-10', endDate: '2026-12-14', drawDate: '2026-12-16', listDate: '2026-12-22' },
    holidays
  );

  assert.equal(d1.deductDate, '2026-12-10');
  assert.equal(d1.refundDate, '2026-12-14');
  assert.equal(d2.deductDate, '2026-12-11');
  assert.equal(d2.refundDate, '2026-12-15');
  assert.equal(d3.deductDate, '2026-12-15');
  assert.equal(d3.refundDate, '2026-12-17');

  const stock1 = { code: '8058', name: '耐特', ...d1, ...Engine.calcSpreadMetrics({ offerPrice: 59.8, marketPrice: 76.2, subShares: 1000 }) };
  const stock2 = { code: '4565', name: '宏偉', ...d2, ...Engine.calcSpreadMetrics({ offerPrice: 72, marketPrice: 96.8, subShares: 1000 }) };
  const stock3 = { code: '7874', name: '禾碩康-KY', ...d3, ...Engine.calcSpreadMetrics({ offerPrice: 115, marketPrice: null, subShares: 1000 }) };

  // Case A: 耐特 + 禾碩康-KY -> 耐特 12/14 早上退 59,850 剛好接力 禾碩康-KY 12/14 入帳 115,070!
  // Minimum capital = 115,070 + 20 (耐特不退手續費) = 115,090!
  const resPair = Engine.analyzeCapitalSchedule([stock1, stock3], { depositLeadDays: 1, holidays: ['2026-12-25'] });
  assert.equal(resPair.tracks.length, 1); // Only 1 pool of capital needed!
  assert.equal(resPair.relays.length, 1);
  assert.equal(resPair.minRequiredCapital, 115090);
  assert.equal(resPair.savedCapital, 59850);

  // Case B: 耐特 + 宏偉 + 禾碩康-KY (3 stocks)
  // Naive sum = 59,870 + 72,070 + 115,070 = 247,010
  // Exact peak on 12/14 EOD = 72,070 (宏偉 locked) + 20 (耐特 fee) + 115,070 (禾碩康 locked) = 187,160!
  const resTriple = Engine.analyzeCapitalSchedule([stock1, stock2, stock3], { depositLeadDays: 1, holidays: ['2026-12-25'] });
  assert.equal(resTriple.tracks.length, 2); // 2 concurrent tracks (耐特->禾碩康 on Track 1, 宏偉 on Track 2)
  assert.equal(resTriple.naiveSumCapital, 247010);
  assert.equal(resTriple.minRequiredCapital, 187160);
  assert.equal(resTriple.savedCapital, 59850);
  assert.equal(resTriple.overlaps.length, 2); // (耐特 & 宏偉), (宏偉 & 禾碩康)
});

test('Expected Value (EV) from win-rate & spread + 12:00 PM final subscription day calendar notification', () => {
  // 1,000 quota / 100,000 applicants = 1% winProb; grossProfit = 20,000, netProfit = 19,500
  const evRes = Engine.calcWinRateAndEV({
    underwritingShares: 1000000,
    subShares: 1000,
    applicantCount: 100000,
    grossProfit: 20000,
    netProfit: 19500,
    accountCount: 1
  });
  // grossEV = 0.01 * 20000 - 20 = +180
  // netEV   = 0.01 * 19500 - 0.99 * 20 = 195 - 19.8 = 175.2 -> 175
  assert.equal(evRes.winRatePct, 1);
  assert.equal(evRes.grossExpectedValue, 180);
  assert.equal(evRes.expectedValue, 175);

  // Calendar notification must be set at 12:00 PM Taiwan Time on endDate (最後申購日 2026-12-09)
  const sampleStock = {
    id: '8058_2026-12-07',
    code: '8058',
    name: '耐特',
    startDate: '2026-12-07',
    endDate: '2026-12-09',
    deductDate: '2026-12-10',
    drawDate: '2026-12-11',
    refundDate: '2026-12-14',
    listDate: '2026-12-17',
    offerPrice: 59.8,
    lockAmount: 59870
  };
  const ics = Engine.buildLotteryCalendarICS([sampleStock], { accountCount: 1 });
  assert.ok(ics.includes('DTSTART;TZID=Asia/Taipei:20261209T120000'));
  assert.ok(ics.includes('DTEND;TZID=Asia/Taipei:20261209T123000'));
  assert.ok(ics.includes('URL:https://manufacturer33.github.io/stock-lottery/'));
  assert.ok(ics.includes('BEGIN:VALARM'));
  assert.ok(ics.includes('TRIGGER:PT0S'));
  assert.ok(ics.includes('查看即時價差：https://manufacturer33.github.io/stock-lottery/'));

  const gcal = Engine.buildGoogleCalendarUrl(sampleStock, 1);
  assert.ok(gcal.includes('dates=20261209T120000%2F20261209T123000'));
  assert.ok(gcal.includes('ctz=Asia%2FTaipei'));
  assert.ok(gcal.includes('manufacturer33.github.io%2Fstock-lottery%2F'));
});

test('Per-10k capital efficiency (每萬元本金效率) and portfolio relay boost', () => {
  // 4565 宏偉: lockAmount = 72,070, lockDays = 5, 1,449 quota / 165,000 apps, netProfit = 24,358
  const hongwei = Engine.calcWinRateAndEV({
    underwritingShares: 1449000,
    subShares: 1000,
    applicantCount: 165000,
    grossProfit: 24800,
    netProfit: 24358,
    lockAmount: 72070,
    lockDays: 5,
    accountCount: 1
  });
  // rawEV = (1449/165000)*24358 - (1 - 1449/165000)*20 = 213.908 - 19.824 = 194.084
  // evPer10k = (194.084 / 72070) * 10000 = 26.9
  assert.equal(hongwei.expectedValue, 194);
  assert.equal(hongwei.evPer10k, 26.9);
  assert.ok(hongwei.evCapitalReturnPct > 0.26 && hongwei.evCapitalReturnPct < 0.28);
  assert.ok(hongwei.annualizedEvPct > 19 && hongwei.annualizedEvPct < 20.5);

  // 7861 貝爾威勒: lockAmount = 532,070, lockDays = 5, 1,564 quota / 240,000 apps, netProfit = 106,459
  const bellwether = Engine.calcWinRateAndEV({
    underwritingShares: 1564000,
    subShares: 1000,
    applicantCount: 240000,
    grossProfit: 109000,
    netProfit: 106459,
    lockAmount: 532070,
    lockDays: 5,
    accountCount: 1
  });
  // Higher total EV (+674 vs +194) but lower per-10k efficiency (+12.7 vs +26.9)
  assert.ok(bellwether.expectedValue > hongwei.expectedValue);
  assert.ok(hongwei.evPer10k > bellwether.evPer10k);
  assert.equal(bellwether.evPer10k, 12.7);

  // Portfolio efficiency boost via refund relay (耐特 -> 禾碩康-KY)
  const holidays = new Set(['2026-12-25']);
  const d1 = Engine.computeSubscriptionDates({ startDate: '2026-12-07', endDate: '2026-12-09', drawDate: '2026-12-11', listDate: '2026-12-17' }, holidays);
  const d3 = Engine.computeSubscriptionDates({ startDate: '2026-12-10', endDate: '2026-12-14', drawDate: '2026-12-16', listDate: '2026-12-22' }, holidays);
  const s1 = { code: '8058', name: '耐特', ...d1, ...Engine.calcSpreadMetrics({ offerPrice: 59.8, marketPrice: 76.2, subShares: 1000 }), winProb: 0.01, expectedValue: 151 };
  const s3 = { code: '7874', name: '禾碩康-KY', ...d3, ...Engine.calcSpreadMetrics({ offerPrice: 115, marketPrice: 135, subShares: 1000 }), winProb: 0.01, expectedValue: 168 };
  const sched = Engine.analyzeCapitalSchedule([s1, s3], { depositLeadDays: 1, holidays: ['2026-12-25'] });
  // Total EV = 319; minRequiredCapital = 115,090 -> portfolioEvPer10k = 27.7 > naivePortfolioEvPer10k (319 / 174,940 * 10000 = 18.2)
  assert.equal(sched.portfolioEvPer10k, 27.7);
  assert.equal(sched.naivePortfolioEvPer10k, 18.2);
  assert.ok(sched.portfolioEvPer10k > sched.naivePortfolioEvPer10k);
});

test('Zero-drift break-below probability (破發機率) distinguishes narrow-spread traps from safe high-spread IPOs', () => {
  const holidays = new Set(['2026-12-25']);
  assert.equal(Engine.countTradingDays('2026-11-26', '2026-12-07', holidays), 7);
  assert.equal(Engine.countTradingDays('2026-12-10', '2026-12-17', holidays), 5);
  assert.ok(Math.abs(Engine.normalCDF(0) - 0.5) < 1e-6);

  // 2414 精技: narrow +2.6% spread, high 62.38% win rate, realized daily vol 1.28%, 7 trading days
  const jingjiSpread = Engine.calcSpreadMetrics({ offerPrice: 46, marketPrice: 47.2, subShares: 1000, feeDiscount: 0.6 });
  const jingjiRisk = Engine.calcBreakBelowRisk({
    marketPrice: 47.2,
    breakEvenPrice: jingjiSpread.breakEvenPrice,
    subShares: 1000,
    winProb: 1900 / 3046,
    dailyVol: 0.0128,
    holdTradingDays: 7,
    marketType: '上市增資'
  });
  assert.equal(jingjiRisk.breakRiskLevel, 'high');
  assert.ok(jingjiRisk.breakBelowProbPct > 25 && jingjiRisk.breakBelowProbPct < 32);
  assert.ok(jingjiRisk.overallLossProbPct > 15 && jingjiRisk.overallLossProbPct < 20);

  // 7861 貝爾威勒: +20.5% spread, volatile 6.07%/day, 5 trading days -> moderate ~10%
  const bellSpread = Engine.calcSpreadMetrics({ offerPrice: 532, marketPrice: 641, subShares: 1000, feeDiscount: 0.6 });
  const bellRisk = Engine.calcBreakBelowRisk({
    marketPrice: 641,
    breakEvenPrice: bellSpread.breakEvenPrice,
    subShares: 1000,
    winProb: 1564 / 240000,
    dailyVol: 0.0607,
    holdTradingDays: 5,
    marketType: '初上市'
  });
  assert.equal(bellRisk.breakRiskLevel, 'moderate');
  assert.ok(bellRisk.breakBelowProbPct > 8 && bellRisk.breakBelowProbPct < 13);

  // 4565 宏偉: +34.4% spread, 3.03%/day, 5 trading days -> low < 0.5%
  const hwSpread = Engine.calcSpreadMetrics({ offerPrice: 72, marketPrice: 96.8, subShares: 1000, feeDiscount: 0.6 });
  const hwRisk = Engine.calcBreakBelowRisk({
    marketPrice: 96.8,
    breakEvenPrice: hwSpread.breakEvenPrice,
    subShares: 1000,
    winProb: 1449 / 165000,
    dailyVol: 0.0303,
    holdTradingDays: 5,
    marketType: '初上櫃'
  });
  assert.equal(hwRisk.breakRiskLevel, 'low');
  assert.ok(hwRisk.breakBelowProbPct < 0.5);

  // Upgraded recommendation signal tests (EV + evPer10k + breakBelowProbPct)
  // 2890 永豐金: spread 13.8% (<20%), yet EV +1471, evPer10k +139.4, breakBelow 5.3% -> 強力推薦!
  assert.equal(Engine.getDecisionSignal({
    isCancelled: false, hasMarketPrice: true, spreadPct: 13.8, grossProfit: 14550,
    expectedValue: 1471, evPer10k: 139.4, breakBelowProbPct: 5.3
  }).label, '強力推薦');

  // 2414 精技: high EV +584 & evPer10k +126.9, but breakBelow 28.1% -> 高破發風險!
  assert.equal(Engine.getDecisionSignal({
    isCancelled: false, hasMarketPrice: true, spreadPct: 2.6, grossProfit: 1200,
    expectedValue: 584, evPer10k: 126.9, breakBelowProbPct: 28.1
  }).label, '高破發風險');

  // 7861 貝爾威勒: high EV +674, evPer10k +12.7, moderate breakBelow 10.2% -> 值得參與!
  assert.equal(Engine.getDecisionSignal({
    isCancelled: false, hasMarketPrice: true, spreadPct: 20.5, grossProfit: 109000,
    expectedValue: 674, evPer10k: 12.7, breakBelowProbPct: 10.2
  }).label, '值得參與');

  // Crowded tiny-EV stock: spread 22%, profit 10500, but EV only +5 & evPer10k +0.8 -> 效益偏低!
  assert.equal(Engine.getDecisionSignal({
    isCancelled: false, hasMarketPrice: true, spreadPct: 22, grossProfit: 10500,
    expectedValue: 5, evPer10k: 0.8, breakBelowProbPct: 1.0
  }).label, '效益偏低');
});

test('Batch calendar grouping merges same-endDate stocks into consolidated 12:00 PM reminders', () => {
  const s1 = {
    id: '8058_2026-12-07', code: '8058', name: '耐特',
    endDate: '2026-12-09', deductDate: '2026-12-10', drawDate: '2026-12-11',
    refundDate: '2026-12-14', listDate: '2026-12-17', offerPrice: 59.8, lockAmount: 59870
  };
  const s2 = {
    id: '4565_2026-12-08', code: '4565', name: '宏偉',
    endDate: '2026-12-10', deductDate: '2026-12-11', drawDate: '2026-12-14',
    refundDate: '2026-12-15', listDate: '2026-12-18', offerPrice: 72, lockAmount: 72070
  };
  const s3 = {
    id: '7872_2026-12-08', code: '7872', name: '登豐',
    endDate: '2026-12-10', deductDate: '2026-12-11', drawDate: '2026-12-14',
    refundDate: '2026-12-15', listDate: '2026-12-18', offerPrice: 88, lockAmount: 88070
  };

  // 3 stocks across 2 unique endDates -> 2 consolidated groups (12/09 x1, 12/10 x2)
  const groups = Engine.groupStocksByDeadline([s3, s1, s2], 2);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].endDate, '2026-12-09');
  assert.equal(groups[0].stockCount, 1);
  assert.equal(groups[0].totalLockAmount, 59870 * 2);

  assert.equal(groups[1].endDate, '2026-12-10');
  assert.equal(groups[1].stockCount, 2);
  assert.equal(groups[1].totalLockAmount, (72070 + 88070) * 2);
  assert.equal(groups[1].stockNamesSummary, '4565 宏偉、7872 登豐');

  // Combined Google Calendar URL contains both stocks, 12:00 PM Asia/Taipei, and live site URL
  const parsedUrl = new URL(groups[1].googleCalendarUrl);
  assert.ok(parsedUrl.searchParams.get('text').includes('2檔：4565 宏偉、7872 登豐'));
  assert.equal(parsedUrl.searchParams.get('dates'), '20261210T120000/20261210T123000');
  assert.equal(parsedUrl.searchParams.get('ctz'), 'Asia/Taipei');
  assert.equal(parsedUrl.searchParams.get('location'), 'https://manufacturer33.github.io/stock-lottery/');
  assert.ok(parsedUrl.searchParams.get('details').includes('320,280'));
  assert.ok(parsedUrl.searchParams.get('details').includes('https://manufacturer33.github.io/stock-lottery/'));

  // Consolidated ICS produces exactly 2 deadline VALARMs (not 3), 2 draw events, and 2 list events
  const ics = Engine.buildLotteryCalendarICS([s1, s2, s3], { accountCount: 2 });
  const deadlineMatches = ics.match(/UID:sub-deadline-/g) || [];
  const alarmMatches = ics.match(/BEGIN:VALARM/g) || [];
  const drawMatches = ics.match(/UID:draw-/g) || [];
  const listMatches = ics.match(/UID:list-/g) || [];
  assert.equal(deadlineMatches.length, 2);
  assert.equal(alarmMatches.length, 2);
  assert.equal(drawMatches.length, 2);
  assert.equal(listMatches.length, 2);
  assert.ok(ics.includes('SUMMARY:[最後申購提醒] 2檔：4565 宏偉、7872 登豐'));
  assert.ok(ics.includes('查看即時價差：https://manufacturer33.github.io/stock-lottery/'));
});
