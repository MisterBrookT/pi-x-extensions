# Plans

Load `-e ./todo/index.ts`. The `update_plan` tool replaces the whole plan. `/todo` shows it. `/todo off` hides the widget, removes the tool from the active list and stops reminders. `/todo on` restores it. These switches do not erase session history.

```json
{
  "explanation": "Review follows the build.",
  "plan": [
    {"step": "Build", "status": "in_progress", "job": "1"},
    {"step": "Review", "status": "pending", "after": [1]}
  ]
}
```

Steps are numbered from 1. `after` lists prerequisites, not commands to schedule. Duplicate references collapse. Missing steps, self references and cycles are errors. Keep finished steps as `completed`; `{"plan":[]}` clears the plan.

The widget shows progress and one current step. Like [Pi’s todo example](../THIRD_PARTY_NOTICES.md), the extension restores successful tool results on the active branch. If compaction drops the latest plan, Pi sees a reminder in model context, not another stored message. No separate database.

With the optional [job extension](../job/README.md), a matching completion or failure at the end of a request adds a step reminder to that request. No extra wake, automatic status change or job launch. Job IDs are local to the running extension; restored plans do not subscribe to old jobs.
