output "r2_bucket" {
  description = "GitHub variable R2_BUCKET"
  value       = cloudflare_r2_bucket.this.name
}

output "r2_endpoint" {
  description = "GitHub variable R2_ENDPOINT"
  value       = "https://${data.cloudflare_zone.this.account.id}.r2.cloudflarestorage.com"
}
