variable "zone_name" {
  description = "Cloudflare zone the download domain belongs to"
  type        = string
}

variable "bucket_name" {
  description = "R2 bucket for release files"
  type        = string
}

variable "domain" {
  description = "Public hostname of the bucket"
  type        = string
}
