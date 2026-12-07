/**
 * Builds static GitHub Pages bundle into `dist/` with fresh live TWSE/TPEx/興櫃 snapshot.json
 */
const fs = require('node:fs');
const path = require('node:path');
const { getLotteryPayload } = require('../server');

async function main() {
  const root = path.join(__dirname, '..');
  const dist = path.join(root, 'dist');
  const distData = path.join(dist, 'data');
  const distLib = path.join(dist, 'lib');

  fs.mkdirSync(distData, { recursive: true });
  fs.mkdirSync(distLib, { recursive: true });

  console.log('Fetching live TWSE / TPEx / 興櫃 data...');
  const payload = await getLotteryPayload(true);
  fs.writeFileSync(path.join(distData, 'snapshot.json'), JSON.stringify(payload, null, 2), 'utf-8');

  // Copy static assets and make paths relative so GitHub Pages subpath (/repo-name/) works seamlessly
  let indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf-8');
  indexHtml = indexHtml
    .replace('href="/styles.css"', 'href="./styles.css"')
    .replace('src="/lib/lotteryEngine.js"', 'src="./lib/lotteryEngine.js"')
    .replace('src="/app.js"', 'src="./app.js"');

  fs.writeFileSync(path.join(dist, 'index.html'), indexHtml, 'utf-8');
  fs.writeFileSync(path.join(dist, '.nojekyll'), '', 'utf-8');
  fs.copyFileSync(path.join(root, 'public', 'styles.css'), path.join(dist, 'styles.css'));
  fs.copyFileSync(path.join(root, 'public', 'app.js'), path.join(dist, 'app.js'));
  fs.copyFileSync(path.join(root, 'lib', 'lotteryEngine.js'), path.join(distLib, 'lotteryEngine.js'));

  console.log(`Built static site to dist/ with ${payload.stocks.length} stocks.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
