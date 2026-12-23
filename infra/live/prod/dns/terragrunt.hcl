# The hub's hostname, served by the shared edge proxy on racknerd-02.
include "root" {
  path = find_in_parent_folders("root.hcl")
}

terraform {
  source = "${get_repo_root()}/infra/modules//dns-record"
}

inputs = {
  name    = "llm-hub.kingnnt.org"
  content = "198.84.98.230"
}
