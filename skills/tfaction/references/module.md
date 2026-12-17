---
sidebar_position: 2600
---

# Module

tfaction also provides features for managing modules (not root modules).
To manage a module with tfaction, create a `tfaction_module.yaml` in the module's directory.
tfaction identifies modules by this file, not by `tfaction.yaml`.
The file name can be changed by `module_file` in `tfaction-root.yaml`.

```yaml title="tfaction_module.yaml"
{}
```

## Scaffolding a Module from a Template

See [Creating a Root Module from a Template](./scaffold-working-directory.md).

## Testing a Module

See [Lint](./lint.md).

If [provider_allowlist](provider-allowlist.md) is enabled, it applies to modules too. Run `terraform-init` before `test`: see [Modules](provider-allowlist.md#modules).

## Releasing a Module

Specify the module path and version to generate a GitHub Tag and Release.

```yaml title=".github/workflows/release_module.yaml"
name: Release a Terraform Module
run-name: Release a Terraform Module (${{inputs.module_path}} / ${{inputs.version}})
on:
  workflow_dispatch:
    inputs:
      module_path:
        description: "Module path"
        required: true
      version:
        description: "module version"
        required: true
env:
  TFACTION_TARGET: ${{inputs.module_path}}
jobs:
  release-module:
    timeout-minutes: 10
    name: "release-module (${{inputs.module_path}})"
    runs-on: ubuntu-26.04
    permissions:
      contents: write
    steps:
      - name: Checkout Repository
        uses: actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5 # v4.3.1
        with:
          persist-credentials: false
      - uses: aquaproj/aqua-installer@11dd79b4e498d471a9385aa9fb7f62bb5f52a73c # v4.0.4
        with:
          aqua_version: v2.56.6
        env:
          AQUA_GITHUB_TOKEN: ${{github.token}}
      - uses: suzuki-shunsuke/tfaction@latest
        with:
          action: release-module
          version: ${{inputs.version}}
          module_path: ${{inputs.module_path}}
```
