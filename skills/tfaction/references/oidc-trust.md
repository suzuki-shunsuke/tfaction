---
sidebar_position: 1450
---

# Restricting OIDC Trust to Trusted Workflows

This page describes a recommended configuration for protecting the IAM Roles, Service Accounts, and secrets used with tfaction.
It is not required.
tfaction does not assume it and works with any OIDC configuration.
Building it takes effort, and many users don't need to go this far.
Read it if you want to keep credentials away from people who can open pull requests but whom you don't fully trust.

## Why

- `terraform plan` runs for pull requests, on the `pull_request` event, and evaluates the Terraform configuration changed in the pull request.
- In many configurations, including the default of [terraform-aws-tfaction](https://github.com/suzuki-shunsuke/terraform-aws-tfaction), anyone who can push a branch to the repository can rewrite the workflow on the branch and assume the plan IAM Role (or more) directly.
  Workflow runs for pull requests from forks usually get neither secrets nor OIDC tokens, so this applies to people who can push to the repository: members you want to limit, or compromised accounts.
- Repository and environment secrets are available to every workflow in the repository. You can't restrict them per workflow.
- Restricting a role to a branch, such as the default branch, allows every workflow on the branch to assume it, including workflows that may handle untrusted input, such as `pull_request_target`, `issue_comment`, `workflow_dispatch`, and `schedule`.
  The `job_workflow_ref` claim of the OIDC token lets you restrict a role to a specific reusable workflow.

## The recommended configuration

1. Store secrets in AWS Secrets Manager, AWS KMS, or similar services, and control access to them with OIDC instead of GitHub Secrets.
   See [Handling Secrets](secret.md) and [Secure Commits and PR Creation with CSM Actions](csm-actions.md).
2. Restrict the OIDC trust of each IAM Role or Service Account to trusted reusable workflows with `job_workflow_ref`.
3. Put the trusted reusable workflows on a protected branch, guarded by branch rulesets (required reviews) and CODEOWNERS.

Call a trusted reusable workflow with the branch specified:

```yaml
jobs:
  plan:
    uses: my-org/my-repo/.github/workflows/wc-plan.yaml@main
```

Don't call it as `uses: ./.github/workflows/wc-plan.yaml`.
A local reusable workflow runs from the same commit as the caller, which is the pull request's commit on `pull_request`, and `job_workflow_ref` becomes `my-org/my-repo/.github/workflows/wc-plan.yaml@refs/pull/<number>/merge`.
You can't trust it.

## Notes on job_workflow_ref

`job_workflow_ref` identifies only the called reusable workflow: its repository, path, and ref.
It doesn't identify the caller.
Someone who can push a branch can rewrite the caller workflow on the branch and call your trusted reusable workflow from a pull request.
`ref` and the other claims describe the caller.

- Restrict the repository too, with `repository_id` (or `sub`). Other repositories may be able to call the same reusable workflow.
- Apply roles: restrict `ref` to the default branch (for example `refs/heads/main`) in addition to `job_workflow_ref`, so that the apply workflow can't get the role when it is called from a pull request.
  With both conditions, other workflows on the default branch can only use the role by calling the trusted apply workflow, and such callers are on the default branch, so they have been reviewed and merged.
  If you also want to restrict the event, note that AWS doesn't support `event_name` as a condition key. You need to [customize the `sub` claim](https://docs.github.com/en/actions/reference/security/oidc) to include it.
- Plan roles: tfaction uses the plan configuration (`terraform_plan_config`, or `tfmigrate_plan_config` for tfmigrate) not only for pull requests but also for all jobs other than apply, such as [drift detection](drift-detection.md) and plans run by `workflow_dispatch`.
  List every reusable workflow that uses the plan role, and allow their events and refs in `sub` (for example `pull_request` and the default branch).
  You can't restrict plan roles by `ref`, because the plan for a pull request runs with the pull request's ref.
  So a trusted plan workflow must not rely on anything but what it is meant to evaluate, such as the Terraform configuration: not on the inputs and secrets passed by the caller, and not on actions and scripts in the pull request's commit.
  Don't run actions (`uses: ./.github/actions/...`) or scripts from the checked out pull request.
- Give roles that trust plan workflows only permissions you can accept being used by the author of a pull request, and don't let apply roles trust plan workflows.
  An OIDC token issued in a plan job can be used for any role that trusts the plan workflow's `job_workflow_ref`.
  This includes other roles used in plan jobs, such as the role for the KMS key of a CSM Actions client or a role reading the private key of tfaction's GitHub App.

## Examples

### AWS

AWS supports `job_workflow_ref`, `ref`, and `repository_id` as condition keys directly.
See [the condition keys for GitHub](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html).
IAM [requires a condition on `sub`](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html) whose value isn't only a wildcard.

The trust policy of a plan role:

```json
{
  "Effect": "Allow",
  "Principal": {
    "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
  },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:repository_id": "123456789",
      "token.actions.githubusercontent.com:job_workflow_ref": [
        "my-org/my-repo/.github/workflows/wc-plan.yaml@refs/heads/main",
        "my-org/my-repo/.github/workflows/wc-drift-detection.yaml@refs/heads/main"
      ]
    },
    "StringLike": {
      "token.actions.githubusercontent.com:sub": "repo:my-org/my-repo:*"
    }
  }
}
```

This `sub` allows every ref and event of the repository, including pull requests and the default branch, both of which run plans.
`job_workflow_ref` restricts which workflows can use the role.

The trust policy of an apply role:

```json
{
  "Effect": "Allow",
  "Principal": {
    "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
  },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": "repo:my-org/my-repo:ref:refs/heads/main",
      "token.actions.githubusercontent.com:repository_id": "123456789",
      "token.actions.githubusercontent.com:ref": "refs/heads/main",
      "token.actions.githubusercontent.com:job_workflow_ref": "my-org/my-repo/.github/workflows/wc-apply.yaml@refs/heads/main"
    }
  }
}
```

Match `sub` to the subject format of your repository.
Repositories created after July 15, 2026 (and some others) use [the immutable format](https://docs.github.com/en/actions/reference/security/oidc) `repo:OWNER@OWNER-ID/REPO@REPO-ID:...`.
`repository_id` doesn't depend on the format.

#### terraform-aws-tfaction

The default trust conditions of [terraform-aws-tfaction](https://github.com/suzuki-shunsuke/terraform-aws-tfaction) differ from this configuration.
The plan roles can be assumed from any branch and workflow of the repository (`repo:<repo>:*`), and the apply roles from any workflow on the main branch.
You can override them with the variables `assume_role_policy_pr_conditions` and `assume_role_policy_main_conditions`.
If your repository uses the immutable subject format, pass the `repo` variable in the format `OWNER@OWNER-ID/REPO@REPO-ID` or override the conditions.
To restrict roles by `job_workflow_ref`, you need to override the conditions either way.

### Google Cloud

On Google Cloud, which Service Account a token can impersonate is decided by the Service Account's IAM binding, not by the provider's attribute condition.
The condition applies only to the provider the token is exchanged through, while a `principalSet` covers the whole pool.
tfaction takes the provider from its configuration (`gcp_workload_identity_provider`), which a pull request can change, so the author of a pull request can choose any provider in the pool.

Map the claims you use to attributes:

```
google.subject=assertion.sub
attribute.repository_id=assertion.repository_id
attribute.ref=assertion.ref
attribute.job_workflow_ref=assertion.job_workflow_ref
```

Bind each Service Account to its workflows:

```sh
gcloud iam service-accounts add-iam-policy-binding terraform-apply@my-project.iam.gserviceaccount.com \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/tfaction-apply/attribute.job_workflow_ref/my-org/my-repo/.github/workflows/wc-apply.yaml@refs/heads/main"
```

We recommend a separate pool for apply, with only a provider that accepts the apply workflow of this repository on the default branch:

```
assertion.repository_id == '123456789' &&
assertion.ref == 'refs/heads/main' &&
assertion.job_workflow_ref == 'my-org/my-repo/.github/workflows/wc-apply.yaml@refs/heads/main'
```

If plan and apply providers share a pool, every provider in the pool, including ones used for other purposes, must reject the apply workflow except the apply provider, which accepts it only from this repository's default branch.
Otherwise a token of the apply workflow called from a pull request can pass through a provider that doesn't check `ref` and match the apply Service Account's binding.

Whether or not you separate the pools, also restrict the repository (`assertion.repository_id`) in every provider that may accept the plan workflow, including the providers of the pool for plan.
The plan Service Account's binding checks only `job_workflow_ref`, so without it a token of the plan workflow called from another repository could impersonate the plan Service Account.

See [Workload Identity Federation with deployment pipelines](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines).

## What this protects and what it doesn't

- Protected now: apply credentials and secrets that aren't passed to plan workflows.
  A pull request author can't get them directly by rewriting workflows, and other workflows on the default branch can't get them directly either (only by calling the trusted workflow).
  Applying a forged plan file with apply credentials depends on the review requirement described in [Plan files](#plan-files).
- Never protected: the permissions of the plan role.
  A plan job evaluates the pull request's Terraform configuration with the plan credentials, so the author of a pull request can use the plan role's permissions through ordinary providers and data sources.
  For example, if the plan role has `s3:GetObject` on the bucket of [plan files](plan-file-s3.md), a pull request can add a data source reading other pull requests' plan files.
  This doesn't change with this configuration.
  Keep the permissions of the plan role minimal.
- Not protected yet: there are still ways to run arbitrary code in a plan job through files changed in a pull request.
  For example, tfaction reads its configuration (`tfaction.yaml` and so on) from the pull request, so a pull request can disable the [provider allowlist](provider-allowlist.md).
  A pull request's `aqua.yaml` and tflint plugins can also be used.
  There is currently no way to prevent a pull request from changing tfaction's configuration, and no countermeasure against the others.
  These work in plan jobs, which run before review, and reach the roles and secrets used in plan jobs (the plan role, the role of a CSM Actions client, and so on) and the OIDC token of the plan workflow.
  Closing these paths is a goal for the future.

## Plan files

apply takes the plan file (or, when [plan files are stored in S3](plan-file-s3.md), the metadata file with the location and hash of the plan file) from the artifacts of the latest run of the plan workflow for the pull request's head commit, by the artifact's name.
If someone can run arbitrary code through files changed in a pull request (the workflow, tfaction's configuration, or the paths above), they can upload a forged plan file, even in a run of the unmodified trusted plan workflow, by replacing it before the upload.

Whatever the path, the change stays in the pull request's head commit.
So require reviews on the base branch with a branch ruleset, and enable "Dismiss stale pull request approvals when new commits are pushed", so that reviewers notice the change before merging.
Don't rely on tfaction [dismissing approvals after plan](dismiss-approval-before-plan.md): it is done by the plan action, which doesn't run when the workflow is rewritten.
