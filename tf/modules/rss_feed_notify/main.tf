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

  content_file = "${var.dist_dir}/worker.js"
  # content_file だけでは、ファイルの中身が変わっても差分にならない
  content_sha256     = filesha256("${var.dist_dir}/worker.js")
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
      name       = "CHECK_QUEUE"
      type       = "queue"
      queue_name = cloudflare_queue.check.queue_name
    },
    {
      name    = "FEED_FETCHER"
      type    = "service"
      service = cloudflare_workers_script.feed_fetcher.script_name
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

  observability = local.observability
}

# フィードの取得だけをする Worker。Cron と Queue で起動した処理は動く場所を選べないので、取得だけを分けて東京に近い場所で動かす。
# 海外からのアクセスを拒否するサイトがあるため（docs/DESIGN.md）
resource "cloudflare_workers_script" "feed_fetcher" {
  account_id  = var.account_id
  script_name = "${var.name}-feed-fetcher"

  content_file       = "${var.dist_dir}/feed-fetcher.js"
  content_sha256     = filesha256("${var.dist_dir}/feed-fetcher.js")
  main_module        = "feed-fetcher.js"
  compatibility_date = var.compatibility_date

  placement = {
    mode   = "targeted"
    target = [{ region = "aws:ap-northeast-1" }]
  }

  observability = local.observability

  # 既定の順番では、このリソースを設定から消すと、参照している Worker のバインディングを外す前に削除しようとする。
  # 参照が残る Worker の削除は Cloudflare に拒否され、revert で戻せなくなるので、バインディングを外してから削除させる
  lifecycle {
    create_before_destroy = true
  }
}

# Worker は、起動した Cron の式で振り分けと送信を分ける。式は worker.json の1か所に置き、Worker と同じ値を使う
resource "cloudflare_workers_cron_trigger" "this" {
  account_id  = var.account_id
  script_name = cloudflare_workers_script.this.script_name
  schedules   = [for cron in var.cron_schedules : { cron = cron }]
}

# 振り分けの Cron が購読を1件ずつ積み、受け取り側が1件ずつ確認する。
# 1回の実行で扱うフィードを1件にして、無料プランの CPU 時間の上限（1回 10 ms）に収めるため（docs/DESIGN.md）
resource "cloudflare_queue" "check" {
  account_id = var.account_id
  queue_name = "${var.name}-check"
}

resource "cloudflare_queue_consumer" "check" {
  account_id  = var.account_id
  queue_id    = cloudflare_queue.check.queue_id
  type        = "worker"
  script_name = cloudflare_workers_script.this.script_name
  settings = {
    batch_size = 1
    # 送り直すのは、D1 に書けないなど Worker 自体が失敗したときだけ（フィードの取得の失敗は送り直さない）。
    # 次の振り分けで同じ購読がもう一度積まれるので、何度も送り直す必要はない
    max_retries = 3
    retry_delay = 60
  }
}

# どちらの Worker も、外からの HTTP のリクエストを受け付けない（docs/SECURITY.md）。workers.dev の URL も公開しない
resource "cloudflare_workers_script_subdomain" "this" {
  account_id       = var.account_id
  script_name      = cloudflare_workers_script.this.script_name
  enabled          = false
  previews_enabled = false
}

resource "cloudflare_workers_script_subdomain" "feed_fetcher" {
  account_id       = var.account_id
  script_name      = cloudflare_workers_script.feed_fetcher.script_name
  enabled          = false
  previews_enabled = false
}

locals {
  # 実行ごとのログ（console の出力とエラー）とトレースを、ダッシュボードで見られるようにし、OTLP で Grafana にも送る。
  # 送り先は Cloudflare のダッシュボードで作る（docs/deploy.md）。送り先はアカウント単位の設定で、Grafana のスタックも1つなので、
  # アプリや環境によらない共通の送り先を使う。アプリと環境は、Workers が付ける service.name（Worker の名前）で区別できる。
  # トレースはどの環境でも有効にする。件数などはトレースのスパンの属性に載せ、ログには失敗だけを出すため。
  # 有効にしても CPU 時間がほとんど増えないことは、dev で確かめた（docs/DESIGN.md）。
  # src/tracing.ts は、トレースが有効でサンプリングの率が 1（既定）の前提で、traceparent のフラグを 01 に固定している。
  # トレースを無効にしたり head_sampling_rate を下げたりするときは、合わせて直す
  observability = {
    enabled = true
    logs = {
      enabled         = true
      invocation_logs = true
      destinations    = ["grafana-cloud-logs"]
    }
    traces = {
      enabled      = true
      destinations = ["grafana-cloud-traces"]
    }
  }
}
