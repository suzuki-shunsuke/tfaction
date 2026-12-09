# generate-provider-lock

Generates the central provider allowlist lock file (`tf-provider-allowlist-lock.yaml`) from the provider allowlist file (`tf-provider-allowlist.yaml`) for `provider_allowlist`, and commits it in pull requests.
It gets the hashes of new provider versions by `providers lock -platform=...` in temporary root modules.
It doesn't read tfaction-root.yaml, so it can run in a repository which doesn't use tfaction.

See [provider-allowlist.md](../../../skills/tfaction/references/provider-allowlist.md).
