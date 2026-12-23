data "cloudflare_zone" "this" {
  filter = {
    name = var.zone_name
  }
}

# Never proxied: Cloudflare's origin timeout cuts long LLM streams, and its
# proxy would hide the client address the login rate limit relies on.
resource "cloudflare_dns_record" "this" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = var.name
  type    = "A"
  content = var.content
  ttl     = 1
  proxied = false
}
