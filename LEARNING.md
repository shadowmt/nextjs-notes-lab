# LEARNING.md — Next.js 16 / Prisma ORM 8 実測ナレッジ

`nextjs-notes-lab` の Phase 2〜7 で、実際のスレッドビルド・テスト・実行によって確認した挙動のみを記録しています。推測・一般論は含みません。

---

## 0. 用語解説

本ドキュメント本文中で説明なく使っている用語の定義。一般的な教科書解説ではなく、本リポジトリのコードと実挙動に紐づいた意味で定義する。実体列の見出し番号またはファイルパスに詳細がある。

| 用語 | このリポジトリでの意味 | 実体 |
| --- | --- | --- |
| Partial Prerender（PPR） | `page.tsx` は静的シェルとしてビルド時にレンダリングし、DB 依存のセクションだけリクエスト時まで遅延させて仕上げるレンダリング構成。ビルド出力に `/ ... Partial Prerender` と出れば設計通り | 2.1 |
| 動的ホール | 静的シェルの中でリクエスト時にレンダリングされる `<Suspense>` セクション。DB の解決が進まないとその部分がスケルトンのまま固まる（6.1 の症状） | 2.1 / 6.1 |
| hydration | サーバーが送出した HTML をブラウザ側でそのまま使い、React がイベント付けを行う工程。サーバーとクライアントの木が食い違うと警告が出る。dev 環境の警告は拡張機能由来の誤検知があり得る（実測） | 6.2 |
| AsyncIterable | `.all()` の戻り値。配列ではなく同期展開（`[...iterable]`）はできず、`await` または `for await` が必要 | 1.2 |
| storageHash | `contract.json` のハッシュ値。`migrations/snapshots/<storageHash>/` のスナップショットと `refs/db.json` の適用状態がこれで紐づく | 1.1 |
| drift（drifted） | `npx prisma db verify` が出る判定。スキーマ契約と DB 実体がずれている状態。初回適用後は `clean` を確認 | 1.1 |
| cacheComponents | `next.config.ts` のオプション（本リポジトリは `true`）。有効時、`export const dynamic = 'force-dynamic'` はビルドエラーになり、キャッシュ制御がコンポーネント境界の設計に置き換わる | 2.1 / `next.config.ts` |
| Server Actions | `src/app/actions/` 配下に `'use server'` で宣言する関数。ブラウザのフォーム送信等から直接呼ばれ、DB を更新して `revalidatePath('/')` で反映する。HTTP API は設計しない | 2.2 |
| `ActionResult<T>` | Server Actions が throw の代わりに成功・失敗を運ぶ共通結果型。`{ ok: true, data }` / `{ ok: false, error }` の判別共用体 | 3 / `src/app/actions/noteActions.ts:10-12` |
| HS256 署名 JWT | セッション Cookie に入れる署名付き JWT。`AUTH_SECRET` の鍵で HS256 署名（`exp` 7日）し、検証時もアルゴリズムを HS256 に固定 | 7 / `src/lib/session.ts:31-36,70-71` |
| httpOnly / sameSite | Cookie の属性。`httpOnly: true` はブラウザの JavaScript から読ませない。`sameSite: 'lax'` はサイト横断リクエスト時の送信を制限する | 7 / `src/lib/session.ts:40-41` |
| lost update | 並行した更新同士が上書きし合う状態。本リポジトリの更新系 Action は `first()` → `update()` の読み直し・書き込み 2 段で、`update` 時に上書き防止条件は付けていない。`togglePinNoteAction` は `isPinned` を読んで反転値を書く形そのもの | `src/app/actions/noteActions.ts:148-152` |
| IDOR | 直接オブジェクト参照の脆弱性。リクエストの ID を改ざんして他人のデータに触る攻撃。`where` を `id` だけでなく `{ id, authorId }` 複合条件にすることで防止 | 7 / `src/app/actions/noteActions.ts:116` |

---

## 1. Prisma ORM 8（contract ベース運用）

