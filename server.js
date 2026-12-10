const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const Engine = require('./lib/lotteryEngine');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const LIB_DIR = path.join(__dirname, 'lib');
const DATA_DIR = path.join(__dirname, 'data');
const SNAPSHOT_FILE = path.join(DATA_DIR, 'snapshot.json');
const QUOTES_CACHE_FILE = path.join(DATA_DIR, 'quotes_cache.json');
const VOL_CACHE_FILE = path.join(DATA_DIR, 'volatility_cache.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

let memoryCache = {
  timestamp: 0,
  payload: null
};
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const VOL_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for 3-month realized daily volatility

// Load persistent last-known-good quotes so transient TPEx timeouts never wipe out 興櫃/上櫃 prices
function loadPersistentQuotesMap() {
  const map = new Map();
  try {
    if (fs.existsSync(QUOTES_CACHE_FILE)) {
      const obj = JSON.parse(fs.readFileSync(QUOTES_CACHE_FILE, 'utf-8'));
      for (const [k, v] of Object.entries(obj)) {
        if (v && v.price > 0) map.set(k, v);
      }
    }
  } catch (_) {}
  return map;
}

function savePersistentQuotesMap(quotesMap) {
  try {
    const obj = Object.fromEntries(quotesMap.entries());
    fs.writeFileSync(QUOTES_CACHE_FILE, JSON.stringify(obj), 'utf-8');
  } catch (_) {}
}

function loadVolatilityCache() {
  const map = new Map();
  try {
    if (fs.existsSync(VOL_CACHE_FILE)) {
      const obj = JSON.parse(fs.readFileSync(VOL_CACHE_FILE, 'utf-8'));
      for (const [k, v] of Object.entries(obj)) {
        if (v && v.dailyVol > 0) map.set(k, v);
      }
    }
  } catch (_) {}
  return map;
}

function saveVolatilityCache(volMap) {
  try {
    fs.writeFileSync(VOL_CACHE_FILE, JSON.stringify(Object.fromEntries(volMap.entries())), 'utf-8');
  } catch (_) {}
}

/**
 * Fetch real 3-month daily log-return volatility (σ_d) for recent/upcoming lottery stocks.
 * Cached 24h on disk so repeated refreshes incur zero overhead.
 */
async function fetchRealizedVolatilities(targetEntries) {
  const volMap = loadVolatilityCache();
  const now = Date.now();
  const seen = new Set();
  const toFetch = [];

  for (const entry of targetEntries.slice(0, 30)) {
    if (!entry.code || seen.has(entry.code)) continue;
    seen.add(entry.code);
    const cached = volMap.get(entry.code);
    if (cached && cached.fetchedAt && (now - cached.fetchedAt) < VOL_TTL_MS) continue;
    toFetch.push(entry);
  }

  if (toFetch.length > 0) {
    const queue = toFetch.slice(0, 20);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

    const worker = async (workerIdx) => {
      while (queue.length > 0) {
        const { code, marketType } = queue.shift();
        const suffixes = marketType.includes('上市') && !marketType.includes('初上市')
          ? ['.TW', '.TWO']
          : ['.TWO', '.TW'];
        const host = hosts[workerIdx % hosts.length];
        for (const suf of suffixes) {
          try {
            const j = await fetchJsonWithTimeout(
              `https://${host}/v8/finance/chart/${encodeURIComponent(code)}${suf}?interval=1d&range=3mo`,
              5000
            );
            const rawCloses = j?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || [];
            const closes = rawCloses.filter((c) => typeof c === 'number' && Number.isFinite(c) && c > 0);
            if (closes.length >= 15) {
              const rets = [];
              for (let i = 1; i < closes.length; i++) {
                rets.push(Math.log(closes[i] / closes[i - 1]));
              }
              const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
              const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (rets.length - 1);
              const dailyVol = Math.sqrt(variance);
              if (Number.isFinite(dailyVol) && dailyVol > 0) {
                volMap.set(code, {
                  dailyVol: Number(dailyVol.toFixed(5)),
                  obsDays: rets.length,
                  volSource: `近3月實測波動 (${rets.length}交易日)`,
                  fetchedAt: now
                });
                break;
              }
            }
          } catch (_) {}
          await sleep(180);
        }
        await sleep(220);
      }
    };

    await Promise.all([worker(0), worker(1)]);
    saveVolatilityCache(volMap);
  }

  return volMap;
}

function getTaiwanTodayISO() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

async function fetchJsonWithTimeout(url, timeoutMs = 12000, retries = 0) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'application/json, text/plain, */*'
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 1500));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function fetchTextWithTimeout(url, timeoutMs = 10000, retries = 0) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 1500));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function parseIsoOrTwDate(raw) {
  const s = String(raw || '').trim();
  const isoMatch = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  return Engine.parseTwDateToISO(s);
}

