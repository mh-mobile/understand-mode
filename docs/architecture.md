# しくみ

## 全体の流れ

```mermaid
sequenceDiagram
    participant U as ユーザー
    participant M as メインのClaude（Claude Code）
    participant S as server.js（localhost）
    participant B as ブラウザ（app.js）
    participant F as 分身のClaude（claude -p）

    U->>M: /understand [依頼文 | ファイル | diff]
    M->>M: SKILL.md の手順で <DIR>/main.md を作る
    M->>S: nohup node server.js --dir --session --cwd &
    S->>B: ブラウザを開く
    M-->>U: URLを伝えてターンを終える
    U->>B: 文を選んで付箋を作る
    B->>S: POST /api/ask
    S->>F: claude -p --resume <親> --fork-session
    F-->>S: 回答（JSON）
    S-->>B: 回答を付箋に表示
    U->>B: 理解を終える → 返す文を送る
    B->>S: POST /api/return
    S->>S: return.md を書き、分岐セッションを削除して終了
    U->>M: 「終わった」
    M->>M: return.md を読んで本筋を直す（または押し返す）→ <DIR> を削除
```

## ファイル

| パス | 役割 |
| --- | --- |
| `skill/understand/SKILL.md` | Claude Code のスキル本体。起動・図のモード（`-1`/`-2`）・「終わった」後の手順。`${CLAUDE_SKILL_DIR}` と `${CLAUDE_SESSION_ID}` を使う |
| `skill/understand/pr-guide.md` | 依頼文がPR・ブランチのときの、説明文書の作り方 |
| `skill/understand/app/server.js` | ローカルサーバー。依存パッケージなし（Node 18+ 標準のみ）。設定ファイルを持たない |
| `skill/understand/app/artitail.js` | 書き出したボードを ArtiTail に送る（`~/.understand-mode/artitail-url` があるときだけ）。Node の fetch / FormData で `POST <送り先>/api/artifacts` |
| `skill/understand/app/public/` | 画面（素の JS。ビルドなし）。`favicon.svg` は方眼の上の虫めがね（紙・方眼・付箋の黄とインクの紺で、アプリと同じ色）。見た目は方眼ノート風 |
| `skill/understand/app/public/vendor/` | marked 12.0.2 / DOMPurify 3.4.17 / mermaid 12.3.0 / vega 6.4.0 / vega-lite 6.5.0 / vega-embed 7.3.0（オフラインで動くよう同梱。ライセンス同梱） |
| `dev/` | 開発用（モック、e2e、SQL実行のテスト、サンプルPR作成、スキルのリンク）。デモの題材は作り話です |

## 作業フォルダ `<DIR>`

`mktemp -d` で作る使い捨てのフォルダ。

| ファイル | 書く人 | 中身 |
| --- | --- | --- |
| `main.md` | メインのClaude | 本筋（Markdown） |
| `title.txt` | メインのClaude | 短い題名 |
| `stickies.json` | メインのClaude | `-o` のとき置く「全体像」の付箋（`[{title, text}]`）。無ければ付箋なしで開く |
| `url.txt` / `server.pid` / `server.log` | server.js | 起動情報 |
| `return.md` | server.js | メインに返す文（「理解を終える」で作られる） |

## サーバーのAPI（`server.js`）

| API | 内容 |
| --- | --- |
| （全API共通） | 起動ごとに作る合言葉を照合する。`Host` と `Origin` も見て、別のページ・別のプロセスからの操作を断る（`denyReason()`）。合言葉はURLの `?t=` でブラウザに渡し、画面は `X-Understand-Token` ヘッダで返す |
| `GET /api/init` | `main.md`・題名・プロジェクト名・セッションの有無・`stickies.json`（最大5件。`text` が文字列のものだけ）・ArtiTail の送り先があるか（`artitail`） |
| `POST /api/ask` | 付箋の質問。初回は `{action, anchor, question, sessionId(親), continueSession:false}` で親から**分岐**。続きは `{followUp, sessionId(この付箋), continueSession:true}` で同じセッションに積む |
| `POST /api/runsql` | SQLの実行。参照だけのSQLか検査し、「いつものやり方で実行して」と頼む。**どの道具を使うかは指定しない**（`--allowedTools` を渡さないので、その人が普段 Claude Code に与えている許可がそのまま使われる）。` ```json {columns, rows}` と ` ```vega-lite`（data は書かせない）を返させる |
| `POST /api/draft` | 返す文の下書き。分岐せず、メモだけを渡して軽いモデル（既定 sonnet）で作る |
| `POST /api/artitail` | `{html, title}` を ArtiTail に送り、`{ok, viewUrl}` を返す。送るのは `artitail.js`（下の「ArtiTail に送る」） |
| `POST /api/return` | `return.md` を書き、このサーバーが作った分岐セッションの `.jsonl` を削除して終了 |

