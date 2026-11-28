# Contributing

Thanks for contributing to **Smart Student Task Hub** (SE-2026). This guide explains how the MASHAB team works.

We follow **Scrum** in Azure DevOps (organization `mogrossm`): one-week sprints with sprint planning, a daily scrum, a review and a retrospective. The backlog is organized as Epic → Feature → User Story → Task.

## Before you start

1. Find the **User Story** or **Task** in Azure Boards for the change, in the current sprint. If there isn't one, create it under the right Feature and Epic.
2. Assign it to yourself and move it to **In Progress** (Committed).
3. Install the secret-scanning commit hook once: `pip install pre-commit && pre-commit install` (see [Secrets and environment variables](README.md#secrets-and-environment-variables)).

## Branches

`main` is always stable and is only changed through pull requests.

Name branches `<type>/<story-number>-<short-description>`, where the story number is the **User Story number from the Azure Boards tree** (for example `1.4.1`, not the `AB#` id):

| Type | Use for |
|---|---|
| `feature/` | New functionality |
| `fix/` | Bug fixes |
| `docs/` | Documentation only |
| `chore/` | Tooling, config, dependencies |
| `refactor/` | Code changes that don't change behaviour |
| `test/` | Adding or improving tests |

Example: `feature/1.4.1-docker-compose` (User Story 1.4.1, AB#246)

**Every branch and every pull request belongs to exactly one User Story.** Do not mix several Stories in one branch. A big Story may be split into a few branches and PRs (for example the API and the screen): give them all the same story number, such as `feature/4.1.3-summary-widgets` and `feature/4.1.3-summary-widgets-ui`.

## Commits

We follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>): <short summary>

<optional body: what and why>

Related to AB#<work-item-id>
```

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`, `ci`.
- Suggested scopes: `extension`, `backend`, `frontend`, `db`, `ai`, `infra`, `docs`.
- Keep the summary under ~72 characters and in the imperative mood ("add", not "added").
- `Related to AB#<id>` links the commit to the Azure Boards work item. Use `Related to`, not `Closes`: work items are closed by hand, see [Closing work items](#closing-work-items).

Example:

```
feat(auth): issue JWT on student sign-in

Related to AB#188
```

## Pull requests

1. Keep PRs small and focused on **one work item** (one User Story). A big change is split into several PRs, so that a problem in one part does not block the rest and each PR can be reviewed and reverted on its own.
2. Fill in the [PR template](.github/pull_request_template.md). In the description write `Related to AB#<id>` (not `Closes` or `Fixes`): the work item is closed by hand after the merge, see [Closing work items](#closing-work-items).
3. **Declare AI assistance in the PR description** (for example: "AI-assisted: written with Claude, reviewed and run by me"). You are responsible for every line: run it and read it before you open the PR.
4. Run the tests and make sure they pass (and, once CI exists, that it passes too).
5. Merging needs an approval from a **team lead** (see [Who reviews](#who-reviews)).
6. A new commit pushed after an approval **dismisses it**, and the review is requested again. Update the branch with `main` before asking for the review, and do not push more commits once it is approved. If `main` moves on after an approval and you have to update the branch, that is a new commit too: ask for the review again.
7. Resolve all review comments before merging.
8. Prefer **squash merge**, and delete the branch afterwards.

## Code review

### Who reviews

Only the two team leads, **Elkana and Moshe**, approve merges. By agreement, Elkana reviews the PRs of Bnaya and Moshe, and Moshe reviews the PRs of Elkana and Shoham. Nobody approves their own PR. GitHub does not enforce who reviews whom: both leads are code owners of everything, so an approval from either of them (except the PR's own author) is accepted. Anyone in the team may comment on any PR, but only a team lead's approval counts: `main` requires a review from a code owner (see [`.github/CODEOWNERS`](.github/CODEOWNERS)).

### What reviewers check

- The change does what the work item and its acceptance criteria describe.
- The code is readable and consistent with the rest of the project.
- Tests cover the change, and the reviewer runs them.
- Documentation (README, `docs/`, ADRs) is updated where needed.
- The PR is limited to one work item.

Be kind and specific, and explain the reason behind a suggestion.

## Architecture decisions

Significant technical decisions (language, framework, database, hosting, major patterns) are recorded as an ADR in [`docs/adr/`](docs/adr/). Copy [`template.md`](docs/adr/template.md), give it the next number, and open a PR for discussion.

## Definition of Done

A work item is done when:

- [ ] The code is merged into `main`.
- [ ] Tests are written and passing.
- [ ] The code has been reviewed and approved by a team lead.
- [ ] Documentation is updated.
- [ ] The work item is closed in Azure Boards.

The full definition is in the project wiki (Definition of Done).

## Closing work items

- **Tasks:** the developer closes a Task as soon as its work is done, even before the PR is merged, with a short comment that links the PR.
- **User Stories:** the developer closes the User Story only **after its PR is merged** to `main`.
- **Sprints:** the team lead closes the Sprint.