/**
 * Parse HiStock public subscription HTML table (https://histock.tw/stock/public.aspx)
 * to extract real daily post-close cumulative subscription counts during active/pending windows.
 */
function parseHiStockPublicTable(html) {
  const byCodeAndDraw = new Map();
  const byCodeAndStart = new Map();
  let count = 0;
  if (!html || typeof html !== 'string') {
    return { byCodeAndDraw, byCodeAndStart, count };
  }

  const tableMatch = html.match(/<table[^>]*class="[^"]*gvTB[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) {
    return { byCodeAndDraw, byCodeAndStart, count };
  }

  const rowMatches = tableMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rowMatch of rowMatches) {
    const cells = [...rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      m[1]
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    if (cells.length < 12) continue;

    const drawDate = parseIsoOrTwDate(cells[0]);
    const codeMatch = String(cells[1] || '').match(/^([0-9A-Za-z]+)/);
    const code = codeMatch ? codeMatch[1].trim() : '';
    const periodText = String(cells[3] || '').trim(); // e.g. "12/08~12/10"
    const applicants = Engine.parseCleanNumber(cells[11]);
    const note = String(cells[13] || '').trim();

    if (!code || !applicants || applicants <= 0) continue;

    const entry = {
      code,
      drawDate: drawDate || null,
      periodText,
      applicants: Math.round(applicants),
      note
    };

    if (drawDate && !byCodeAndDraw.has(`${code}_${drawDate}`)) {
      byCodeAndDraw.set(`${code}_${drawDate}`, entry);
      count++;
    }

    const startMdMatch = periodText.match(/^(\d{1,2})\/(\d{1,2})/);
    if (startMdMatch) {
      const startMD = `${startMdMatch[1].padStart(2, '0')}-${startMdMatch[2].padStart(2, '0')}`;
      const periodKey = `${code}_${startMD}`;
      if (!byCodeAndStart.has(periodKey)) {
        byCodeAndStart.set(periodKey, entry);
      }
    }
  }

  return { byCodeAndDraw, byCodeAndStart, count };
}

async function fetchInterimApplicantCounts() {
  try {
    const html = await fetchTextWithTimeout('https://histock.tw/stock/public.aspx', 8000, 1);
    return parseHiStockPublicTable(html);
  } catch (_) {
    return { byCodeAndDraw: new Map(), byCodeAndStart: new Map(), count: 0 };
  }
}

/**
 * Fetch official TWSE holiday schedules for current & next year
 */
async function fetchTaiwanMarketHolidays(currentYear) {
  const holidays = new Set(['2026-12-25', '2027-01-01']);
  const years = [currentYear, currentYear + 1];

  await Promise.allSettled(
    years.map(async (yr) => {
      const url = `https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=${yr}0101`;
      const data = await fetchJsonWithTimeout(url, 7000);
      if (data && Array.isArray(data.data)) {
        for (const row of data.data) {
          const dateStr = Engine.parseTwDateToISO(row[0]);
          const name = String(row[1] || '');
          const desc = String(row[2] || '');
          if (!dateStr) continue;
          if (name.includes('開始交易') || name.includes('最後交易')) continue;
          if (
            desc.includes('放假') ||
            desc.includes('補假') ||
            name.includes('市場無交易') ||
            name.includes('紀念日') ||
            name.includes('春節') ||
            name.includes('端午') ||
            name.includes('中秋') ||
            name.includes('國慶') ||
            name.includes('勞動節') ||
            name.includes('清明') ||
            name.includes('兒童節')
          ) {
            holidays.add(dateStr);
          }
        }
      }
    })
  );

  return Array.from(holidays).sort();
}

/**
 * Fetch TWSE Auction (競價拍賣) floor & weighted average prices for IPO reference
 */
