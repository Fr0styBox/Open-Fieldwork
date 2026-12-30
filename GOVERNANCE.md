# Governance

This page says who makes decisions in Open Fieldwork and how that can change. It is short because the project is young.

## Roles

**Contributors** are everyone who opens an issue, answers a question, improves the documentation or sends a pull request.

**Maintainers** can merge pull requests. They review changes, sort issues, publish releases, handle
[security reports](SECURITY.md) and apply the [code of conduct](CODE_OF_CONDUCT.md).

**The lead maintainer** is a maintainer who also owns the repository and its settings, and decides when the maintainers
cannot agree.

## Current maintainers

| Maintainer                                 | Role            |
| ------------------------------------------ | --------------- |
| [@niyasnext](https://github.com/niyasnext) | Lead maintainer |

The project has one maintainer today. Finding a second one is a priority: a project should not depend on one person.

## How decisions are made

- **Small changes** (fixes, tests, documentation) need one maintainer's approval.
- **Larger changes** (a new feature, a new dependency, a change to the database schema or the public API) start with an
  issue, so that people can comment before anyone writes the code. Silence for a week counts as agreement.
- **Changes that break existing installations**, or that alter the license, this page or the project's scope, stay open
  for comments for at least two weeks.
- Maintainers look for agreement first. If there is none, the lead maintainer decides and writes down the reason in the
  issue.

What the project covers is described in the [product overview](docs/product/overview.md) and the [roadmap](ROADMAP.md).

## Becoming a maintainer

There is no fixed number of contributions. A maintainer invites someone who has, over a few months:

- sent several good pull requests, or reviewed other people's with care;
- shown sound judgment about security, money and people's data;
- been helpful and respectful to others.

You are welcome to say that you are interested. If the other maintainers have no objection within a week, you are added
to the table above.

A maintainer who has not been active for six months is listed as former, and can return by asking. A maintainer who
breaks the code of conduct can be removed by the others.

## If the project loses its maintainers

The license allows anyone to carry on with a fork. Should the lead maintainer stop, they will try to hand the repository
to an active maintainer or contributor first, and say so in the README.
