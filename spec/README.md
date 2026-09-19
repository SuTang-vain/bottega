# The Agent App specification

- [`agent-app.md`](agent-app.md) — the specification: the package, the
  manifest, the three kinds, publishing, installing, state, security.
- [`agent-app-1.schema.json`](agent-app-1.schema.json) — the manifest's JSON
  Schema, published at `https://bottega.botiverse.build/schema/agent-app-1.json`.

It lives here until it has a site of its own. Bottega is the reference host;
`apps/install` is the reference implementation of §7–§9, and every
`apps/*/agent-app.json` in this repository is a package that follows it.