### 1.1 生成とマイグレーションのフロー（Prisma 7 以前との最大の違い）

| 操作 | Prisma 8 のコマンド | 実測結果 |
| --- | --- | --- |
| 型・クライアント生成 | `npx prisma contract emit` | `src/prisma/contract.d.ts` / `contract.json` が生成される（`prisma generate` は不使用） |
| マイグレーション計画 | `npx prisma migration plan --name init_notes` | `migrations/app/<UTCタイムスタンプ>_<name>/`（`migration.json` / `ops.json` / `migration.ts`）と `migrations/snapshots/<storageHash>/`、`migrations/app/refs/db.json` が生成 |
| 適用 | `npx prisma db migrate` | `refs/db.json` が自動進行し、`contract.json` のハッシュ（storageHash）と紐づく |
| 検証 | `npx prisma db verify` | スキーマと DB の実体の drifted 判定。初回適用後 `clean` を確認 |

- `contract.prisma` の先頭ディレクティブ（`// use prisma-8`）を消すと別モードで解釈されるため維持必須。
- スナップショット（`snapshots/<storageHash>/`）は「そのマイグレーション時点の契約」の不変履歴。**生成物ごとコミットする**のが前提の設計。
- 生成型（`contract.d.ts`）は ESLint に引っかかる（約 600 行の生成コード）。`eslint.config.mjs` で生成物とベンダディレクトリを ignore にする必要がある。

### 1.2 クエリ API で実際にハマった点

- **bool フィールドはソート不可（型レベルで拒否）**
  `orderBy((n) => n.isPinned.desc())` は型エラー。`orderByField` が受け付ける `OrderableFieldNames` から Boolean 型フィールドが除外されているため、実行前に TypeScript が弾く（実行時エラーではなく**ビルド失敗**として表面化する親切な仕様）。
  → 回避策：DB 側は `updatedAt.desc()` のみで並び、ピン留め優先は取得後の JS 安定ソート（V8 の `Array#sort` は安定）で実現。
  ```ts
  const notes = [...(await fetched.all())].sort(
    (a, b) => Number(b.isPinned) - Number(a.isPinned),
  );
  ```
- **`.all()` は AsyncIterable**。同期的な配列ではないため、`[...iterable]` では展開できず `await` または `for await` が必要。
- リレーション取得は `.include('tag')`。生成される型に `tag: { id; name; createdAt } | null` が構造的に現れ、UI 用の `NoteView` インターフェースへ型注釈なしで代入できた（幅狭変換がそのまま成立）。
- 日時まわりは `temporal.UpdatedAt` が更新時に自動設定。`createdAt` は `@default(now()) @onCreate(now())` で作成時のみ。アプリ側で手動代入する必要はゼロ（スモークテストで実測）。
- Server Action からの参照はモデルアクセサ `db.orm.public.<Model>`。`db` は `globalThis` 経由のシングルトン（`src/lib/prisma.ts`）から import させる。Next.js のホットリロードでコネクションが枯渇しないこと確認済み。

### 1.3 一意制約違反は SQLSTATE `23505` で判定する（`P2002` は存在しない）

- メール重複の検出は事前 SELECT をせず、`User.create` の失敗（一意制約違反）に基づいて行う（事前 SELECT は応答と応答時間に分岐差を作り、アカウントの存在列挙を許すため。`src/app/actions/authActions.ts`）。その判定がコード内で必要になったが、**Prisma 8 には 7 以前の `P2002` に相当するエラーコード（dotted code）が存在しない**。実測でもエラーオブジェクトに `code` は無く、載るのは SQL 標準の `sqlState` と制約名 `constraint` だけだった。
- 判定は `src/lib/dbError.ts` の `isUniqueViolation()` に集約する。型判定は `instanceof` は使わず、`@prisma/orm-family-sql/errors` 提供の静的型述語を使う。
- 定数 `UNIQUE_VIOLATION_SQLSTATE` は `'23505'`。ドライバのターゲット固有コード（PostgreSQL の `23505`、SQLite の `SQLITE_CONSTRAINT_UNIQUE` / `PRIMARYKEY`）をライブラリがこの値に正規化して `sqlState` に載せる仕様なので（`@prisma/orm-family-sql` の `errors.d.mts` の定数コメント）、判定文は DB ターゲット非依存で書ける。

