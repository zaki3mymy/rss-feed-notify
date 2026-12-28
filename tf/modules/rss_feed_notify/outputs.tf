output "worker_name" {
  description = "Worker の名前"
  value       = cloudflare_workers_script.this.script_name
}

output "d1_database_id" {
  description = "D1 のデータベースの ID。CLI（npm run sub）が D1 の REST API を呼ぶときに使う"
  value       = cloudflare_d1_database.this.id
}
