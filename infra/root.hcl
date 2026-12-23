# Layout: live/<env>/<stack>/terragrunt.hcl, one state file per stack, kept in
# the organisation's state bucket under llm-hub/.
locals {
  env_vars = read_terragrunt_config(find_in_parent_folders("env.hcl"))
}

terraform_binary = "tofu"

inputs = {
  zone_name = local.env_vars.locals.zone_name
}

# Reads CLOUDFLARE_API_TOKEN from the environment.
generate "provider" {
  path      = "provider.tf"
  if_exists = "overwrite_terragrunt"
  contents  = <<-EOF
    provider "cloudflare" {}
  EOF
}

remote_state {
  backend = "s3"
  generate = {
    path      = "backend.tf"
    if_exists = "overwrite_terragrunt"
  }
  config = {
    bucket       = "sofinwave-tfstate-${get_aws_account_id()}"
    key          = "llm-hub/${path_relative_to_include()}/tofu.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }
}