```ts
import { SqlQueryError, UNIQUE_VIOLATION_SQLSTATE } from '@prisma/orm-family-sql/errors';

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (!SqlQueryError.is(error)) {
    return false;
  }
  if (error.sqlState !== UNIQUE_VIOLATION_SQLSTATE) {
    return false;
  }
  return constraint === undefined || error.constraint === constraint;
}
```

- 呼び出し側は制約名まで固定して `isUniqueViolation(error, 'User_email_key')`（`src/app/actions/authActions.ts`）。`23503`（外部キー）など別制約の違反は重複として扱わず汎用失敗に回すことをテストで固定している。テストにはモックや素の `Error` ではなく `new SqlQueryError(message, { sqlState: '23505', constraint: 'User_email_key' })` で本物の違反を組み立て、`User.create` の reject に差し込む（PR-1 スパイクで new + options 注入が有効と確認済み、`src/app/actions/__tests__/authActions.test.ts`）。

---

## 2. Next.js 16（App Router / cacheComponents / Partial Prerender）

### 2.1 `cacheComponents: true` と `force-dynamic` は併用不可

- `export const dynamic = 'force-dynamic'` を置くと **ビルドエラー**になる（キャッシュ制御はコンポーネント境界で行う設計に置き換わっている）。
- 動的データの取り扱いは「静的シェル + 動的ホール」の Partial Prerender（PPR）で行う：
  1. `page.tsx` 自体は静的（ビルド時にレンダリング）。
  2. DB アクセスのあるセクションを非同期関数コンポーネントにし、`await connection()`（`next/server`）で「リクエスト時までレンダリングを遅延」させる。
  3. それを `<Suspense fallback={...}>` で包む。
- `npm run build` の出力に `/ ... Partial Prerender` と出れば設計通り。`loading.tsx` はルート全体のフォールバックとして機能しつつ、`import Loading from './loading'` で Suspense の fallback に再利用できる（スケルトンの一元管理に有効）。

### 2.2 Server / Client の責務分離（Phase 4 で確立した形）

- `page.tsx`：`connection()` + Prisma 取得 + `<Suspense>` 配置のみ。**Server Actions のバインディング関数（旧 `handleTogglePin` 等）は不要になり削除**。
- 末端 Client Components（`src/components/` の 3 ファイルのみ `'use client'`）：
  - **送信フォーム（NoteForm）**：`useActionState(async (prev, formData) => ..., initial)`。第 3 戻り値 `isPending` でボタンを disable、成功時に `formRef.current?.reset()`。エラーは `fieldErrors[name]?.[0]` をフィールド直下に赤字表示。
  - **絞り込み（NoteList）**：`useMemo` でタイトル/本文の部分一致（小文字化）+ タグ ID 抽出。ローカル状態のみで API 往復なし。
  - **インライン編集（NoteItem）**：`useTransition` で `updateNoteAction` / `togglePinNoteAction` / `deleteNoteAction` を直接 `await`。Server Action が返す `ActionResult<T>` をそのまま UI 状態に写す。
- クライアントへ渡すデータは `src/lib/noteView.ts` の直列化可能ビュー型（`NoteView` / `TagView`）に寄せる。Prisma の返す型に依存した props にしないことで、クエリ変更と UI の結合を切る。

### 2.3 error.tsx の挙動

- `'use client'` が必須。props は `{ error, reset }` で、`reset()` で再取得（Server Component の再レンダリング）を発火。
- `page.tsx` 内の `<Suspense>` の外側に落ちるため、ルートに配置しておけばデータ取得系の失敗はこのバウンダリが回収する。

### 2.4 `searchParams` は `<Suspense>` の子で読む（`instant-shell-url-data`）

