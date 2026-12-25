# Automations (`automations/<name>/automation.md`)

**Automations** connect a Software Factory to external events, schedules, and alerts, pairing trigger rules in YAML frontmatter with the Markdown instructions dispatched when a trigger fires.

- **Path:** `automations/<name>/automation.md`
- **Schema:** [`schemas/automation.schema.json`](../schemas/automation.schema.json)
- **Specification:** [`SPEC.md` §3, §4, & §5.4](../SPEC.md#54-automations-automationsnameautomationmd)

---

## Example

```markdown
---
displayName: Ready Issue Intake
triggers:
  - provider: github
    event: issue_labeled
    filter:
      repos:
        - acme-eng/storefront
        - acme-eng/payments-api
      labels:
        in:
          - factory-ready
---
Pick up the labeled GitHub issue and guide it through the Factory blueprint.
Link any resulting specification or pull request back to the issue.
```

---

## Overview

- **Event, webhook, and cron triggers:** Automations can listen to code forges and issue trackers (such as GitHub, GitLab, Linear, Jira, or Slack), custom [`webhooks`](./webhooks.md), or UTC cron schedules.
- **Scoped filters:** Optional filters narrow which repositories, labels, teams, or payload fields start a run so routine noise is ignored.
- **Dispatch target:** An automation sends work either to a [`worker`](./workers.md) (defaulting to the Foreman) or directly into a [`blueprint`](./blueprints.md) stage.
- **Shared automations:** An automation can inherit from an imported shared automation via `extends: <alias>/<name>` or override one in place with a direct-import override at `automations/@<alias>/<name>/automation.md`. See [Hosting your own shared Factory components](../SPEC.md#hosting-your-own-shared-factory-components).

## Further reading

For supported event providers, filters, and scheduling details as implemented within Warp Factories, see [Factory Automations](https://docs.warp.dev/factories/automations/) and [Events and filters for factory automations](https://docs.warp.dev/factories/automation-triggers/) in the Warp documentation.
