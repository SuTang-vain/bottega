# The Agent App specification

- [`agent-app.md`](agent-app.md) — the specification: the package, the
  manifest, the three kinds, publishing, installing, state, security.
- [`agent-app-1.schema.json`](agent-app-1.schema.json) — the manifest's JSON
  Schema. Where it will be published is not decided; nothing names an address.

It lives here until it has a site of its own. Bottega is the reference host;
`framework/install` is the reference implementation of §7–§9, and every
`apps/*/agent-app.json` in this repository is a package that follows it.