- `/verify-email` はメールのリンクから確認トークンを `searchParams` で受け取る。ページ側で `<Suspense>` の外（App Shell に残す側）から `await searchParams` すると、dev overlay に `instant-shell-url-data`（Next.js 16.3 の Instant Navigations 検証。公式メッセージの frontmatter は `kind: insight`）が出る。`params` / `searchParams` は URL 別のデータなので、バウンダリ外で読むと App Shell が 1 本のリンクに固定され、Partial Prefetching の共有プリフェッチが再利用できなくなる（本リポジトリは `cacheComponents: true` / `partialPrefetching: true`）。公式の代替案 `export const instant = false`（セグメントのブロック許可）については、「For this error, allowing the route to block is rarely the right answer」と公式自身に書かれている。
- 修正は公式推奨の「`searchParams` の Promise をそのまま子へ渡し、バウンダリ内でのみ await する」パターン。`src/app/verify-email/page.tsx` の見出し・説明文は await せず、Promise を `<Suspense fallback={<VerifyEmailFormFallback />}>` の子へ渡すだけにして、トークンを読むのはフォームコンポーネント内部だけにした。フォールバックは submit ボタンと同じ高さ・パディングの muted な箱を描き、ストリームで流れ込んでもレイアウトがずれないようにする（公式 trade-off 節の「generic spinner はレイアウトシフトを起こす」と同じ注意）。
- **この構成のコスト**: バウンダリ内で発火した `redirect()` は HTTP 307 として返らない。公式 redirect ドキュメントのとおり、ストリーミング中の redirect はメタタグでクライアント側に出る（Server Action の redirect も JS 有効時は client-side navigation、progressive enhancement のフォーム送信だけが 303、それ以外が 307）。`/verify-email` はトークン無し（・配列）時に Suspense 内のフォームコンポーネントから `redirect('/login')` するため、この遷移はストリーム後のクライアント側 redirect になる。HTTP レベルの 307 を期待して確認すると「来ない」に見える点に注意。

---

## 3. TDD × `ActionResult<T>` で得られたもの

- 共通結果型を 1 箇所に固定したことで、テストは「例外の型」ではなく**戻り値の構造**をアサートできる。Server Action の単体テストは Prisma シングルトンと `next/cache` を `vi.mock` するだけで済み、レンダリング不要だった。
- **TDD が実際の設計不一致を検出した例**：当初 `deleteNoteAction` の ID バリデーション失敗時だけ `fieldErrors.id` を返しておらず、テスト失敗として顕在化 → `noteIdSchema` / `updateNoteSchema` に統合して統一。修正前に気づけたのは「異常系を先に書く」流程の効果そのもの。
- `ActionResult` は例外スローと異なり Client Component で直接扱える（throw すると error.tsx に流れ、フォームのエラー表示が全消去になる）。**フォーム系は戻り値、リカバリ不能系は throw** という住み分けが実務的。

---

## 4. Nuxt.js との設計マッピング（実装 experience 比較）

| 観点 | Nuxt.js（Vue 3） | Next.js 16（本リポジトリ） |
| --- | --- | --- |
| 初期データ | `useFetch` / `useAsyncData`（SSR でも CSR でも走らせる同型設計） | Server Component から直接 `await`（クライアントにフェッチレイヤーを作らない） |
| API 層 | Nitro server routes が仲介（REST 相当を自分で置く） | Server Actions が RPC 相当。**HTTP API を設計しない** |
| 更新後の反映 | `refresh()` / `clearNuxtData()` を呼び手が意識 | `revalidatePath('/')` 1 発。ただし「どのセクションが再取得されるか」は Suspense 境界任せで暗黙 |
| クライアント状態 | 全 Component がクライアント寄り。Islands 相当は `<ClientOnly>` | `'use client'` の宣言が必須。**境界を置いた瞬間に props は直列化必須**（Date は OK、関数は NG） |
| ローディング | `loading.vue` / NuxtLoadingIndicator | `loading.tsx` + `<Suspense>`（セクション単位で細粒度にできる） |
| エラー | `error.vue`（アプリ全体）+ `<NuxtErrorBoundary>` | ルート `error.tsx`（セグメント単位）。`NuxtErrorBoundary` の後発相当が App Router の error.tsx |
| ISR / キャッシュ | route rules（`swr` / `isr`）をルート単位で設定 | cacheComponents + PPR で**コンポーネント単位**。ルート単位の設定が廃止傾向 |
| bool ソート等の ORM 制約 | （Prisma 5 系では実行時エラー、Query Compiler 側で検出） | 型レベルでビルド前に弾かれる（1.2 参照） |

