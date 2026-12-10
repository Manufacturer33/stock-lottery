const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHiStockPublicTable } = require('../server');

test('HiStock public table parser extracts real daily cumulative applicant counts', () => {
  const html = `
    <table class="gvTB">
      <tr><th>抽籤日期</th><th>股票代號 名稱</th><th>發行市場</th><th>申購期間</th><th>撥券日期</th><th>承銷張數</th><th>承銷價</th><th>市價</th><th>獲利</th><th>報酬率(%)</th><th>申購張數</th><th>總合格件</th><th>中籤率(%)</th><th>備註</th></tr>
      <tr><td>2026/12/14</td><td><a href="#">7861</a> 貝爾威勒</td><td>初上市</td><td>12/08~12/10</td><td>12/18</td><td>1,564</td><td>449.86</td><td>544.0</td><td>94,140</td><td>20.9</td><td>1</td><td>11,217</td><td>13.94</td><td><span>截止日</span></td></tr>
      <tr><td>2026/12/11</td><td>8058 耐特</td><td>初上市</td><td>12/07~12/09</td><td>12/17</td><td>1,224</td><td>59.8</td><td>72.5</td><td>12,700</td><td>21.2</td><td>1</td><td>48,052</td><td>2.55</td><td>已截止</td></tr>
      <tr><td>2026/12/22</td><td>6599 普達系統</td><td>初上櫃</td><td>12/16~12/18</td><td>12/29</td><td>615</td><td>25.5</td><td>34.0</td><td>8,450</td><td>33.1</td><td>1</td><td>0</td><td>0</td><td></td></tr>
    </table>`;
  const res = parseHiStockPublicTable(html);
  assert.equal(res.count, 2); // stocks with 0 count are ignored
  assert.equal(res.byCodeAndDraw.get('7861_2026-12-14').applicants, 11217);
  assert.equal(res.byCodeAndDraw.get('7861_2026-12-14').note, '截止日');
  assert.equal(res.byCodeAndDraw.get('8058_2026-12-11').applicants, 48052);
  assert.equal(res.byCodeAndStart.get('8058_12-07').applicants, 48052);
  assert.equal(res.byCodeAndDraw.has('6599_2026-12-22'), false);

  assert.equal(parseHiStockPublicTable('').count, 0);
  assert.equal(parseHiStockPublicTable('<html>no table</html>').count, 0);
});
