// 書き出したボードを ArtiTail（tailnet 上の成果物置き場）に送る。
// ~/.understand-mode/artitail-url があるときだけ使う（1行目に https://artitail.<tailnet>.ts.net のような送り先）。
// 依存パッケージなし（Node 18+ の fetch / FormData / Blob）

'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const TIMEOUT_MS = 30000;
// 同じボードを送り直したら、新しい成果物ではなく前回の新しい版にする（このサーバーが動いているあいだだけ覚える）
let lastId = null;

// 送り先の URL。http(s) だけ、空白・制御文字・? と # なし。無ければ null（ボタンも出さない）
function checkBase(s) {
  const base = String(s || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s\x00-\x1f\x7f?#]+$/.test(base)) return null;
  try { new URL(base); } catch (_) { return null; }
  return base;
}

function baseUrl(home = os.homedir()) {
  // 相対の HOME だと、サーバーを起動したフォルダのファイルを読んでしまう
  if (!home || !path.isAbsolute(home)) return null;
  try {
    return checkBase(fs.readFileSync(path.join(home, '.understand-mode', 'artitail-url'), 'utf8').split('\n')[0]);
  } catch (_) {
    return null;
  }
}

// Node の fetch がプロキシを通るのは、NODE_USE_ENV_PROXY か --use-env-proxy のときだけ。
// ボードの中身（コード・会話・クエリの結果）は ArtiTail にだけ渡したいので、そのときは送らない
function viaProxy() {
  const v = process.env.NODE_USE_ENV_PROXY;
  const flags = process.execArgv.concat((process.env.NODE_OPTIONS || '').split(/\s+/));
  return (!!v && v !== '0') || flags.includes('--use-env-proxy');
}

// 画面に出す理由。制御文字を落とし、手元のパスは伏せて、200字まで
function reason(text) {
  return String(text || '')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/(^|[\s'"(=])(?:~|[A-Za-z]:)?[\\/][^\s'")]*[\\/][^\s'")]*/g, '$1…')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

async function send(html, title, base = baseUrl()) {
  if (!base) return { ok: false, error: 'ArtiTail の送り先が設定されていません。' };
  if (viaProxy()) return { ok: false, error: 'プロキシ経由（NODE_USE_ENV_PROXY）では送りません。' };
  if (typeof html !== 'string' || !html) return { ok: false, error: '送るページがありません。' };

  const post = async (id) => {
    // 文字はすべて普通のフォームの値として送る（値からファイルを読むことはない）
    const form = new FormData();
    form.append('title', String(title || '').trim().slice(0, 200) || 'understand-mode');
    form.append('tags', 'understand');
    if (id) form.append('id', id);
    form.append('file', new Blob([html], { type: 'text/html' }), 'index.html');
    // ArtiTail は、別のオリジンを名乗る書き込みを断る。送り先自身のオリジンを名乗る
    // リダイレクトは追わない（本文が別の場所へ送り直されないように）
    const r = await fetch(base + '/api/artifacts', {
      method: 'POST', body: form, headers: { Origin: new URL(base).origin },
      redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: r.status, body: await r.text() };
  };

  let out;
  try {
    out = await post(lastId);
    // ArtiTail で消されていたら、新しい成果物として送り直す（ArtiTail 自身の「not found」のときだけ）
    if (lastId && out.status === 404 && out.body.trim() === 'not found') { lastId = null; out = await post(null); }
  } catch (e) {
    return { ok: false, error: e && e.name === 'TimeoutError' ? 'ArtiTail が30秒以内に答えませんでした。' : 'ArtiTail に届きません（Tailscale はつながっていますか？）' };
  }
  if (out.status < 200 || out.status >= 300) return { ok: false, error: `ArtiTail が受け付けませんでした（${out.status}）：${reason(out.body)}` };

  let j = null;
  try { j = JSON.parse(out.body); } catch (_) {}
  const view = j && typeof j.view_url === 'string' ? j.view_url : '';
  // 返ってきたリンクは、設定した送り先のものだけを見せる
  if (!view.startsWith(base + '/')) return { ok: false, error: 'ArtiTail の答えが読めませんでした。' };
  const id = j.artifact && j.artifact.id;
  if (typeof id === 'string' && /^[0-9a-f]{12}$/.test(id)) lastId = id;
  return { ok: true, viewUrl: view, version: j.artifact && j.artifact.version };
}

module.exports = { baseUrl, checkBase, send };
