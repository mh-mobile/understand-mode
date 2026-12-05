#!/usr/bin/env node
// 「書き出す」と「ArtiTail に送る」の確認（偽の claude なので費用ゼロ）
//   1. Claudeが答えている途中は押せないこと
//   2. 書き出したHTMLに、スクリプト・合言葉・セッションIDが入らず、メモとたたんだ付箋の中身は残ること
//   3. ボードより広い画面では方眼のまま、狭い画面（ArtiTail の右側の枠、iPhone）では1列になり、横にはみ出さないこと
//   4. 「書き出してから閉じる」で、書き出してから閉じること
//   5. ArtiTail に送るボタンがあれば、送ってリンクが出て、ArtiTail の中でも1列で読めること
// 使い方: 別の端末で `npm run mock -- 4504 dev/fixtures/sample-main.md` を動かしてから node dev/test-export.js
//         ArtiTail も確かめるなら、~/.understand-mode/artitail-url に送り先（例 http://localhost:8080）を書いてから mock を起動する。
// 引数でURLを渡さなければ dev/.mock-url を読む。

'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const URL = process.argv[2] || fs.readFileSync(path.join(__dirname, '.mock-url'), 'utf8').trim();
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const ok = (name, cond, detail) => {
  console.log(`${cond ? '  OK  ' : '  NG  '} ${name}${cond || !detail ? '' : `\n        ${detail}`}`);
  if (!cond) failed++;
};

// 本物の選択と同じく、太字やインラインコード、段落途中の改行をまたいで選ぶ（e2e.js と同じ）
async function select(page, rootSel, needle) {
  await page.evaluate(([rootSel, needle]) => {
    const root = document.querySelector(rootSel);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = []; let n;
    while ((n = w.nextNode())) nodes.push(n);
    const flat = nodes.map((x) => x.data).join('');
    let norm = ''; const back = [];
    for (let i = 0; i < flat.length; i++) {
      if (/\s/.test(flat[i])) { if (norm.endsWith(' ')) continue; norm += ' '; } else { norm += flat[i]; }
      back.push(i);
    }
    const want = needle.replace(/\s+/g, ' ').trim();
    const hit = norm.indexOf(want);
    if (hit < 0) throw new Error('not found: ' + needle);
    const locate = (offset) => {
      let pos = 0;
      for (const node of nodes) { if (offset <= pos + node.data.length) return { node, offset: offset - pos }; pos += node.data.length; }
    };
    const a = locate(back[hit]), b = locate(back[hit + want.length - 1] + 1);
    const r = document.createRange(); r.setStart(a.node, a.offset); r.setEnd(b.node, b.offset);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    const rect = r.getBoundingClientRect();
    a.node.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: rect.right, clientY: rect.bottom }));
  }, [rootSel, needle]);
  await page.waitForSelector('#sel-menu:not([hidden])');
}
const action = (page, a) => page.click(`#sel-menu button[data-action="${a}"]`);
const idle = (page) => page.waitForFunction(() => document.querySelector('#pending').hidden, null, { timeout: 20000 });

