#!/usr/bin/env node
// ArtiTail に送るところの確認（Claudeも本物の ArtiTail も使わないので費用ゼロ）
//   1. 送り先の URL は http(s) だけ。空白・制御文字・相対の HOME は断ること
//   2. 手元の小さなサーバーに、title / tags / index.html がフォームの値とファイルで届くこと
//   3. 値をファイル名として読まないこと、プロキシを通らないこと、リダイレクトを追わないこと
//   4. 送り先以外のリンクは見せないこと、理由は200字までで手元のパスを出さないこと
//   5. サーバーの /api/artitail は合言葉が要り、設定がなければボタンを出さないこと
// 使い方: node dev/test-artitail.js [ArtiTail の URL（例 http://localhost:8080。渡したときだけ本物にも送る）]

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'skill', 'understand', 'app');
const artitail = require(path.join(APP, 'artitail.js'));
const REAL = process.argv[2];

let failed = 0;
function ok(name, cond, detail) {
  console.log(`${cond ? '  OK  ' : '  NG  '} ${name}${cond || !detail ? '' : `\n        ${detail}`}`);
  if (!cond) failed++;
}

// 届いたリクエストを覚えておき、決めた答えを返す小さなサーバー
function fakeArtitail(answer) {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      got.push({ method: req.method, url: req.url, headers: req.headers, body });
      const a = answer(req, got.length, base);
      res.writeHead(a.status || 200, Object.assign({ 'Content-Type': 'application/json' }, a.headers || {}));
      res.end(a.body);
    });
  });
  let base;
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve({ base, got, close: () => server.close() });
  }));
}
const stored = (id, version) => (req, n, base) => ({ body: JSON.stringify({ artifact: { id, version: version || n }, view_url: `${base}/#${id}` }) });

// multipart の各部分を { 名前: { filename, type, value } } にする
function parts(req) {
  const boundary = (req.headers['content-type'].match(/boundary=(.+)$/) || [])[1];
  const out = {};
  for (const chunk of req.body.split('--' + boundary)) {
    const m = chunk.match(/^\r\nContent-Disposition: form-data; name="([^"]+)"(?:; filename="([^"]*)")?\r\n(?:Content-Type: ([^\r]+)\r\n)?\r\n([\s\S]*)\r\n$/);
    if (m) out[m[1]] = { filename: m[2], type: m[3], value: m[4] };
  }
  return out;
}

function startServer(home) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'understand-test-'));
  fs.writeFileSync(path.join(dir, 'main.md'), '# テスト\n');
  fs.writeFileSync(path.join(dir, 'title.txt'), 'テスト\n');
  const child = spawn(process.execPath, [path.join(APP, 'server.js'), '--dir', dir, '--session', 'test-session', '--cwd', ROOT, '--port', '0', '--no-open'], {
    env: Object.assign({}, process.env, { HOME: home, UNDERSTAND_CLAUDE_BIN: '/nonexistent' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('サーバーが起動しませんでした')), 8000);
    child.stdout.on('data', (d) => {
      const m = String(d).match(/http:\/\/127\.0\.0\.1:(\d+)\/\?t=([0-9a-f]+)/);
      if (m) { clearTimeout(timer); resolve({ base: `http://127.0.0.1:${m[1]}`, token: m[2], stop: () => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); } }); }
    });
    child.on('error', reject);
  });
}

function homeWith(url) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'understand-home-'));
  if (url != null) {
    fs.mkdirSync(path.join(home, '.understand-mode'));
    fs.writeFileSync(path.join(home, '.understand-mode', 'artitail-url'), url + '\nこの行は読まない\n');
  }
  return home;
}