**所感**：Nuxt の「どこから叩いても同じ API」は柔軟だが反映制御呼び出し手責務。Next 16 の RSC + Server Actions は「データフローはサーバーから単方向」を強制する代償に、状態同期コードがほぼ消える。一方 PPR 構成では静的シェルの構成を誤るとビルドが通らない（`force-dynamic` 併用不可など）、ビルド時に制約が表面化するのは Prisma 8 の型レベル制約と同思想（実行時 → ビルド前/型前）で、両フレームワークが同じ方向に動いていると感じた。

---

## 5. 検証コマンド一覧（再現手順）

```bash
# 事前: podman compose up -d（PostgreSQL 18）
npx prisma contract emit
npx prisma migration plan --name init_notes
npx prisma db migrate
npx prisma db verify
npx vitest run        # Server Actions の TDD（src/app/actions/__tests__/）
npx tsc --noEmit
npm run lint
npm run build         # / が Partial Prerender で出力されること
npm run start         # http://localhost:3000
```

---

## 6. 運用中に遭遇した実障害・誤検知（実機で切り分けたもの）

### 6.1 DB コンテナ Exited — `GET /` は 200 なのに一覧だけ永久スケルトン

Phase 4 稼働中に実際に発生した障害。症状が紛らわしいので手順ごと記録する。

* `GET /` は常に **200（10〜20 秒）** を返す。静的シェルは完結するためステータスコードでは異常に気づけない。
* dev サーバーのターミナルに `SqlConnectionError: Connection terminated due to connection timeout`（`prismaTableExists` 付近）が大量出力される。
* ブラウザでは **動的ホール（`<Suspense>` fallback）がスケルトンのまま固定**され、ノート一覧がいつまでも届かない。`error.tsx` も発火しない。

切り分け手順（はまった順に潰す）:

1. スケルトンが解消しない → ターミナルのエラーを確認（このケースでは pg アダプタのプール接続タイムアウト）
2. `podman ps -a` → **`nextjs-notes-db` が Exited (0)（約 24 時間前）**。WSL 再起動後はコンテナが自動復帰しないのが原因
3. `podman start nextjs-notes-db` → healthy 確認 → そのまま curl で動的ホールの解決（一覧テキスト出現）を確認

予防策: `compose.yml` に `restart: unless-stopped` を設定すればホスト起動時に跟随する（今回は実施せず、設定変更時の注意として記録のみ）。開発開始時に `podman compose up -d` を習慣化するのでも十分。

### 6.2 hydration 警告 — ブラウザ拡張による誤検知（アプリコードは無罪と確認済み）

dev サーバーターミナルに Next がブラウザのコンソールエラーを転送する形で「A tree hydrated but some attributes …」が出た際の切り分け。**対照実験で拡張機能由来と確定**した。

| 検証条件 | hydration 警告 |
| --- | --- |
| ヘッドレス chromium（拡張なし）初回 + リロード ×2、データあり | **0 件** |
| ヘッドレス chromium 3 ロード、DB 停止時（6.1 の状態） | **0 件** |
| 実 Chrome 通常モード | 警告あり |
| 実 Chrome シークレットモード（拡張無効） | **0 件** |

アプリ側のハイドレーションは決定論的であることも確認済み。日付表示は `toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })` と locale / timeZone を明示しており、ヘッドレスの実測 DOM ではサーバー出力と同一の文字列でそのままハイドレートされた（警告文の定型にある「日付ロケールのズレ」に該当しない）。この種の警告は dev 環境専用で、本番ビルドでは発生しない。