// 書き出したページ（frame）の並び方と、横にはみ出していないか
const layoutOf = (frame) => frame.evaluate(() => ({
  stickies: document.querySelectorAll('.sticky').length,
  position: getComputedStyle(document.querySelector('.sticky')).position,
  wires: getComputedStyle(document.querySelector('#wires')).display,
  overflow: document.documentElement.scrollWidth - innerWidth,
  width: innerWidth,
  svgs: document.querySelectorAll('.diagram-box svg, .chart-box svg').length,
}));

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(URL);
  await page.waitForSelector('#main-body h1');

  // 図・データ（承認してグラフ）・メモ・たたんだ質問の付箋を作る
  await select(page, '#main-body', 'イベントの来場者が立ち寄ったものと考えられます');
  await action(page, 'diagram');
  const busy = await page.evaluate(() => [document.querySelector('#btn-export').disabled, document.querySelector('#ret-export').disabled]);
  ok('答えを待っている間は「書き出す」も「書き出してから閉じる」も押せない', busy[0] && busy[1], JSON.stringify(busy));
  await idle(page);
  ok('答えが来たら押せる', await page.evaluate(() => !document.querySelector('#btn-export').disabled));
  await select(page, '#main-body', '日別に見ると12日と13日が突出していて');
  await action(page, 'data');
  await idle(page);
  await page.click('.sticky.focused .btn-run');
  await idle(page);
  await select(page, '#main-body', '客単価');
  await action(page, 'memo');
  const MEMO = 'メモ：季節要因を先に疑う <b>太字にならない</b>';
  await page.fill('.sticky.focused textarea.memo-edit', MEMO);
  await select(page, '#main-body', 'イベントの来場者が立ち寄ったものと考えられます');
  await action(page, 'term');
  await idle(page);
  await page.click('.sticky.focused .st-btn:nth-of-type(2)'); // たたむ
  await page.waitForTimeout(1200);

  const secrets = await page.evaluate(() => {
    const st = JSON.parse(sessionStorage.getItem('understand-state'));
    return { token: new URLSearchParams(location.search).get('t'), sessions: Object.values(st.stickies).map((s) => s.sessionId).filter(Boolean) };
  });

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const file = path.join(SHOTS, 'export.html');
  await dl.saveAs(file);
  const html = fs.readFileSync(file, 'utf8');
  ok('ファイル名は understand-<題名>-<日時>.html', /^understand-.+-\d{8}-\d{4}\.html$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  ok('スクリプトが入っていない', !/<script/i.test(html));
  ok('外のものを読まない CSP が付いている', html.includes(`content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"`));
  ok('合言葉が入っていない', secrets.token && !html.includes(secrets.token));
  ok('セッションIDが入っていない', secrets.sessions.length >= 3 && secrets.sessions.every((id) => !html.includes(id)) && !html.includes('mock-main-session'), JSON.stringify(secrets.sessions));
  ok('メモの文字が残る（HTMLとしては読まない）', html.includes('メモ：季節要因を先に疑う &lt;b&gt;太字にならない&lt;/b&gt;'));
  ok('入力欄とボタンは残らない', !/<textarea|<button/i.test(html));
  ok('たたんだ付箋も中身ごと残る', html.includes('レシート枚数') && (html.match(/class="sticky /g) || []).length === 4 && !html.includes('class="sticky t-term folded'));
  ok('ボードのたたんだ付箋は、たたんだまま', await page.evaluate(() => !!document.querySelector('.sticky.t-term.folded')));
  console.log(`        ${Buffer.byteLength(html)} バイト`);

  // ボードより広い画面・ArtiTail の右側の枠くらい・iPhone
  const board = Number((html.match(/@media \(max-width: (\d+)px\)/) || [])[1]);
  const views = [['wide', board + 100, 900, false], ['frame', 1035, 860, false], ['phone', 390, 844, true]];
  for (const [name, width, height, isMobile] of views) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile, hasTouch: isMobile, deviceScaleFactor: isMobile ? 2 : 1 });
    const p = await ctx.newPage();
    await p.goto('file://' + file);
    const l = await layoutOf(p.mainFrame());
    if (name === 'wide') ok(`${width}px：方眼のまま（付箋はその位置、線あり）`, l.position === 'absolute' && l.wires !== 'none', JSON.stringify(l));
    else ok(`${width}px：本筋の下に1列、横にはみ出さない`, l.position === 'relative' && l.wires === 'none' && l.overflow <= 0, JSON.stringify(l));
    ok(`${width}px：図とグラフが描けたまま`, l.svgs >= 2, JSON.stringify(l.svgs));
    await p.screenshot({ path: path.join(SHOTS, `export-${name}.png`), fullPage: name !== 'wide' });
    await ctx.close();
  }

  // ArtiTail に送る（設定があるときだけボタンが出る）
  if (await page.isVisible('#btn-artitail')) {
    await page.click('#btn-artitail');
    await page.waitForSelector('#notice a, #notice.error', { timeout: 40000 });
    const link = await page.evaluate(() => { const a = document.querySelector('#notice a'); return a ? { href: a.href, text: a.textContent, target: a.target } : { error: document.querySelector('#notice').textContent }; });
    ok('ArtiTail に送れて、新しいタブで開くリンクが出る', link.href && link.text === 'ArtiTail に送りました（クリックで開く）' && link.target === '_blank', JSON.stringify(link));
    if (link.href) {
      for (const [name, width, height, isMobile] of [['desktop', 1440, 900, false], ['phone', 390, 844, true]]) {
        const ctx = await browser.newContext({ viewport: { width, height }, isMobile, hasTouch: isMobile, deviceScaleFactor: isMobile ? 2 : 1 });
        const p = await ctx.newPage();
        await p.goto(link.href);
        await p.waitForTimeout(2500);
        const frame = p.frames().find((f) => f !== p.mainFrame());
        const l = frame ? await layoutOf(frame) : null;
        ok(`ArtiTail の中（${name}）：1列で、横にはみ出さない`, l && l.position === 'relative' && l.overflow <= 0 && l.stickies === 4, JSON.stringify(l));
        await p.screenshot({ path: path.join(SHOTS, `artitail-${name}.png`) });
        await ctx.close();
      }
    }
  } else {
    console.log('  --   ArtiTail に送る：~/.understand-mode/artitail-url がないので飛ばしました');
  }

  // 書き出してから閉じる
  await page.click('#btn-finish');
  await page.check('#ret-export');
  const [last] = await Promise.all([page.waitForEvent('download'), page.click('#btn-ret-none')]);
  await page.waitForSelector('#done:not([hidden])');
  ok('「書き出してから閉じる」で書き出してから閉じる', /\.html$/.test(last.suggestedFilename()));

  ok('画面のエラーがない', errors.length === 0, JSON.stringify(errors));
  await browser.close();
  console.log(failed ? `\n${failed}件 失敗しました\n` : '\nすべて通りました\n');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