### セッションの木

- 本筋から作った付箋：メインのセッションから分岐
- 付箋の続きの質問：その付箋のセッションに追加
- 子付箋：親の付箋のセッションから分岐（親の寄り道の文脈を引き継ぐ）
- 終了時、`createdSessions` に記録した ID の `~/.claude/projects/<cwdのスラッグ>/<id>.jsonl` を削除する（残す手段は用意しない）

### Claude 呼び出しの安全策

- 分身は `--effort low` で動かす（`FORK_EFFORT`）。モデルはメインのまま。深く考えるのはメインの仕事で、寄り道は軽く回す。レビュー付箋の切れ味は落ちるので、戻したくなったらここを変える。
- 質問時は `askDisallowedTools`（Edit / Write / NotebookEdit / Bash）を禁止。編集と、承認前のSQL実行を防ぐ。
- SQL実行時は `Edit` / `Write` / `NotebookEdit` だけ禁止し、許可は足さない。何で実行するかはその人の環境に委ねる。
- SQLは `readOnlyError()` で検査し、`select`／`with` で始まる1文だけを通す。書き込みや複数文は、Claudeを呼ぶ前に弾く。
- **アプリは接続先も道具も知らない。** 分身はメインの文脈を引き継いでいるので、この環境でのデータの取り方はすでに知っている。アプリが指定すると、その知識を上書きして邪魔になる。
- 承認を挟むかどうかは、メインのセッションの `permissionMode` に合わせる（`permissionModeOf()`）。このフォークでは `AUTO_RUN = false` にしていて、`bypassPermissions` でも SQL は毎回承認してから実行する（本家は聞き返さずに実行する）。分身に渡す権限モードは本家と同じ。
- 分身（質問・SQL実行・下書きのすべて）は、メインと同じ `--permission-mode` で動かす。メインで `--add-dir` していたディレクトリも、セッション記録の `additionalWorkingDirectories` から拾って `--add-dir` で渡す（`addedDirsOf()`）。`-p` は確認を出せないので、合わせないと作業フォルダ外の読み取りなどが黙って断られる。
- ただし `--disallowedTools` は `--permission-mode bypassPermissions` より強い（実機で確認済み）。承認前にファイル編集とコマンド実行をさせない約束は、このモードでも守られる。
- `SYSTEM_APPEND` では「コマンドの実行は、ユーザーが承認したSQLのときだけ」と書いている。ここを「実行しないでください」と書くと、承認後も分身が従ってしまい実行されない（実機で踏んだ）。
- `-p` モードでは、許可が必要なツールはそもそも拒否される。
- 分身への指示は `SYSTEM_APPEND`（`--append-system-prompt`）。答え方・図・SQL書式・コード抜粋の書式・「本筋への影響：」の書き方を決めている。
- 各アクションの指示文は `ACTION_PROMPTS`（question / detail / term / diagram / data / review）。

### 書き出し・ArtiTail に送る

- 書き出しは画面だけで作る（`snapshotHtml`）。`#world` を写し、図とグラフは描き終えた SVG のまま入れる。スクリプトもライブラリも入れず、`<meta>` の CSP で外のものを読ませない（`default-src 'none'`）。
  - たたんだ付箋は一度開いて描き直し、図とグラフを描き終えてから写す。終わったら元のたたみ方に戻す。
  - メモは `textarea` の `value` にあって HTML に写らないので、`div` に置き換える。入力欄・ボタン・つまみは消す。
  - ボードの幅（付箋の右端＋余白）より狭い画面では、本筋の下に付箋を1列に並べ、線を消す（`@media (max-width: <ボードの幅>px)`）。ArtiTail の右側の枠（約1035px）や iPhone はこちらになる。
  - Claudeが答えている途中は「書き出す」「ArtiTail に送る」「書き出してから閉じる」を押せない（`refreshExport`）。
