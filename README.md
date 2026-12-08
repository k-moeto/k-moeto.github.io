# 川西萌登のポートフォリオ

プロフィールは GitHub Pages、承認制の Projects は Vercel の `/projects` で配信します。

## 公開設定

1. Supabase プロジェクトの SQL Editor で `server/schema.sql` を一度実行します。申請テーブルと非公開の Storage バケット `projects` ができます。このバケットへの匿名読み出しを許可する Storage ポリシーは追加しません。
2. バケット直下に `projects.json` をアップロードします。作品がない間は内容を `[]` にします。画像・動画は同じバケットの `media/` にアップロードします。
3. Resend で送信ドメインを認証し、送信用 API キーを発行します。
4. Vercel にこのリポジトリをインポートします。Framework Preset は Other、ルートはリポジトリ直下です。次の環境変数を設定してデプロイします。

| 環境変数 | 値 |
| --- | --- |
| PROJECTS_ORIGIN | 閲覧者が使う Vercel サイトの HTTPS オリジン。末尾のスラッシュは省く |
| PROJECTS_SECRET | ランダムな署名鍵。`openssl rand -hex 32` で生成できる |
| PROJECTS_FROM | Resend で認証した差出人アドレス |
| PROJECTS_OWNER | 閲覧申請を受け取り、承認する本人のメールアドレス |
| RESEND_API_KEY | Resend の送信用 API キー |
| SUPABASE_URL | Supabase のプロジェクト URL |
| SUPABASE_SERVICE_ROLE_KEY | 同プロジェクトのサーバー専用 service_role キー |

5. 公開プロフィールと旧受付ページは https://k-moeto-portfolio.vercel.app/projects に接続しています。現在の通知先は Resend 登録者本人の Gmail です。承認後の入室案内は Muse から手動で送信します。

## 作品の追加

次の形式で非公開バケット内の配列に作品を追加します。実際の作品データはこの公開リポジトリにコミットせず、Storage で更新します。

```json
[
  {
    "client": "クライアント名",
    "title": "プロジェクト名",
    "role": "担当領域",
    "description": "概要",
    "thumbnailRatio": "4:3",
    "thumbnail": "media/project-01/main.jpg",
    "media": [
      { "path": "media/project-01/main.jpg", "alt": "キービジュアル" },
      { "path": "media/project-01/motion.gif", "alt": "モーションの抜粋" },
      { "path": "media/project-01/film.mp4", "alt": "作品映像" }
    ]
  }
]
```

素材パスには半角英数字・ハイフン・アンダースコアを使います。作品の表示順はアクセスごとにシャッフルし、各作品内の素材は登録順で表示します。

一覧のサムネイルは標準で 16:9 です。作品ごとに `thumbnailRatio` で `16:9`、`4:3`、`1:1`、`3:4` を選べます。省略時と未対応の値は 16:9 になります。

`thumbnail` を省くと先頭の素材が一覧に表示されます。素材のない作品は、作品名のタイルから詳細を開けます。

## 閲覧期限と検証

申請通知は管理者宛てに届きます。管理者は承認画面に表示された宛先・件名・本文を Muse にコピーして申請者へ送ります。入室リンクは承認時刻から3時間有効です。受信者のブラウザで入室リンクを開くと一度だけ使われ、そのブラウザに24時間有効の Cookie が発行されます。入室前に転送されたリンクは、先に入室した人が利用できます。画像と動画もリクエストごとに同じ Cookie を確認します。

`npm ci && npm test` で、ローカルの PostgreSQL 互換エンジンにスキーマを適用し、メールと Storage を模擬して申請・承認・入室・期限の境界を確認できます。

### メールでの許可・拒否

Resend の Receiving address のドメインを `PROJECTS_INBOUND_DOMAIN` に設定します。`email.received` の Webhook は `/api/project-decisions`、署名鍵は `RESEND_WEBHOOK_SECRET` です。両方設定すると、新規の申請通知に「許可」「拒否」のメール作成リンクが付きます。管理者 Gmail からそのまま送信すると判断が反映されます。許可時は Muse から申請者に送る文面を管理者 Gmail に届けます。拒否時は保留中の申請を削除します。
