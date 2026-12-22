# Questions

Load `-e ./question/index.ts` in Pi’s interactive terminal. The `question` tool waits for your choice. It never answers for you. Do not load another tool named `question` at the same time.

```json
{
  "question": "Which format?",
  "context": "The output goes into a spreadsheet.",
  "options": [{"label":"CSV","description":"One row per entry"},{"label":"JSON"}]
}
```

You can also type your own answer. Empty input or Esc in the input box returns to the options. A single choice goes back to the model immediately.

For a group, send `questions` instead, with one to three objects like the example and a unique `header` on each. Each question takes one to eight distinct choices. For two or three questions, review the responses, edit any of them, then submit. Esc while editing a choice keeps its previous value. Cancelling the group or stopping the tool returns no answers.

Pi’s [question and questionnaire examples](../THIRD_PARTY_NOTICES.md) use custom components. This tool uses Pi’s select and input dialogs with a shared cancellation signal. Freeform input is normalized to a single line. Submitted answers become part of the session; do not enter secrets.
