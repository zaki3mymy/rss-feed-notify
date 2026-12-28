module "rss_feed_notify" {
  source = "../../modules/rss_feed_notify"

  name       = "dev-rss-feed-notify"
  account_id = data.aws_ssm_parameter.cloudflare_account_id.value

  # npm run build の出力先
  script_path        = "${path.root}/../../../dist/worker.js"
  compatibility_date = local.worker.compatibilityDate
  cron_schedules     = values(local.worker.crons)

  notify_endpoint = data.aws_ssm_parameter.notify_endpoint.value
  notify_api_key  = data.aws_ssm_parameter.notify_api_key.value
  # dev と prod は同じ LINE のチャネルを使うので、dev から実際に送ると prod の送信数が減る
  notify_dry_run = true

  # Grafana Cloud に送る。送り先は Cloudflare のダッシュボードで作る（docs/deploy.md）
  otlp_destinations = {
    logs   = ["dev-rss-feed-notify-logs"]
    traces = ["dev-rss-feed-notify-traces"]
  }
}

# アカウント ID は、公開のリポジトリとログに出さないために SSM から読む（docs/SECURITY.md）
data "aws_ssm_parameter" "cloudflare_account_id" {
  name            = "/app/rss-feed-notify/cloudflare-account-id"
  with_decryption = true
}

data "aws_ssm_parameter" "notify_endpoint" {
  name = "/app/rss-feed-notify/dev/notify-endpoint"
}

# Worker のシークレットに入れるので、値は state に残る（ephemeral では渡せない）
data "aws_ssm_parameter" "notify_api_key" {
  name            = "/app/rss-feed-notify/dev/notify-api-key"
  with_decryption = true
}

locals {
  # Worker の互換日付と Cron の式。Worker とテストも同じファイルを読む
  worker = jsondecode(file("${path.root}/../../../worker.json"))
}