教訓:

* hydration 警告はまず **拡張なしの環境（ヘッドレス / シークレット）で再現確認**してからアプリ側を疑う
* コピペされた警告文は定型 part のみで診断価値が薄い。**直後に続く不一致要素の差分（タグ・属性・値）が本題**なので、そこを採取する
* ヘッドレスでの再現手順: playwright をプロジェクト外（`/tmp` 配下など）にインストールし、`console` ハンドラで引数を `outerHTML` までシリアライズして保存すれば React 19 の差分出力をそのまま拾える

---

## 7. 認証・セッション（Phase 6 で実測した挙動）

- **NOT NULL 列 `authorId` は既存行ありの追加で PostgreSQL エラー `23502`**: `Note` テーブルに `authorId`（NOT NULL）を追加した際、既存行があると not-null violation（`23502`）でマイグレーションが失敗した。開発 DB の既存ノートを削除してから適用した。（出典: `TASKS.md:79`）
- **`next typegen` を生成しないとルート型が存在しない**: クリーン環境で `next typegen` によるルート型生成の前に TypeScript チェックを実行すると `LayoutProps` の型エラーになった。（出典: `TASKS.md:80`）
- **Proxy では Cookie 名の複製が必須**: `src/proxy.ts` は依存モジュールを import できない（CDN 配置を想定する Next.js の制約）ため、`src/lib/session.ts` の `SESSION_COOKIE_NAME` を import せず同じ値の定数として複製している。（出典: `src/proxy.ts:3-5`）
- **オープンリダイレクト防止でリダイレクト先を固定**: Proxy は遷移元 URL をパラメータに渡さず、リダイレクト先を `/login` 固定にしている。（出典: `src/proxy.ts:10-12`）
- **Proxy は Cookie の値を見ない**: `notes_session=aaa.bbb.ccc` という不正な値の Cookie でも `GET /` は 200 を返してページ表示は通った（実測）。ただしこの実測は `src/app/page.tsx` が `verifySession()` を呼ぶ**前**の記録で、現状のコードでは同じ不正 Cookie はページ側で検証失敗 → `/login` へリダイレクトする経路になる（ブラウザ実機での再確認は未実施）。いずれにせよ Proxy に実効的な認可は置かず、以下と 8 項目目（ページ / Server Action 側）に置く。（出典: `TASKS.md:109`）
- **Server Action では `redirect()` を投げない**: 例外が `error.tsx` に流れ、フォームのエラー表示が全消去になる（3 章で実測済み）。そこで未認証でも `null` を返すだけの `getSession()` と、`null` 時のみ `/login` へ redirect する `verifySession()`（Server Components 用）に分離した。JWT 検証本体は `cache()` で包み、`getSession()` / `verifySession()` が同一リクエスト内で 1 回だけ検証する共有構造。`redirect()` は `NEXT_REDIRECT` 例外を投げるため、`verifySession()` の呼び出しは try/catch の外に配置する。（出典: `src/lib/session.ts:54-108` / `TASKS.md:82` / `TASKS.md:103`）
- **セッション Cookie / JWT の設定**: `jose` で `alg: 'HS256'`・`exp` 7日・`AUTH_SECRET` を `TextEncoder` で変換した `Uint8Array`（文字列は鍵として不可）により署名。Cookie は `httpOnly: true` / `sameSite: 'lax'` / `path: '/'` / `secure` は production のみ・`maxAge` は JWT の `exp` と同一定数で一致させる。検証時は `algorithms: ['HS256']` を固定しアルゴリズム混同攻撃を塞ぐ。`AUTH_SECRET` 未設定なら署名・検証時に即 throw。（出典: `src/lib/session.ts:15-16,22-28,31-46,70-71`）
- **所有者認可は `{ id, authorId }` 複合条件**: `updateNoteAction` / `togglePinNoteAction` / `deleteNoteAction` の `where` は `id` 単独ではなく `{ id, authorId }`。未認証はバリデーション後の `getSession()` が `null` を返すため、例外にせず `{ ok: false, error: { message: '認証が必要です' } }` を返し、DB 呼び出しはゼロ（テストで `noteWhere` 未呼び出しを検証）。一覧取得側（`src/app/page.tsx`）も `verifySession()` のうえ `where({ authorId })` で作者別に絞る。（出典: `src/app/actions/noteActions.ts:87-91,116,146,172` / `src/app/page.tsx:20,33` / `src/app/actions/__tests__/noteActions.test.ts:252-263`）
- **テストのモックが `authorId` を照合していないと IDOR テストが空振りする**: `Note.where` のモックが `id` だけ一致だと、実装が `authorId` を渡し忘れる（他人のノートに触る）バグがあっても「他人の ID でも更新できる」状態で green になる。モック側を `note.id === criteria.id && note.authorId === criteria.authorId` の突き合わせに変更し、さらに `toHaveBeenCalledWith({ id, authorId })` で呼び出し条件そのものを固定して Red → Green を確認した（合計 32 件パス）。（出典: `src/app/actions/__tests__/noteActions.test.ts:42-48,133-136,368` / `TASKS.md:86`）
- **他人所有 ID と未知 IDは同一文言・同一処理経路で失敗させる**: 更新系の失敗は两者とも `NOTE_NOT_FOUND_MESSAGE`（「ノートが見つかりません」）を返し、テストは `expect(result.error).toEqual(unknownId.error)` で応答 object の同一性を固定。応答の違いをノートの存在列挙に利用させない。（出典: `src/app/actions/noteActions.ts:40-41,119-128` / `src/app/actions/__tests__/noteActions.test.ts:366-368` / `TASKS.md:84`）
- **Server Action の catch は生エラーをクライアントへ返さない**: `catch` 内で `error instanceof Error ? error.message : String(error)` をそのまま `ActionResult.error.message` に載せていたため、DB 切断時や制約違反時に Prisma / PostgreSQL の例外メッセージ（スキーマ名 `public.Note`、制約名 `Note_authorId_fkey`、エラーコード `P2021`、接続文字列の手がかり）がブラウザまで届いていた。`src/lib/actionError.ts` を新設し、`console.error('[server-action] 予期しないエラー:', error)` で生情報をサーバーログにだけ残して、クライアントへは固定文言 `UNEXPECTED_ERROR_MESSAGE` を返す形へ統一した。バリデーション・認証失敗といった「ユーザーが対処できる失敗」の個別文言（Zod メッセージ、`NOTE_NOT_FOUND_MESSAGE`、`AUTH_REQUIRED_MESSAGE`、`GENERIC_LOGIN_ERROR`）は従来どおり維持し、予期しない障害と混ぜない。（出典: `src/lib/actionError.ts:8-14` / `src/app/actions/noteActions.ts:98-99,129-130,155-156,178-179` / `src/app/actions/authActions.ts:88-89,131-132`）
- **login の DB 障害を認証失敗の文言に偽装しない**: ログイン失敗の汎用文言（「メールアドレスまたはパスワードが正しくありません」）はアカウント列挙防止用の意図を持つため、そこに DB 障害を混ぜるとユーザーはパスワードを何度も打ち直すことになり、障害に気づけない。DB 障害は `UNEXPECTED_ERROR_MESSAGE`、認証失敗は従来文言、とテストで両者を区別して固定した。（出典: `src/app/actions/authActions.ts:131-132` / `src/app/actions/__tests__/authActions.test.ts:293-316`）
- **漏洩検査は `toContain` ではなく固定文言との完全一致＋mutation で空洞化を防ぐ**: 漏れてはいけない語を `not.toContain` で並べるだけだと、内部情報の新種の取りこぼしに気づけない。テストは `toBe(UNEXPECTED_ERROR_MESSAGE)` で完全一致させ、加えて `toHaveBeenCalledWith(expect.any(String), injected)` で生 Error がサーバーログへ渡っていることを固定した。さらに `unexpectedErrorMessage` を一時的に従来の漏洩実装へ戻したところ新テスト 6 件がすべて Red（`Received: "Timed out acquiring a connection from postgresql://…"`）になり、復元後は 38 件 green。この一時 mutation が、検査が本当に挙動を固定していることの proof になる。（出典: `src/app/actions/__tests__/noteActions.test.ts:524-614` / `src/app/actions/__tests__/authActions.test.ts:260-317`）