(async () => {
  console.log('送り先の URL');
  ok('https の URL はそのまま（末尾の / は落とす）', artitail.checkBase(' https://artitail.example.ts.net/ ') === 'https://artitail.example.ts.net');
  ok('http://localhost:8080 も使える', artitail.checkBase('http://localhost:8080') === 'http://localhost:8080');
  for (const bad of ['', 'artitail.example.ts.net', 'file:///etc/passwd', 'javascript:alert(1)', 'https://a b', 'https://a\n-K/x', 'https://a\tb', 'https://a/?x=1', 'https://a/#x', 'https://']) {
    ok(`断る: ${JSON.stringify(bad)}`, artitail.checkBase(bad) === null);
  }
  const home = homeWith('https://artitail.example.ts.net');
  ok('~/.understand-mode/artitail-url の1行目を読む', artitail.baseUrl(home) === 'https://artitail.example.ts.net', String(artitail.baseUrl(home)));
  ok('ファイルがなければ null', artitail.baseUrl(homeWith(null)) === null);
  ok('相対の HOME では読まない', artitail.baseUrl('relative/home') === null);

  console.log('\n送る');
  const fake = await fakeArtitail(stored('0123456789ab'));
  process.env.HTTP_PROXY = process.env.http_proxy = process.env.HTTPS_PROXY = 'http://127.0.0.1:9'; // 通るなら届かない
  const html = '<!doctype html><p>付箋とSQLの結果</p>';
  let r = await artitail.send(html, '@/etc/passwd', fake.base);
  ok('送れて、送り先のリンクが返る', r.ok && r.viewUrl === fake.base + '/#0123456789ab', JSON.stringify(r));
  const first = fake.got[0];
  ok('POST /api/artifacts に届く（プロキシを通らない）', first && first.method === 'POST' && first.url === '/api/artifacts', JSON.stringify(first && first.url));
  const p = first ? parts(first) : {};
  ok('title は値のまま（@ で始まってもファイルとして読まない）', p.title && p.title.value === '@/etc/passwd' && !p.title.filename, JSON.stringify(p.title));
  ok('tags=understand', p.tags && p.tags.value === 'understand', JSON.stringify(p.tags));
  ok('ファイルは index.html（text/html）で中身もそのまま', p.file && p.file.filename === 'index.html' && p.file.type === 'text/html' && p.file.value === html, JSON.stringify(p.file));
  ok('初回は id を送らない', !p.id);
  ok('Origin は送り先のオリジン', first.headers.origin === fake.base, first.headers.origin);
  ok('Sec-Fetch-Site は付けない（ArtiTail が cross-site として断るので）', !first.headers['sec-fetch-site']);
  r = await artitail.send(html, 'もう一度', fake.base);
  const second = parts(fake.got[1]);
  ok('送り直しは前回の新しい版にする（id を送る）', r.ok && second.id && second.id.value === '0123456789ab', JSON.stringify(second.id));
  fake.close();
  delete process.env.HTTP_PROXY; delete process.env.http_proxy; delete process.env.HTTPS_PROXY;

  // ArtiTail で消されていたら、新しい成果物として送り直す
  const gone = await fakeArtitail((req, n, base) => (n === 1 ? { status: 404, body: 'not found\n' } : stored('ffffffffffff')(req, n, base)));
  r = await artitail.send(html, 't', gone.base);
  ok('消されていたら id なしで送り直す', r.ok && gone.got.length === 2 && parts(gone.got[0]).id && !parts(gone.got[1]).id, JSON.stringify(r));
  gone.close();

  const other = await fakeArtitail(() => ({ body: JSON.stringify({ artifact: { id: 'abcdefabcdef', version: 1 }, view_url: 'https://evil.example/#x' }) }));
  r = await artitail.send(html, 't', other.base);
  ok('送り先以外のリンクは見せない', !r.ok && !JSON.stringify(r).includes('evil'), JSON.stringify(r));
  other.close();

  const refused = await fakeArtitail(() => ({ status: 400, headers: { 'Content-Type': 'text/plain' }, body: 'open /Users/someone/Library/Application Support/artitail/data/x: permission denied ' + 'x'.repeat(400) }));
  r = await artitail.send(html, 't', refused.base);
  ok('断られたら状態コードと理由', !r.ok && r.error.includes('（400）'), JSON.stringify(r));
  ok('理由は200字まで', r.error.split('：').slice(1).join('：').length <= 200, String(r.error.length));
  ok('手元のパスは出さない', !r.error.includes('/Users/') && !r.error.includes('Library'), r.error);
  refused.close();

  const target = await fakeArtitail(stored('0123456789ab'));
  const redirect = await fakeArtitail(() => ({ status: 307, headers: { Location: target.base + '/api/artifacts' }, body: '' }));
  r = await artitail.send(html, 't', redirect.base);
  ok('リダイレクトは追わない（本文を別の場所に送り直さない）', !r.ok && target.got.length === 0, JSON.stringify(r));
  redirect.close(); target.close();

  r = await artitail.send(html, 't', 'http://127.0.0.1:9');
  ok('届かなければ、短い理由だけ', !r.ok && /届きません/.test(r.error) && !r.error.includes('127.0.0.1'), JSON.stringify(r));

  process.env.NODE_USE_ENV_PROXY = '1';
  r = await artitail.send(html, 't', 'http://127.0.0.1:9');
  ok('NODE_USE_ENV_PROXY のときは送らない', !r.ok && /プロキシ/.test(r.error), JSON.stringify(r));
  delete process.env.NODE_USE_ENV_PROXY;

  console.log('\nサーバーの /api/artitail');
  const fake2 = await fakeArtitail(stored('aaaaaaaaaaaa'));
  let s = await startServer(homeWith(fake2.base));
  let init = await fetch(s.base + '/api/init', { headers: { 'X-Understand-Token': s.token } }).then((x) => x.json());
  ok('設定があればボタンを出す', init.artitail === true, JSON.stringify(init.artitail));
  const call = (token, body) => fetch(s.base + '/api/artitail', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Understand-Token': token }, body: JSON.stringify(body) })
    .then((x) => x.json().then((j) => Object.assign({ status: x.status }, j)));
  r = await call('wrong', { html, title: 'x' });
  ok('合言葉がなければ断る', r.status === 403 && fake2.got.length === 0, JSON.stringify(r));
  r = await call(s.token, { html, title: 'ボードの題名' });
  ok('合言葉があれば送れる', r.ok && r.viewUrl === fake2.base + '/#aaaaaaaaaaaa' && parts(fake2.got[0]).title.value === 'ボードの題名', JSON.stringify(r));
  s.stop(); fake2.close();

  s = await startServer(homeWith(null));
  init = await fetch(s.base + '/api/init', { headers: { 'X-Understand-Token': s.token } }).then((x) => x.json());
  ok('設定がなければボタンを出さない', init.artitail === false, JSON.stringify(init.artitail));
  r = await fetch(s.base + '/api/artitail', { method: 'POST', headers: { 'X-Understand-Token': s.token }, body: JSON.stringify({ html }) }).then((x) => x.json());
  ok('設定がなければ送らない', !r.ok, JSON.stringify(r));
  s.stop();

  if (REAL) {
    console.log(`\n本物の ArtiTail（${REAL}）`);
    s = await startServer(homeWith(REAL));
    r = await fetch(s.base + '/api/artitail', { method: 'POST', headers: { 'X-Understand-Token': s.token }, body: JSON.stringify({ html, title: 'understand-mode のテスト' }) }).then((x) => x.json());
    ok('ArtiTail が受け付ける（csrfGuard を通る）', r.ok && r.viewUrl.startsWith(REAL.replace(/\/+$/, '') + '/#'), JSON.stringify(r));
    s.stop();
  }

  console.log(failed ? `\n${failed}件 失敗しました\n` : '\nすべて通りました\n');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
