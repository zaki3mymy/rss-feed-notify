resource "cloudflare_d1_database" "this" {
  account_id = var.account_id
  name       = var.name
  # 書かないと、プロバイダーが毎回変わったものとして扱い、apply の後も plan に差分が残り続ける。
  # 読み取りのレプリカは使わない（読むのは Cron で動く Worker と CLI だけで、遅延は問題にならない）
  read_replication = {
    mode = "disabled"
  }
}

resource "cloudflare_workers_script" "this" {
  account_id  = var.account_id
  script_name = var.name

  content_file = var.script_path
  # content_file だけでは、ファイルの中身が変わっても差分にならない
  content_sha256     = filesha256(var.script_path)
  main_module        = "worker.js"
  compatibility_date = var.compatibility_date

  # 名前は src/worker.ts と src/config.ts の Env と合わせる
  bindings = [
    {
      name        = "DB"
      type        = "d1"
      database_id = cloudflare_d1_database.this.id
    },
    {
      name = "NOTIFY_ENDPOINT"
      type = "plain_text"
      text = var.notify_endpoint
    },
    {
      name = "NOTIFY_API_KEY"
      type = "secret_text"
      text = var.notify_api_key
    },
    {
      # Worker は "true" か "false" 以外だとエラーで止まるので、bool で受けて文字列にする
      name = "NOTIFY_DRY_RUN"
      type = "plain_text"
      text = tostring(var.notify_dry_run)
    },
  ]

  # Cron の実行ごとのログ（console の出力とエラー）を、ダッシュボードで見られるようにする
  observability = {
    enabled = true
  }
}

# 確認の間隔は docs/DESIGN.md・docs/PRODUCT.md（1時間ごと）と合わせる
resource "cloudflare_workers_cron_trigger" "this" {
  account_id  = var.account_id
  script_name = cloudflare_workers_script.this.script_name
  schedules = [
    { cron = "5 * * * *" },
  ]
}

# Worker は HTTP のリクエストを受け付けない（docs/SECURITY.md）。workers.dev の URL も公開しない
resource "cloudflare_workers_script_subdomain" "this" {
  account_id       = var.account_id
  script_name      = cloudflare_workers_script.this.script_name
  enabled          = false
  previews_enabled = false
}
