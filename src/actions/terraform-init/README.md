# terraform-init

Runs terraform init.
Automatically generates and updates `.terraform.lock.hcl`.

In pull requests, if `init` fails, terraform-init retries it once without `-upgrade`:

- If the locked versions of some providers don't satisfy the version constraints (e.g. Renovate updated the constraints), only those providers are removed from `.terraform.lock.hcl` before the retry. Only they are updated to the latest versions satisfying the constraints, and the other providers keep their locked versions.
- If `init` fails for another reason, such as a checksum mismatch or a network error, the lock file isn't changed, and terraform-init fails if the retry also fails.
- If the output can't be parsed (e.g. Terragrunt's JSON log format), the lock file isn't changed either, so it isn't updated automatically.
- For modules, the lock file is restored to the original content after `init` as before, so the update isn't kept.

terraform-init doesn't run `init -upgrade`, because it updates all providers and would hide a checksum mismatch, which may be a sign of a tampered provider package.

If `provider_allowlist` is enabled for a root module or a module, terraform-init runs [tfpal](https://github.com/suzuki-shunsuke/tfpal) with the central provider allowlist lock file, and then runs `init -input=false -lockfile=readonly`.
In pull requests, `tfpal lock` generates `.terraform.lock.hcl` only from the allowed versions satisfying the version constraints, and terraform-init commits it if it changed.
Outside pull requests, `tfpal lock --check` checks that the existing `.terraform.lock.hcl` contains only allowed versions and hashes, and fails if the file doesn't exist.
It doesn't retry `init` or run `providers lock`.
For modules, terraform-init commits `.terraform.lock.hcl` only if it's tracked by git, generates an untracked one outside pull requests too, and leaves the generated file in the working directory.
See [provider-allowlist.md](../../../skills/tfaction/references/provider-allowlist.md).
