variable "zone_name" {
  description = "Cloudflare zone that holds the record"
  type        = string
}

variable "name" {
  description = "Full hostname"
  type        = string
}

variable "content" {
  description = "IPv4 address of the server"
  type        = string
}