- ArtiTail に送るのは `artitail.js`。画面が作った HTML を `/api/artitail` で受け取り、`POST <送り先>/api/artifacts`（`title`・`tags=understand`・`index.html`）にする。
  - 送り先は `~/.understand-mode/artitail-url` の1行目。http(s) だけで、空白・制御文字・`?`・`#` は断る。`HOME` が相対なら読まない。
  - 文字はすべて普通のフォームの値で送る（値からファイルを読まない）。`Origin` は送り先のオリジンを名乗る（ArtiTail は別のオリジンの書き込みを断る）。リダイレクトは追わない。30秒で諦める。
  - Node の fetch は環境変数のプロキシを使わない。`NODE_USE_ENV_PROXY`（または `--use-env-proxy`）のときだけ使うので、そのときは送らない。
  - 返ってきた `view_url` が送り先で始まるときだけ見せる。断られたときの理由は200字まで、手元のパスは伏せる。
  - 送ったIDはサーバーが動いているあいだだけ覚え、送り直しは新しい版にする（ArtiTail で消されていたら新しく作る）。

## 見た目（方眼ノート風）

- 背景はクリーム色の紙に方眼（24px の細い線＋120px の太い線）。本筋のカードは左に赤い margin rule を引く。
- 読む文章の書体は `--serif` **1行で全体が切り替わる**（本筋・付箋のタイトルと回答・メモ）。UI の文字は `--font`。
  現在は トッパン文久ゴシック。試した候補は ヒラギノ丸ゴ ProN / Klee / 游教科書体 / 筑紫A・B丸ゴシック。
  **どれも macOS 同梱のものだけを使う**（フォントを同梱するとリポジトリが重く、ライセンスも面倒なため）。
- 付箋の地色は淡く、蛍光ペン（`mark.anc`）は紙の上で見える濃さ。**別の変数に分けてある**（`--yellow` と `--yellow-mark` など）。
  付箋の色をそのままマーカーに使うと、淡くした途端に本筋の線が見えなくなる。
- 付箋の上辺にはマスキングテープ（`.st-tape`）。線（`#wires`）は破線。
- **影響ありで変わるのはチップの色だけ**。地色・テープ・線は種類の色のまま、チップの文字も種類の名前のまま。
  以前は地色もテープも線も朱色にしていたが、それだと何の付箋だったか分からなくなる。種類と状態は別の軸として見せる。
- 線は出どころと付箋の中心を比べ、**近いほうの辺どうしをつなぐ**。付箋を左に動かせば本筋の左辺から出る。
  固定にすると、左に置いたとき線が本筋をまたいで反対側まで走る。
- 付箋の見出しは2段。1段目に種別とボタン、2段目にタイトルを全幅で置く（`order` で入れ替え）。
  1段に詰めるとボタンに幅を取られ、タイトルが細い列に折り返して四角い塊になる。

## 画面（`app.js`）

### 状態

```js
S = { stickies: {id: Sticky}, order: [id], pan: {x, y}, zoom, seq, focus, seeded }
Sticky = {
  id, type,            // question | detail | term | diagram | data | review | memo | overview
  parent,              // 'main' | 親の付箋ID | null（メモ付箋）
  title, anchorText, anchorY, code, lines,   // 選んだ文と位置、コードなら行番号
  x, y, w, h, folded, impact,   // w/h はつまみで変えたとき。h があれば本文を固定高＋スクロールにする
  sessionId,           // この付箋の分岐セッション
  messages: [{role: 'user'|'assistant'|'error', text, kind?: 'result', at?, sql?, ranSql?: []}],
  memo, busy
}
```

