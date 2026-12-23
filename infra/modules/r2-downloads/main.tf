data "cloudflare_zone" "this" {
  filter = {
    name = var.zone_name
  }
}

resource "cloudflare_r2_bucket" "this" {
  account_id = data.cloudflare_zone.this.account.id
  name       = var.bucket_name

  lifecycle {
    prevent_destroy = true
  }
}

# Makes the bucket publicly readable at the domain and creates its DNS record.
resource "cloudflare_r2_custom_domain" "this" {
  account_id  = data.cloudflare_zone.this.account.id
  bucket_name = cloudflare_r2_bucket.this.name
  domain      = var.domain
  zone_id     = data.cloudflare_zone.this.zone_id
  enabled     = true
  min_tls     = "1.2"
}
