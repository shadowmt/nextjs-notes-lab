# nextjs-notes-lab

Next.js（App Router）と Prisma ORM 8、PostgreSQL 18 を用いたフルスタック Web アプリケーションの設計・検証リポジトリです。
別リポジトリで構築した .NET バックエンド検証環境（[dotnet-lab](https://github.com)）と同じ「ノート管理ドメイン」を題材に、モダンな TypeScript フルスタック構成での設計と挙動を体系的に検証しています。

## 作成の目的と背景

これまでの Nuxt.js（Vue）や TypeScript、バックエンド開発の経験を土台に、**「Next.js App Router のサーバー中心設計（Server Components / Server Actions）と、Prisma ORM 8 による契約ベースのスキーマ・マイグレーション管理を実務レベルで体系化すること」**を目的として構築しました。

### 開発プロセスとAI活用について

設計規約（`AGENTS.md`）の策定をもとに、コーディングやドキュメント整理は AI エージェントと協業しながら進めています。自身ではアーキテクチャの選定、実挙動の検証、および Nuxt.js や旧バージョンとの設計比較・ハマりどころの言語化に注力しています。

## ドキュメント一覧

* **AGENTS.md** — AI エージェント向けの設計方針・TypeScript / Next.js / Prisma 8 コーディング規約
* **TASKS.md** — データベーススキーマ設計、フェーズ別構築記録、設計判断の根拠
* **LEARNING.md** — 用語解説（Phase 2〜6 で使う専門用語の定義）、Nuxt.js との設計比較、Prisma 8 / PostgreSQL 18 検証時のハマりどころ・運用ナレッジ集

## アーキテクチャ概要

データベース操作をクライアント側に一切露出させず、Next.js のサーバーサイド層（Server Components / Server Actions）から Prisma ORM 8 経由で PostgreSQL 18 にアクセスする単方向データフロー構成をとっています。認証は `AUTH_SECRET` で署名した HS256 JWT を httpOnly Cookie に格納して状態を持たせ、**認可は Server Component と Server Action の両方で自前で行う**設計です（`src/proxy.ts` は Cookie の有無だけをを見る軽量ガードで、実効的な認可判定は置きません）。

```mermaid
flowchart LR
    Browser[ブラウザ] -->|画面表示リクエスト| Proxy
    Browser -->|フォーム送信 / 更新| SA[Next.js Server Actions]
    Browser <-->|UI操作 / 状態更新| CC[Client Components]

    subgraph NextApp [nextjs-notes-lab : Next.js 16 App Router]
        Proxy[Proxy（src/proxy.ts／Cookie の有無のみ）]
        Login[ログイン・新規登録（/login）]
        RSC[Next.js Server Components]
        SA
        CC
        Session[session.ts（JWT 署名・検証）]
        Prisma[Prisma ORM 8 Client]
        Proxy -->|Cookie あり| RSC
        Proxy -->|Cookie なし| Login
        RSC -->|verifySession で認可| Session
        SA -->|getSession で認可| Session
        RSC -->|初期データ取得（作者別）| Prisma
        SA -->|CRUD（所有者スコープ）| Prisma
        SA -.->|revalidatePath| RSC
    end

    Prisma -->|SQL / TCP| DB[(PostgreSQL 18)]
```

## 主要技術スタック

* **Frontend / Backend:** Next.js 16 (App Router), React 19, TypeScript
* **ORM / Database:** Prisma ORM 8 (`contract.prisma`), PostgreSQL 18
* **Validation:** Zod
* **Authentication:** `jose`（HS256 署名 JWT ＋ httpOnly Cookie）、`bcryptjs`（パスワードハッシュ）
* **Testing:** Vitest（Server Actions の TDD）
* **Styling:** Tailwind CSS
* **Container Runtime:** Podman / Docker (`compose.yaml`)

## 検証を通じて意識した設計ポイント

1. **Server / Client Components の明確な責務分離** — 初期データ取得は Server Component に集約し、検索フィルタやインライン編集などブラウザ操作が必要な末端 UI のみを `'use client'` として分離しています。
2. **Prisma ORM 8 の契約ベース管理の検証** — `prisma.config.ts` と `src/prisma/contract.prisma` を用いた型生成（`prisma contract emit`）および計画ベースのマイグレーション（`prisma migration plan` → `db migrate`）を検証しています。
3. **既存知見（Nuxt.js）からの設計マッピング** — データのライフサイクルやサーバー／クライアント境界の考え方を Nuxt.js と対比させ、再現可能なナレッジとして `LEARNING.md` に記録しています。
4. **認可をサーバー側レイヤーで二重に担保する設計** — 未認証時は Server Action が例外ではなく統一結果型で失敗を返し、DB クエリを発行しません。ノートへのアクセスはすべて `where` を `{ id, authorId }` の所有者スコープにしているため、他人の ID を送っても存在しないのと同じ応答になります。

## クイックスタート

### 1. 前提条件

* Node.js 22 以上
* Podman（または Docker）

### 2. 環境変数とデータベースの起動

```bash
cp .env.example .env
```

`.env` を編集し、`POSTGRES_USER`、`POSTGRES_PASSWORD`、`POSTGRES_DB` にローカル DB 用の値を設定してください。`DATABASE_URL` にも同じ値を使った接続 URL を設定します（ユーザー名やパスワードに URL で予約された文字が含まれる場合はパーセントエンコードしてください）。セッション署名用の `AUTH_SECRET` も必須で、未設定だとログイン操作時にエラーになります。以下でランダムな値を生成して設定してください。

```bash
openssl rand -base64 32
```

`.env` は Git 管理対象外で、`.env.example` は値を含まないテンプレートとして管理します。`AUTH_SECRET` を環境ごとに切り替えると、それまでのセッション Cookie はすべて無効になります（再ログインが必要）。

新規登録時の確認メールは、`compose.yaml` の mailpit でローカルに受け取り、外部のメールサービスは使いません。送信方式は `EMAIL_TRANSPORT` で選びます。

* `EMAIL_TRANSPORT=log`（未設定時の既定）: コンソールへ 1 行出力するだけで、ネットワークには出ない
* `EMAIL_TRANSPORT=smtp`: nodemailer で SMTP サーバーへ送信する。`SMTP_URL` と `MAIL_FROM` が必要で、いずれか未設定なら送信時にエラーになる

mailpit は認証なしの素の SMTP として使い、SMTP エンドポイントは `1025` 番ポート、Web 受信箱（ブラウザ UI）は `http://localhost:8025` です。mailpit に投げる最小設定は以下の通りです。

```bash
EMAIL_TRANSPORT=smtp
SMTP_URL=smtp://127.0.0.1:1025
MAIL_FROM=notes@example.com
```

`PUBLIC_APP_URL` はメール本文中の確認リンクに使う絶対オリジンで、未設定なら `http://localhost:3000` にフォールバックします。ブラウザでアプリを開いているオリジンと一致させないと、メールのリンクは別の場所を向いて開けなくなります。

設定後、データベースと mailpit を起動します。

```bash
podman compose up -d
```

PostgreSQL の初期化後に認証情報を変更しても、既存の `postgres_data` ボリュームには反映されません。開発 DB を作り直す場合は必要なデータを退避してからボリュームを別途削除し、**あわせて `AUTH_SECRET` を `openssl rand -base64 32` で再生成してください**。鍵を据え置いたまま DB だけ再作成すると、`User` の id が autoincrement で 1 から振り直されて別人に再採番され、旧 DB で発行されたセッション Cookie が署名検証を通ってしまい、新 DB の別ユーザーのノートを他人が読み書きできる状態になります。コード側にも防御として、Cookie の発行時刻（`iat`）がその `User` 行の作成時刻（`createdAt`）より前ならセッションを無効化するガードを `src/lib/session.ts` に入れてあります。鍵のローテーション自体は上記のとおり必須であり、ガードはあくまで取り残し時の被害限定です。

*(※ Docker 環境の場合は `docker compose up -d` を実行してください)*

### 3. パッケージ導入・マイグレーション・開発サーバー起動

```bash
npm install
npx prisma contract emit
npx prisma db migrate
npm run dev
```

ブラウザで `http://localhost:3000` にアクセスすると、未認証の場合は `/login` にリダイレクトされます。`/login` で**新規登録**（メール・パスワード・名前）すると確認メールが送られ、`EMAIL_TRANSPORT=smtp` なら mailpit の Web 受信箱（`http://localhost:8025`）で受信を確認できます。メール本文のリンクから `/verify-email` の「メールアドレスを確認する」ボタンを押すとアドレスが有効化されます（GET のページ描画だけでは確認は完了しません。確認はボタンの POST で実行します）。確認後にログインするとセッション Cookie が設定され、ノートの一覧・作成・編集・ピン留め・削除が利用できます。右上のログイン中のメールアドレスからログアウトできます。

ログイン後も `/` が表示される場合は `AUTH_SECRET` が設定されているか確認してください（未設定だとセッションの署名・検証ができません）。

### 4. 登録・再送のレート制限

登録と確認メール再送には、メール送信回数へ `AuthAttempt` テーブルで上限を掛けている（テーブル追加・マイグレーションなし）。予算は 2 ドメインで、超過すると**成功時と同一の応答を返し、ユーザー作成・トークン生成・メール送信を一切行わない**。判定は「窓内の行数 <= 上限」なので、**11 件目・4 件目から黙る**（失敗は返さない）挙動になる。

* **IP バケット:** 60 分に 10 件（`REGISTER_IP_WINDOW_MINUTES` / `REGISTER_IP_MAX_ATTEMPTS`）
* **メールボックス:** 30 分に 3 通（`RESEND_WINDOW_MINUTES` / `RESEND_MAX_ATTEMPTS`）。**登録と再送で共有**する（同一イベント「その受信箱に 1 通入れる」への予算なので、別建ては IP 側だけ）

カウンタのキーは `AUTH_SECRET` を鍵にした HMAC-SHA256 ダイジェストで、`ip:<バケット>` と `mail:<正規化メール>` のドメイン接頭辞を付けて単位を分離している（IP とアドレスのカウンタが同じ行に衝突しない）。IP もメールも平文は DB にもログにも残らない。

**IP は信頼できるリバースプロキシが前提:** バケットは `x-forwarded-for` の最左エントリ → `x-real-ip` → `unknown` の順に解決する（`src/lib/clientIp.ts`）。Next.js はクライアントが送ってきた `x-forwarded-for` を上書きしない（`LEARNING.md` 8 章）ため、このヘッダーはクライアントが自由に選べる。前面の信頼できるプロキシが `X-Forwarded-For` を**追記ではなく上書き**している構成で初めて IP が単位として機能し、それ以外（`npm run dev` へ直接叩く、ネイティブアプリ、curl）では大量申請の減衰にすぎない。ヘッダーがまったく無いリクエストを `unknown` バケットへ倒すのは fail closed（「数えられない＝無制限」を作らない）ためだが、実際には Next.js 自身が `x-forwarded-for` を socket のピアアドレスで補完するので（`LEARNING.md` 8 章）`unknown` に到達する機会はほぼない。実測でもヘッダー無しのリクエストはピアアドレス由来の同一バケットに集約され、ヘッダーを付けないことが回避になっていなかった（下記の実測値 3 項目目）。

ブラウザを使わず Server Action を直接叩いて再現できる（`npm run dev` と mailpit が起動していること）。

```bash
# registerAction を直接呼ぶ。-H 'x-forwarded-for' を変えると IP バケットが切り替わる
curl -s -X POST 'http://localhost:3000/login' \
  -H 'Next-Action: 40b9816d7be0cd91aaa54be8aac81baf03e9dcafbd' \
  -H 'Accept: text/x-component' \
  -H 'Content-Type: text/plain;charset=UTF-8' \
  -H "Next-Router-State-Tree: <DevTools で実リクエストから複写した値>" \
  -H 'x-forwarded-for: 198.51.100.11' \
  --data-raw '[{"email":"rate-01@example.com","password":"password123","name":"rate-01"}]'

# mailpit の着信数（Web 受信箱は http://localhost:8025）
curl -s 'http://127.0.0.1:8025/api/v1/messages?limit=500'
```

`Next-Action` は `registerAction` の ID、`Next-Router-State-Tree` はブラウザの実リクエストから複写する（自作すると通らない）。ボディは引数オブジェクトの JSON 配列で、multipart でも `$ACTION_ID_` のコントロールパートでもなく `--data-raw` ＋ `text/plain` で送る（書式の詳細は `LEARNING.md` 8 章）。実測値:

* 同一 `x-forwarded-for: 198.51.100.11` で 12 の新規アドレス → mailpit の着信は 10 通、11・12 件目は配信ゼロ。DB でも当該 2 アドレスに `User` 行が無く、当該バケットの `ip:` カウンタ行は 12（ブロック後も insert は継続する）
* 同一アドレスを 4 通りの `x-forwarded-for` から → 着信 3 通、4 件目はゼロ、`User` 行も 1 件のみ
* プロキシヘッダー無しを 11 リクエスト（1 件が既に窓を消費済みの状態から）→ 9 通着、残り 2 件はブロック。ヘッダー欠落は回避路にならない
* 成功も制限も合わせて 24 のレスポンスボディの md5 が単一 `8c451c30…`（中身は `1:{"ok":true,"data":"$undefined"}`）。`AuthAttempt.keyHash` はすべて 64 桁 16 進のダイジェストで、IP リテラルや `@` を含む行は無い

## 品質チェック

```bash
npx next typegen
npx tsc --noEmit
npm run lint
npm test
```

`npx tsc --noEmit` は `npx next typegen` で生成されたルート型に依存しているため、クリーンな環境では typegen を先に実行しないと `LayoutProps` などで失敗します（GitHub Actions も同じ順序）。

Husky により、コミット前に lint とテストが自動実行されます。GitHub Actions は `main` への push とすべての pull request で Prisma contract emit、Next.js のルート型生成、TypeScript、lint、テストを実行します。作業ブランチへの push は pull request のイベントで検査し、push イベントでの重複実行を避けます。同じ pull request の新しい更新が届くと、古い実行はキャンセルされます。

`npm install` の `prepare` 処理は、このリポジトリの `core.hooksPath` を `.husky/_` に設定します。グローバル Git 設定で別の `core.hooksPath`（例: `~/.git-hooks`）を指定している場合、そのグローバルフックはこのリポジトリでは実行されません。グローバル設定自体は変更されません。

## Dependabot

Dependabot は npm パッケージと GitHub Actions を週次で確認し、更新をプルリクエストとして提案します。更新 PR では GitHub Actions が Prisma contract emit、TypeScript、ESLint、Vitest を実行します。更新内容と CI の結果を手動で確認してからマージし、自動マージは行いません。

GitHub リポジトリの **Settings → Code security and analysis** で Dependabot alerts と Dependabot security updates を有効にしてください。PR のマージ前に検査が必須となるよう、ブランチ保護ルールまたは ruleset の required status checks に **Lint and test** を設定してください。これらの GitHub 側設定はリポジトリ設定画面で別途適用します。

GitHub Actions の Prisma contract emit は DB に接続しないため、CI 用に認証情報を登録する必要はありません。

`package.json` の `@mapbox/node-pre-gyp` 向け `tar` override は暫定対応です。Dependabot の提案や上流の依存更新を定期的に確認し、上流で修正された後に override を安全に削除できるか検証してください。