- `sessionStorage` に保存（タブを閉じたら消える＝ログは残さない方針）。
- `overview` は `-o` で最初から貼ってある付箋。**分身は呼ばない**（本筋を書いたメインのClaudeが `stickies.json` に書いたものをそのまま出す）。
  貼るのは一度だけで、`S.seeded` で覚える。枚数で見ると、消した付箋がリロードで戻ってくる。
  本筋の一部を選んで作る種類ではないので、選択メニューには出さず `anchorText` も持たない。続けて質問したときの【対象】は、付箋に書いたまとめそのもの（`anchorFor`）。

### 描画のきまり

- 本筋・付箋の回答は `marked` → `DOMPurify` で描画し、コードブロックを言語で振り分ける。
  - `mermaid` → 図、`sql` → 承認ボタン付きの箱、`json` の `{columns, rows}` → 結果の表、`vega-lite` → 直前の結果を `data.values` に差し込んでグラフ（点をクリックすると子付箋）
- コードブロックの見出し行「`~~~~python path/to/file.py:12`」は、`marked` の renderer で `data-file` / `data-start` にして、**ファイル名と実際の行番号**を表示する。`diff` は追加・削除行に色を付け、`@@` 見出しがあれば変更後の行番号を振る。
- 本筋のコードは常に行番号付き。選択すると「`file.py 12〜19行目`」を質問に添える。
- 付箋の出どころの文には `mark.anc` を付け、そこから付箋へ線（SVG の曲線）を引く。描き直すたびに `rehighlight` で付け直す。
- `focusSticky` は対象とその祖先を開くだけ。以前は他を全部たたんでいたが、付箋を動かしただけで畳まれて驚くのでやめた。まとめてたたむのは「すべてたたむ」。

## 同梱ライブラリの更新

オフラインで動かすために `vendor/` へ固定版を置いている。そのぶん脆弱性の修正が自動では入らないので、ときどき確かめる。

```bash
mkdir /tmp/va && cd /tmp/va
npm init -y && npm i dompurify marked mermaid vega vega-lite vega-embed
npm audit                      # 0 件になる組み合わせを探す
```

見つかったら配布ファイルとライセンスを写して、`npm run mock` と `npm run test:e2e` で図とグラフが描けることを確かめる。

| ライブラリ | 写すファイル |
| --- | --- |
| dompurify | `dist/purify.min.js` |
| marked | `marked.min.js` |
| mermaid | `dist/mermaid.min.js` |
| vega / vega-lite / vega-embed | `build/<名前>.min.js` |

vega-lite のメジャーを上げたら、`app.js` の `$schema` の既定値（`.../vega-lite/v6.json`）も合わせること。

## 開発の回し方

| やりたいこと | コマンド |
| --- | --- |
| 費用をかけずにUIを触る | `npm run mock`（偽の claude で起動。`NO_OPEN=1` でブラウザを開かない） |
| 一通りの操作を自動で確認 | 別の端末で `npm run mock` を動かしたまま `npm i && npm run test:e2e` |
| 本筋の図とグラフを確認 | `npm run mock -- 4502 dev/fixtures/sample-figures.md` を動かしたまま `npm run test:figures` |
| 全体像の付箋を確認 | `npm run mock -- 4503 dev/fixtures/sample-main.md dev/fixtures/sample-stickies.json` を動かしたまま `npm run test:overview` |
| SQL実行まわりを確認 | `npm run test:sql`（Claudeもデータベースも使わない。道具を指定していないこと、承認前は実行させないこと、参照以外のSQLを弾くことを見る） |
| 書き出しを確認 | `npm run mock -- 4504 dev/fixtures/sample-main.md` を動かしたまま `npm run test:export`（ArtiTail も見るなら、先に `~/.understand-mode/artitail-url` を置いてから mock を起動） |
| ArtiTail に送るところを確認 | `npm run test:artitail`（手元の小さなサーバーに送る。`-- http://localhost:8080` を足すと、`artitail -dev` にも送る） |
| 本物の Claude Code で試す | `npm run link` で `~/.claude/skills/understand` にリンクし、Claude Code を開き直す |
| PRモードを試す | `npm run pr-demo` でサンプルリポジトリを作り、そこで `/understand このPRを理解したい` |

偽の claude（`dev/mock-claude.js`）は、指示文に含まれる言葉（「図で説明」「データで確かめたい」「実行を承認しました」など）で決まった応答を返す。指示文を変えたら、ここも合わせる。
