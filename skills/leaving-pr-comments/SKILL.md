---
name: leaving-pr-comments
description: Format GitHub PR comments, review replies, and dismissal notes posted on the user's behalf. Use whenever posting a top-level PR comment, inline review comment, or review thread reply on GitHub.
user-invocable: false
---

# Leaving PR Comments

Prefix every agent-authored comment left on the user's behalf with this GitHub
note callout:

```md
> [!NOTE]
> 🤖 **<model> responding on behalf of <user>**

Actual comment starts here.
```

Use the human-readable name of the model that wrote the comment, as reported
by Droid's runtime context or `team_models` / `office_whoami` in Droid
Office, and the user's name or GitHub login. Treat models reported by Droid
as public by default; do not omit or replace a known model name because it is
newer than your training cutoff or unfamiliar.

Write `Factory Droid` only when Droid does not expose a model name. Do not
guess or substitute another model's name.

Before posting, check the entire comment, including quoted text and
attachments, for secrets and private details.

Keep the attribution inside the note and the actual reply outside it. The
context line must start with the robot emoji. Do not add a horizontal rule,
Setext underline, heading, signature footer, or a second attribution.

Apply this format to top-level PR comments, inline review comments, replies to
bots or reviewers, and written explanations used before resolving or
dismissing feedback. Do not add it to PR descriptions, commit messages, or text
the user explicitly asked to post verbatim without attribution.

Write the comment itself in a direct style:

- Lead with the conclusion.
- Cite the relevant code, behavior, check, or reproduction.
- Keep it concise and avoid filler, canned thanks, or status narration.
- Distinguish verified facts from judgment.

Preview the final Markdown before posting so quoting and blank lines render as
shown, and post from a temp file (`--body-file`) so quoting does not corrupt
the callout. After posting, verify that GitHub returned the comment or review
URL. Resolve a review thread only after its response was posted successfully.