---

## 8. Next.js 16 で罠になった点（IP 単位レート制限を実機検証して判明）

登録レート制限の実機検証をブラウザ経由でなく curl で叩いて行う過程で、Next.js 16 で 3 点つまずいた。以下は**観測**（実リクエスト・実レスポンスで確認したこと）と**ソース**（`node_modules/next/dist` を読んで確認したこと）を分けて書く。

### 8.1 Server Action のリクエストに `RSC` ヘッダーは無い（ボディも multipart ではない）

* **観測:** `POST /login` のヘッダーは `Accept: text/x-component` / `Next-Action: 40b9816d7be0cd91aaa54be8aac81baf03e9dcafbd` / `Next-Router-State-Tree: <URL エンコードされたツリー>` の 3 つ（dev では `x-nextjs-request-id` と `x-nextjs-html-request-id` が加わる）。通説にある `RSC: 1` は**付かない**。
* **ソース:** `node_modules/next/dist/client/components/router-reducer/reducers/server-action-reducer.js`（54 行付近）が設定するヘッダーは上記のとおりで、`RSC` は含まれない。
* **ボディ:** RSC の `encodeReply(args)`。引数がすべて JSON シリアライザブルなら、multipart でも `$ACTION_ID_` のコントロールパートでもなく、**ただの JSON 配列に退化する**。**観測:** `Content-Type: text/plain;charset=UTF-8` で `[{"email":"...","password":"...","name":"..."}]` を送ると、そのまま同じ引数が Action に届く。
* **はまった地点:** 最初に `curl -F`（multipart）で送った。HTTP 500、flight ボディは `1:E{"message":"Connection closed."}`。直した方法はヘッダーを足すことではなく、`--data-raw` に `text/plain` として送る形へ変えることだった。`Next-Router-State-Tree` は自作の値では通らず、ブラウザの実リクエストから複写する。