async function fetchAuctionReferenceMap() {
  const auctionMap = new Map();
  try {
    const data = await fetchJsonWithTimeout(
      'https://www.twse.com.tw/rwd/zh/announcement/auction?response=json',
      8000
    );
    if (data && Array.isArray(data.data)) {
      for (const row of data.data) {
        const code = String(row[3] || '').trim();
        if (!code || auctionMap.has(code)) continue;
        const floorPrice = Engine.parseCleanNumber(row[10]); // 最低投標價格(競拍底價)
        const avgBidPrice = Engine.parseCleanNumber(row[23]); // 得標加權平均價格
        const auctionOpenDate = Engine.parseTwDateToISO(row[1]);
        auctionMap.set(code, {
          floorPrice: floorPrice && floorPrice > 0 ? floorPrice : null,
          avgBidPrice: avgBidPrice && avgBidPrice > 0 ? avgBidPrice : null,
          auctionOpenDate
        });
      }
    }
  } catch (_) {}
  return auctionMap;
}

/**
 * Fast Yahoo Finance fallback for any target codes missing from bulk TWSE/TPEx responses
 * (Covers 興櫃 .TWO, 上櫃 .TWO, and 上市 .TW in < 1.5s!)
 */
async function fillMissingQuotesViaYahoo(quotesMap, targetEntries) {
  await Promise.allSettled(
    targetEntries.map(async ({ code, marketType }) => {
      if (quotesMap.has(code) && quotesMap.get(code).price > 0) return;
      const suffixes = marketType.includes('上市') && !marketType.includes('初上市')
        ? ['.TW', '.TWO']
        : ['.TWO', '.TW'];
      for (const suffix of suffixes) {
        try {
          const j = await fetchJsonWithTimeout(
            `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(code)}${suffix}?interval=1d&range=5d`,
            5000
          );
          const meta = j?.chart?.result?.[0]?.meta;
          const p = Engine.parseCleanNumber(meta?.regularMarketPrice);
          if (p && p > 0) {
            const isEmerging = marketType.includes('初上市') || marketType.includes('初上櫃') || marketType.includes('興櫃');
            quotesMap.set(code, {
              price: p,
              esbAvgPrice: Engine.parseCleanNumber(meta?.chartPreviousClose) || p,
              isEmerging,
              source: isEmerging ? '興櫃報價' : (suffix === '.TWO' ? '上櫃收盤' : '上市收盤'),
              quoteDate: meta?.regularMarketTime
                ? new Date(meta.regularMarketTime * 1000).toISOString().slice(0, 10)
                : null
            });
            return;
          }
        } catch (_) {}
      }
    })
  );
}

/**
 * Fetch live stock quotes across ALL THREE Taiwan equity markets:
 * 1. TPEx Emerging Stock Market (興櫃 ESB — fetched BEFORE heavy TPEx mainboard to prevent host throttling!)
 * 2. TPEx Mainboard (上櫃)
 * 3. TWSE Listed (上市)
 * + Persistent cache retention & Yahoo Finance .TWO/.TW fallback!
 */
