/**
 * Builds static GitHub Pages bundle into `dist/` with fresh live TWSE/TPEx/興櫃 snapshot.json
 */
const fs = require('node:fs');
const path = require('node:path');
const { buildLiveLotteryPayload } = require('../server');

async function main() {
  const root = path.join(__dirname, '..');
  const dist = path.join(root, 'dist');
  const distData = path.join(dist, 'data');
  const distLib = path.join(dist, 'lib');

  fs.mkdirSync(distData, { recursive: true });
  fs.mkdirSync(distLib, { recursive: true });

  console.log('Fetching live TWSE / TPEx / 興櫃 / HiStock data...');
  let payload = null;
  let lastErr = null;
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const fresh = await buildLiveLotteryPayload();
      if (
        fresh &&
        fresh.ok === true &&
        !fresh.cached &&
        !fresh.staleWarning &&
        Array.isArray(fresh.stocks) &&
        fresh.stocks.length > 0
      ) {
        payload = fresh;
        break;
      }
      throw new Error('Empty or stale lottery payload returned');
    } catch (err) {
      lastErr = err;
      console.warn(`Attempt ${attempt}/${maxAttempts} failed: ${err.message}`);
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 4000));
    }
  }
  if (!payload) {
    throw lastErr || new Error('Failed to fetch live lottery payload after retries');
  }

  const officialCnt = payload.stocks.filter((s) => s.officialApplicants > 0).length;
  const interimCnt = payload.stocks.filter((s) => s.interimApplicants > 0).length;
  console.log(
    `Live payload verified (${payload.todayTW}): ${payload.stocks.length} unlisted stocks ` +
    `(realtime quotes: ${payload.sourceStats?.cnyesCount || 0}, official counts: ${officialCnt}, HiStock daily cumulative: ${interimCnt}, hiStockTableRows: ${payload.sourceStats?.hiStockCount || 0}).`
  );
  fs.writeFileSync(path.join(distData, 'snapshot.json'), JSON.stringify(payload, null, 2), 'utf-8');

  // Copy static assets and make paths relative so GitHub Pages subpath (/repo-name/) works seamlessly
  let indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf-8');
  indexHtml = indexHtml
    .replaceAll('href="/favicon', 'href="./favicon')
    .replaceAll('src="/favicon', 'src="./favicon')
    .replaceAll('href="/apple-touch-icon', 'href="./apple-touch-icon')
    .replace('href="/styles.css"', 'href="./styles.css"')
    .replace('src="/lib/lotteryEngine.js"', 'src="./lib/lotteryEngine.js"')
    .replace('src="/app.js"', 'src="./app.js"');

  fs.writeFileSync(path.join(dist, 'index.html'), indexHtml, 'utf-8');
  fs.writeFileSync(path.join(dist, '.nojekyll'), '', 'utf-8');
  fs.copyFileSync(path.join(root, 'public', 'styles.css'), path.join(dist, 'styles.css'));
  fs.copyFileSync(path.join(root, 'public', 'app.js'), path.join(dist, 'app.js'));
  fs.copyFileSync(path.join(root, 'lib', 'lotteryEngine.js'), path.join(distLib, 'lotteryEngine.js'));

  const iconFiles = ['favicon.svg', 'favicon-32x32.png', 'favicon.ico', 'apple-touch-icon.png', 'icon-192.png'];
  for (const file of iconFiles) {
    const src = path.join(root, 'public', file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dist, file));
    }
  }

  console.log(`Built static site to dist/ with ${payload.stocks.length} stocks.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
