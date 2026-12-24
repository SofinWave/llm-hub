# Release files behind the homepage's download links. The release workflow
# uploads them.
include "root" {
  path = find_in_parent_folders("root.hcl")
}

terraform {
  source = "${get_repo_root()}/infra/modules//r2-downloads"
}

inputs = {
  bucket_name = "llm-hub-downloads"
  domain      = "download.kingnnt.org"
}
