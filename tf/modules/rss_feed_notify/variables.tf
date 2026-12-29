variable "name" {
  description = "Worker と D1 の名前。環境ごとに分ける（dev は dev- を付ける）"
  type        = string
}

variable "account_id" {
  description = "Cloudflare のアカウント ID"
  type        = string
  sensitive   = true
}

variable "script_path" {
  description = "npm run build で作った Worker のファイル（dist/worker.js）のパス"
  type        = string
}

variable "compatibility_date" {
  description = "Worker の互換日付"
  type        = string
}

variable "cron_schedules" {
  description = "Worker を起動する Cron の式（振り分けと送信）"
  type        = list(string)
}

variable "notify_endpoint" {
  description = "なんでもお知らせくんの通知の API の URL。宛先を付けるときは /notify/<宛先名> まで（docs/DESIGN.md の「環境」）"
  type        = string
}

variable "notify_api_key" {
  description = "なんでもお知らせくんの API キー"
  type        = string
  sensitive   = true
}

variable "notify_dry_run" {
  description = "true なら、なんでもお知らせくんの dry run で送り、LINE には届かない"
  type        = bool
}

variable "placement_region" {
  description = "フィードの確認を動かす場所に近い、クラウドのリージョン（aws:ap-northeast-1 など）。null なら場所を決めない"
  type        = string
  default     = null
}
