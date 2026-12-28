terraform {
  backend "s3" {
    # bucket は公開しないので、init のときに -backend-config で渡す（docs/deploy.md）
    key    = "rss-feed-notify/dev/terraform.tfstate"
    region = "ap-northeast-1"
    # CD と手元の apply が重なったときに、state が上書きされないようにする
    use_lockfile = true
  }
}