async function fetchAllMarketQuotes(targetStockEntries = []) {
  // Start with persistent last-known-good quotes so transient network errors never blank out prices
  const quotes = loadPersistentQuotesMap();

  // Fetch TWSE Listed & TPEx 興櫃 (ESB) first in parallel (different hosts, small fast payloads)
  const [twseRes, tpexEsbRes] = await Promise.allSettled([
    fetchJsonWithTimeout('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL', 12000),
    fetchJsonWithTimeout('https://www.tpex.org.tw/openapi/v1/tpex_esb_latest_statistics', 12000)
  ]);

  let esbCount = 0;
  if (tpexEsbRes.status === 'fulfilled' && Array.isArray(tpexEsbRes.value)) {
    for (const row of tpexEsbRes.value) {
      const code = String(row.SecuritiesCompanyCode || '').trim();
      if (!code) continue;
      const latest = Engine.parseCleanNumber(row.LatestPrice);
      const avg = Engine.parseCleanNumber(row.Average);
      const prevAvg = Engine.parseCleanNumber(row.PreviousAveragePrice);
      const price = (latest && latest > 0) ? latest : ((avg && avg > 0) ? avg : prevAvg);
      const avgRef = (avg && avg > 0) ? avg : prevAvg;
      if (price && price > 0) {
        esbCount++;
        quotes.set(code, {
          price,
          esbLatestPrice: (latest && latest > 0) ? latest : price,
          esbAvgPrice: avgRef || price,
          prevRef: prevAvg || avg || price,
          isEmerging: true,
          source: '興櫃報價',
          quoteDate: Engine.parseTwDateToISO(row.Date)
        });
      }
    }
  }

  // Sequential call to TPEx Mainboard (avoids concurrent rate-limiting on www.tpex.org.tw)
  let tpexCount = 0;
  try {
    const tpexMainVal = await fetchJsonWithTimeout(
      'https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?response=json',
      15000
    );
    if (tpexMainVal?.tables?.[0]?.data) {
      const quoteDate = Engine.parseTwDateToISO(tpexMainVal.date);
      for (const row of tpexMainVal.tables[0].data) {
        const code = String(row[0] || '').trim();
        if (!code || code.length > 6) continue;
        const close = Engine.parseCleanNumber(row[2]);
        if (close && close > 0) {
          tpexCount++;
          quotes.set(code, {
            price: close,
            change: Engine.parseCleanNumber(row[3]),
            isEmerging: false,
            source: '上櫃收盤',
            quoteDate
          });
        }
      }
    }
  } catch (_) {}

  // TWSE Listed (上市)
  let twseCount = 0;
  if (twseRes.status === 'fulfilled' && Array.isArray(twseRes.value)) {
    for (const row of twseRes.value) {
      const code = String(row.Code || '').trim();
      if (!code) continue;
      const close = Engine.parseCleanNumber(row.ClosingPrice);
      if (close && close > 0) {
        twseCount++;
        quotes.set(code, {
          price: close,
          change: Engine.parseCleanNumber(row.Change),
          isEmerging: false,
          source: '上市收盤',
          quoteDate: Engine.parseTwDateToISO(row.Date)
        });
      }
    }
  }

  // Fallback via Yahoo Finance (.TWO / .TW) for any target lottery stock still missing a quote
  if (targetStockEntries.length > 0) {
    await fillMissingQuotesViaYahoo(quotes, targetStockEntries);
  }

  savePersistentQuotesMap(quotes);

  return {
    quotes,
    sourceStats: {
      twseCount,
      tpexMainCount: tpexCount,
      tpexEsbCount: esbCount,
      cachedTotalSymbols: quotes.size
    }
  };
}

function classifyStatus(item, todayISO) {
  if (item.isCancelled) return 'cancelled';
  if (item.startDate && item.endDate) {
    if (todayISO >= item.startDate && todayISO <= item.endDate) return 'open';
    if (todayISO < item.startDate) return 'upcoming';
  }
  if (item.drawDate && todayISO <= item.drawDate) return 'pending_draw';
  if (item.listDate && todayISO <= item.listDate) return 'drawn_pending_list';
  return 'completed';
}

