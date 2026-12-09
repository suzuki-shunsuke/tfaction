---
sidebar_position: 400
---

# JSON Schema for Configuration Files

`tfaction-root.yaml`, `tfaction.yaml`, and `terraform-provider-versions.yaml` of [provider_allowlist](provider-allowlist.md) have JSON Schemas.
By adding the following comment at the top of your configuration file, editors like VSCode will provide validation and autocompletion, helping you avoid configuration mistakes.

```yaml title="tfaction-root.yaml"
# yaml-language-server: $schema=https://raw.githubusercontent.com/suzuki-shunsuke/tfaction/refs/heads/latest/schema/tfaction-root.json
```

```yaml title="tfaction.yaml"
# yaml-language-server: $schema=https://raw.githubusercontent.com/suzuki-shunsuke/tfaction/refs/heads/latest/schema/tfaction.json
```

```yaml title="terraform-provider-versions.yaml"
# yaml-language-server: $schema=https://raw.githubusercontent.com/suzuki-shunsuke/tfaction/refs/heads/latest/schema/terraform-provider-versions.json
```

The URL includes a ref (branch or tag) for the JSON Schema.
You can pin a specific tfaction version and automate updates using the Renovate Preset [github>suzuki-shunsuke/renovate-config:yaml-language-server](https://github.com/suzuki-shunsuke/renovate-config/blob/main/yaml-language-server.json).

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/suzuki-shunsuke/tfaction/refs/tags/v2.0.0/schema/tfaction-root.json
```

```json title="renovate.json"
{
  "extends": [
    "github>suzuki-shunsuke/renovate-config:yaml-language-server#3.3.1"
  ]
}
```
