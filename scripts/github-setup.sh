#!/usr/bin/env bash
# Applies the repository's protections and settings on GitHub. Safe to run again: it updates what is already there.
#   bash scripts/github-setup.sh [owner/name]      (needs gh, signed in as an admin of the repository)
set -euo pipefail

REPO="${1:-Blitframe/blitframe-ae-plugin}"
GH_ACTIONS_APP=15368 # GitHub Actions' app id, so the required checks must come from this repository's workflows
ADMIN_ROLE=5         # the repository admin role, the only one that may push to main without a pull request

api() { gh api -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' "$@"; }
step() { printf '\n== %s\n' "$1"; }
# Features GitHub offers private repositories only with Advanced Security. Run this script again once the repository is public.
later() {
  local what="$1"
  shift
  "$@" >/dev/null 2>&1 || printf '   not yet: %s needs a public repository\n' "$what"
}

step 'Merging: squash only, branches deleted after merge, no wiki or projects'
api -X PATCH "repos/$REPO" --input - >/dev/null <<'JSON'
{
  "has_wiki": false,
  "has_projects": false,
  "has_discussions": false,
  "allow_merge_commit": false,
  "allow_rebase_merge": false,
  "allow_squash_merge": true,
  "squash_merge_commit_title": "PR_TITLE",
  "squash_merge_commit_message": "PR_BODY",
  "delete_branch_on_merge": true,
  "allow_update_branch": true,
  "allow_auto_merge": false
}
JSON

step 'Security: secret scanning with push protection, Dependabot alerts and fixes; CodeQL and private reporting once public'
api -X PUT "repos/$REPO/vulnerability-alerts" >/dev/null
api -X PUT "repos/$REPO/automated-security-fixes" >/dev/null
later 'secret scanning with push protection' api -X PATCH "repos/$REPO" --input - <<'JSON'
{ "security_and_analysis": { "secret_scanning": { "status": "enabled" }, "secret_scanning_push_protection": { "status": "enabled" } } }
JSON
later 'private vulnerability reporting' api -X PUT "repos/$REPO/private-vulnerability-reporting"
later 'CodeQL' api -X PATCH "repos/$REPO/code-scanning/default-setup" --input - <<'JSON'
{ "state": "configured", "languages": ["javascript-typescript", "actions"], "query_suite": "default" }
JSON

step 'Releases: immutable once published (files and tag locked, signed by GitHub)'
api -X PUT "repos/$REPO/immutable-releases" >/dev/null

step 'Actions: read-only token by default, pinned actions from GitHub and trufflehog only, outside contributors need approval'
api -X PUT "repos/$REPO/actions/permissions/workflow" --input - >/dev/null <<'JSON'
{ "default_workflow_permissions": "read", "can_approve_pull_request_reviews": false }
JSON
api -X PUT "repos/$REPO/actions/permissions" --input - >/dev/null <<'JSON'
{ "enabled": true, "allowed_actions": "selected", "sha_pinning_required": true }
JSON
api -X PUT "repos/$REPO/actions/permissions/selected-actions" --input - >/dev/null <<'JSON'
{ "github_owned_allowed": true, "verified_allowed": false, "patterns_allowed": ["trufflesecurity/trufflehog@*"] }
JSON
later 'approval for outside contributors' api -X PUT "repos/$REPO/actions/permissions/fork-pr-contributor-approval" --input - <<'JSON'
{ "approval_policy": "all_external_contributors" }
JSON

step 'Environment "release": its signing secrets reach workflows on main and v* tags only'
api -X PUT "repos/$REPO/environments/release" --input - >/dev/null <<'JSON'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
if ! api "repos/$REPO/environments/release/deployment-branch-policies" --jq '.branch_policies[].name' | grep -qx main; then
  api -X POST "repos/$REPO/environments/release/deployment-branch-policies" -f name=main -f type=branch >/dev/null
fi
if ! api "repos/$REPO/environments/release/deployment-branch-policies" --jq '.branch_policies[] | select(.type == "tag") | .name' | grep -qx 'v*'; then
  api -X POST "repos/$REPO/environments/release/deployment-branch-policies" -f name='v*' -f type=tag >/dev/null
fi

ruleset() {
  local name="$1" body="$2" id
  id="$(api "repos/$REPO/rulesets" --jq ".[] | select(.name == \"$name\") | .id")"
  if [ -n "$id" ]; then
    api -X PUT "repos/$REPO/rulesets/$id" --input - >/dev/null <<<"$body"
  else
    api -X POST "repos/$REPO/rulesets" --input - >/dev/null <<<"$body"
  fi
}

step 'Ruleset "main": pull requests with passing checks, linear history, no force-push or deletion; admins may push directly'
ruleset main "$(cat <<JSON
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "bypass_actors": [{ "actor_id": $ADMIN_ROLE, "actor_type": "RepositoryRole", "bypass_mode": "always" }],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true,
        "allowed_merge_methods": ["squash"]
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "check", "integration_id": $GH_ACTIONS_APP },
          { "context": "secrets", "integration_id": $GH_ACTIONS_APP }
        ]
      }
    }
  ]
}
JSON
)"

# Restricting updates also restricts creating a tag, so admins bypass it to push a release tag; once released, the tag is locked
# by immutable releases whoever pushes.
step 'Ruleset "release tags": only admins create v* tags; nobody else moves or deletes one'
ruleset 'release tags' "$(cat <<JSON
{
  "name": "release tags",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "bypass_actors": [{ "actor_id": $ADMIN_ROLE, "actor_type": "RepositoryRole", "bypass_mode": "always" }],
  "rules": [{ "type": "deletion" }, { "type": "non_fast_forward" }, { "type": "update" }]
}
JSON
)"

printf '\nDone. Still to do by hand, once: the signing secrets of the "release" environment:\n'
printf '  gh secret set BLITFRAME_SIGN_CERT_BASE64 --env release --repo %s < certificate.base64\n' "$REPO"
printf '  gh secret set BLITFRAME_SIGN_PASSWORD --env release --repo %s\n' "$REPO"
