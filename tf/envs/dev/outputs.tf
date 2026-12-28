output "worker_name" {
  description = "Worker の名前"
  value       = module.rss_feed_notify.worker_name
}

output "d1_database_id" {
  description = "D1 のデータベースの ID"
  value       = module.rss_feed_notify.d1_database_id
}