async function buildLiveLotteryPayload() {
  const todayISO = getTaiwanTodayISO();
  const currentYear = Number(todayISO.slice(0, 4));

  const [publicForm, holidays, auctionMap, interimData] = await Promise.all([
    fetchJsonWithTimeout('https://www.twse.com.tw/rwd/zh/announcement/publicForm?response=json', 12000, 2),
    fetchTaiwanMarketHolidays(currentYear),
    fetchAuctionReferenceMap(),
    fetchInterimApplicantCounts()
  ]);

  if (!publicForm || !Array.isArray(publicForm.data)) {
    throw new Error('Invalid TWSE publicForm response');
  }

  // Extract unlisted equity target list (top 80) — exclude bonds and already-listed stocks (撥券掛牌日早於今日)
  const rawEquityRows = [];
  for (const row of publicForm.data) {
    const marketType = String(row[4] || '').trim();
    const isBond = marketType.includes('央債') || marketType.includes('公債') || marketType.includes('公司債');
    if (isBond) continue;
    const rowListDate = Engine.parseTwDateToISO(row[11]);
    const rowDrawDate = Engine.parseTwDateToISO(row[1]);
    if (rowListDate && rowListDate < todayISO) continue;
    if (!rowListDate && rowDrawDate && rowDrawDate < todayISO) continue;
    rawEquityRows.push(row);
    if (rawEquityRows.length >= 80) break;
  }

  const targetEntries = rawEquityRows.map((r) => ({
    code: String(r[3] || '').trim(),
    marketType: String(r[4] || '').trim()
  }));

  const [{ quotes, sourceStats }, volMap] = await Promise.all([
    fetchAllMarketQuotes(targetEntries),
    fetchRealizedVolatilities(targetEntries)
  ]);
  sourceStats.hiStockCount = interimData.count || 0;
  const holidaySet = new Set(holidays);

  const stocks = [];
  for (const row of rawEquityRows) {
    const marketType = String(row[4] || '').trim();
    const id = `${String(row[3] || '').trim()}_${Engine.parseTwDateToISO(row[5]) || row[0]}`;
    const code = String(row[3] || '').trim();
    const name = String(row[2] || '').trim();
    const drawDate = Engine.parseTwDateToISO(row[1]);
    const startDate = Engine.parseTwDateToISO(row[5]);
    const endDate = Engine.parseTwDateToISO(row[6]);
    const listDate = Engine.parseTwDateToISO(row[11]);
    const underwriter = String(row[12] || '').trim();

    const provisionalShares = Engine.parseCleanNumber(row[7]) || 0;
    const actualShares = Engine.parseCleanNumber(row[8]);
    const underwritingShares = (actualShares && actualShares > 0) ? actualShares : provisionalShares;

    const provisionalPrice = Engine.parseCleanNumber(row[9]);
    const actualPrice = Engine.parseCleanNumber(row[10]);
    const offerPrice = (actualPrice && actualPrice > 0) ? actualPrice : provisionalPrice;
    const isPriceProvisional = !(actualPrice && actualPrice > 0);

    const subShares = Engine.parseCleanNumber(row[13]) || 1000;
    const officialApplicants = Engine.parseCleanNumber(row[15]) || 0;
    const officialWinRate = Engine.parseCleanNumber(row[16]);
    const cancelNote = String(row[17] || '').trim();
    const isCancelled = cancelNote.length > 0;

    // Match real daily post-close cumulative subscription counts during active/pending windows
    const startMD = startDate ? startDate.slice(5) : '';
    const interimMatch =
      (drawDate ? interimData.byCodeAndDraw.get(`${code}_${drawDate}`) : null) ||
      (startMD ? interimData.byCodeAndStart.get(`${code}_${startMD}`) : null) ||
      null;
    const interimApplicants =
      officialApplicants === 0 && interimMatch && interimMatch.applicants > 0
        ? interimMatch.applicants
        : 0;
    const interimApplicantsNote = interimApplicants > 0 ? (interimMatch.note || '') : '';
    const interimApplicantsSource = interimApplicants > 0 ? 'HiStock盤後累計' : null;
    const defaultApplicants = officialApplicants > 0 ? officialApplicants : interimApplicants;

    const dates = Engine.computeSubscriptionDates(
      { startDate, endDate, drawDate, listDate },
      holidaySet
    );

    const quoteInfo = quotes.get(code) || null;
    const auctionInfo = auctionMap.get(code) || null;
    const volInfo = volMap.get(code) || null;
    const isDirectKY = !quoteInfo && (marketType.includes('第一上市') || name.includes('-KY'));

    const marketPrice = quoteInfo ? quoteInfo.price : null;

    const spread = Engine.calcSpreadMetrics({
      offerPrice,
      marketPrice,
      subShares,
      feeDiscount: 0.6
    });

    const defaultDepositDate = dates.deductDate ? Engine.addCalendarDays(dates.deductDate, -1) : null;
    const defaultLockDays = defaultDepositDate && dates.refundDate
      ? Math.max(1, Engine.diffCalendarDays(defaultDepositDate, dates.refundDate))
      : null;
    const holdTradingDays = dates.deductDate && dates.listDate
      ? Math.max(1, Engine.countTradingDays(dates.deductDate, dates.listDate, holidaySet))
      : null;

    const win = Engine.calcWinRateAndEV({
      underwritingShares,
      subShares,
      applicantCount: defaultApplicants,
      grossProfit: spread.grossProfit,
      netProfit: spread.netProfit,
      lockAmount: spread.lockAmount,
      lockDays: defaultLockDays,
      accountCount: 1
    });

    const risk = Engine.calcBreakBelowRisk({
      marketPrice,
      breakEvenPrice: spread.breakEvenPrice,
      subShares,
      winProb: win.winProb,
      dailyVol: volInfo ? volInfo.dailyVol : null,
      volSource: volInfo ? volInfo.volSource : null,
      holdTradingDays,
      marketType
    });

    const signal = Engine.getDecisionSignal({
      isCancelled,
      hasMarketPrice: spread.hasMarketPrice,
      spreadPct: spread.spreadPct,
      grossProfit: spread.grossProfit,
      expectedValue: win.expectedValue,
      evPer10k: win.evPer10k,
      breakBelowProbPct: risk.breakBelowProbPct
    });

    const item = {
      id,
      serialNo: Number(row[0]) || 0,
      code,
      name,
      marketType,
      underwriter,
      ...dates,
      provisionalPrice,
      actualPrice,
      offerPrice,
      isPriceProvisional,
      underwritingShares,
      underwritingLots: Math.floor(underwritingShares / 1000),
      subShares,
      subLots: subShares / 1000,
      officialApplicants,
      officialWinRate,
      interimApplicants,
      interimApplicantsNote,
      interimApplicantsSource,
      cancelNote,
      isCancelled,
      marketPrice,
      esbLatestPrice: quoteInfo?.esbLatestPrice || null,
      esbAvgPrice: quoteInfo?.esbAvgPrice || null,
      isEmergingQuote: Boolean(quoteInfo?.isEmerging),
      priceSource: quoteInfo ? quoteInfo.source : (isDirectKY ? 'KY免興櫃直上' : null),
      quoteDate: quoteInfo ? quoteInfo.quoteDate : null,
      auctionFloorPrice: auctionInfo?.floorPrice || null,
      auctionAvgPrice: auctionInfo?.avgBidPrice || null,
      realizedDailyVol: volInfo ? volInfo.dailyVol : null,
      realizedVolSource: volInfo ? volInfo.volSource : null,
      isDirectKY,
      ...spread,
      ...win,
      ...risk,
      signal
    };

    item.status = classifyStatus(item, todayISO);
    if (item.status === 'completed') continue;
    stocks.push(item);
  }

  const payload = {
    ok: true,
    fetchedAt: new Date().toISOString(),
    todayTW: todayISO,
    holidays,
    sourceStats,
    totalCount: stocks.length,
    stocks
  };

  try {
    fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(payload, null, 2), 'utf-8');
  } catch (_) {}

  return payload;
}

