# Layout: live/<env>/<stack>/terragrunt.hcl, one state file per stack, kept in
# the organisation's private R2 bucket tf-state under llm-hub/.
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

# R2 speaks S3. Its credentials come from the same Cloudflare token: the key id
# is the token's id and the secret is the token's SHA-256.
terraform {
  extra_arguments "state_credentials" {
    commands = ["init", "plan", "apply", "destroy", "import", "output", "refresh", "show", "state", "taint", "untaint", "force-unlock"]
    env_vars = {
      AWS_ACCESS_KEY_ID     = run_cmd("--terragrunt-quiet", "${get_repo_root()}/infra/token-id.sh")
      AWS_SECRET_ACCESS_KEY = sha256(get_env("CLOUDFLARE_API_TOKEN"))
    }
  }
}

generate "backend" {
  path      = "backend.tf"
  if_exists = "overwrite_terragrunt"
  contents  = <<-EOF
    terraform {
      backend "s3" {
        bucket       = "tf-state"
        key          = "llm-hub/${path_relative_to_include()}/tofu.tfstate"
        region       = "auto"
        use_lockfile = true
        endpoints    = { s3 = "https://${local.env_vars.locals.account_id}.r2.cloudflarestorage.com" }

        # Checks that only AWS answers.
        skip_credentials_validation = true
        skip_metadata_api_check     = true
        skip_region_validation      = true
        skip_requesting_account_id  = true
        skip_s3_checksum            = true
      }
    }
  EOF
}
