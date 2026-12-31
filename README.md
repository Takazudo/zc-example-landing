# Orrery

[Orrery](https://zc-example-landing.zudolab.dev) demonstrates a fictional team calendar. The pricing switch remembers a billing preference locally. Signup and contact forms are simulations. There is no payment or account creation on the public site. The separate [editor](https://zc-example-landing-cms.zudolab.dev/signin) requires team access.

The English source, catalog, six WebP illustrations and local pack come from [demo-landing at c171ae9](https://github.com/Takazudo/zudo-composer/tree/c171ae96b60e0f379b7e7994b073509edd1a2c9a/packages/demo-landing). See LICENSE and images-src/manifest.json. Keep the original demo independent. The public repository contains the reviewed initial fixture only. Preserve live edits and history in the hosted stores.

The host owns routes, mappings and templates in site-project.ts. Run `pnpm exec zudo-composer generate` after structural changes and inspect the generated diff. The build never imports data into live storage. To reproduce the candidate manifest after building, run the following and compare its output with seed-manifest.json.

```sh
node --input-type=module -e 'import {describeSeed} from "./dist/initialize.mjs"; console.log(JSON.stringify(await describeSeed(), null, 2))'
```

## Local verification

Use Node 26.15.0 and pnpm 12.30.1. With actionlint 1.7.9 and Chromium available, run the following in order.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm test:local
pnpm test:browser
pnpm cf:check
pnpm actionlint
```

Install the Chromium build for Playwright with `pnpm exec playwright install chromium` if a system Chromium is unavailable. All browser requests in the suite use local fixtures. The [host contract](docs/host-contract.md) describes what each step exercises. Read the [operations guide](docs/operations.md) before approving a release.