let refreshInFlight = null;

function hydrateCacheFromDiskIfEmpty() {
  if (memoryCache.payload) return;
  try {
    if (fs.existsSync(SNAPSHOT_FILE)) {
      const snap = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf-8'));
      if (snap && Array.isArray(snap.stocks)) {
        memoryCache = { timestamp: 0, payload: snap };
      }
    }
  } catch (_) {}
}

function triggerBackgroundRefresh() {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = buildLiveLotteryPayload()
    .then((fresh) => {
      memoryCache = { timestamp: Date.now(), payload: fresh };
      return fresh;
    })
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

async function getLotteryPayload(forceRefresh = false) {
  hydrateCacheFromDiskIfEmpty();
  const now = Date.now();

  if (!forceRefresh && memoryCache.payload) {
    const isFresh = now - memoryCache.timestamp < CACHE_TTL_MS;
    if (!isFresh) {
      // Stale-while-revalidate: return immediately and refresh asynchronously
      triggerBackgroundRefresh().catch(() => {});
    }
    return { ...memoryCache.payload, cached: true };
  }

  try {
    const fresh = await triggerBackgroundRefresh();
    return { ...fresh, cached: false };
  } catch (err) {
    if (memoryCache.payload) {
      return { ...memoryCache.payload, cached: true, staleWarning: err.message };
    }
    throw err;
  }
}

function serveStaticFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/lottery' && req.method === 'GET') {
      const force = parsedUrl.searchParams.get('refresh') === '1';
      const data = await getLotteryPayload(force);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify(data));
      return;
    }

    if (pathname === '/lib/lotteryEngine.js' && req.method === 'GET') {
      serveStaticFile(res, path.join(LIB_DIR, 'lotteryEngine.js'));
      return;
    }

    let safeRelPath = pathname === '/' ? '/index.html' : pathname;
    safeRelPath = path.normalize(safeRelPath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safeRelPath);

    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    serveStaticFile(res, fullPath);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
});

if (require.main === module) {
  getLotteryPayload(false).catch((e) => {
    console.error('[Warmup Warning]', e.message);
  });
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`抽籤賺價差 server listening on http://localhost:${PORT}`);
  });
}

module.exports = { server, getLotteryPayload, buildLiveLotteryPayload, parseHiStockPublicTable };
