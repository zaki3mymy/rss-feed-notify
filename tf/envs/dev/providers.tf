# Cloudflare の API トークンや、なんでもお知らせくんの URL とキーは、リポジトリの外で SSM に置いている
provider "aws" {
  region = "ap-northeast-1"
}

provider "cloudflare" {
  api_token = ephemeral.aws_ssm_parameter.cloudflare_api_token.value
}

# ephemeral で読むので、state・plan には残らない
ephemeral "aws_ssm_parameter" "cloudflare_api_token" {
  arn             = "arn:aws:ssm:ap-northeast-1:${data.aws_caller_identity.current.account_id}:parameter/app/rss-feed-notify/cloudflare-api-token"
  with_decryption = true
}

data "aws_caller_identity" "current" {}