### 8.2 Next.js 自身が `x-forwarded-for` を socket のピアアドレスで補完する（上書きはしない）

* **ソース:** `node_modules/next/dist/server/base-server.js:620` の `req.headers['x-forwarded-for'] ??= originalRequest?.socket?.remoteAddress`。つまり**クライアントが送らなかったときだけ** socket のピアアドレスで埋め、送られた値には触らない。
* **観測:** プロキシヘッダーを一切付けない curl のリクエストは、`src/lib/clientIp.ts` の `unknown` バケットではなく `ip:::1`（ループバック）へ分類された。
* **帰結:** (1) `unknown` へのフォールバックは通常の HTTP リクエストでは実質到達しない（`??=` が先に値を入れるため）。(2) クライアントが送った `x-forwarded-for` は**上書きされない**ので、curl（ネイティブアプリやボットと同じ経路）は自分の IP バケットを自分で選べる。IP 単位のレート制限がセキュリティ境界ではなく大量申請の減衰にすぎない根拠がこの 1 行にある。単位として成立させるには、前面に信頼できるリバースプロキシを置き、`X-Forwarded-For` を**追記でなく上書き**させるしかない。

### 8.3 action id は Action の実装を変えても変わらない

* **観測:** `registerAction` の本体を編集した後も id は `40b9816d…` のまま変わらなかった。id はモジュールと export の識別子から導出されるもので、実装内容のハッシュではない。
* **帰結:** 「`Next-Action` の値が同じなら実装が変わっていない」は誤り。デプロイの前後で id が一致していても挙動は変わっている可能性がある。経路の確認は id ではなく、応答と副作用（mailpit の着信数など）で行う。
