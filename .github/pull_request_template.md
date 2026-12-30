## What and why

<!-- What does this change do, and why? Link the issue it resolves, for example "Closes #123". -->

## How it was tested

<!-- The commands you ran and what you checked by hand. UI changes: before and after screenshots, desktop and phone width. -->

## Checklist

- [ ] The change does one thing; unrelated clean-ups are in their own pull request.
- [ ] `pnpm check` and `pnpm build` pass.
- [ ] `pnpm test:integration` passes, if API, database, file storage or email behavior changed.
- [ ] New behavior has a test, and `docs/` describes it.
- [ ] A schema change comes with a **new** migration; no existing migration was edited.
- [ ] Business rules, money and permissions are enforced in `apps/api`, not only in the web app.
- [ ] No secrets, real customer data or material I have no right to contribute.
- [ ] I have read, tested and take responsibility for every line, including any an AI tool helped write.
- [ ] Every commit is signed off (`git commit -s`), see [CONTRIBUTING.md](https://github.com/niyasnext/Open-Fieldwork/blob/main/CONTRIBUTING.md#sign-off-dco).
