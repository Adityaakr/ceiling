# Deploying the Ceiling web app

The web app is static: `app/build.mjs` writes one HTML page (about 280 KiB, script and styles inlined) plus `guide.html`, `404.html`, `og-card.png`/`.svg`, `robots.txt`, `llms.txt` and `.well-known/{agent-card,mcp}.json`. It has no server routes, SSR, middleware, image optimisation or cron. The browser reads X Layer over JSON-RPC (`https://rpc.xlayer.tech`) and checks the Railway gateway `/health` once, when the Connect page opens. It does not poll, so serving the page costs no server CPU on either host.

| Host | URL | Config | Command |
| --- | --- | --- | --- |
| Cloudflare Workers static assets (free plan) | `https://ceiling-cover.08quant.workers.dev` | [`wrangler.jsonc`](../wrangler.jsonc), `_headers` written by the build | `npm run deploy:cf` |
| Vercel (Hobby) | `https://ceiling-cover.vercel.app` | `vercel.json` written by the build | `node app/build.mjs deployments/xlayer-mainnet.json out/ceiling.html --vercel out/vercel`, then deploy `out/vercel` to the `ceiling-cover` project with the Vercel CLI |
| DeWEB (TapeKit, on chain) | `https://3-2-499.tapekit.org/` | [DEWEB.md](DEWEB.md) | `npm run deweb` |

## Cloudflare

`wrangler.jsonc` declares an assets-only Worker: it has no `main` script, so no Worker code runs on a request. Static asset requests are free and unlimited on the Workers free plan, and they do not count against the 100,000 requests a day or the 10 ms CPU limit. The largest file is `index.html` at about 280 KiB, well under the 25 MiB per-asset limit. Unknown paths serve `404.html` with status 404 (`not_found_handling: "404-page"`), and `/guide` serves `guide.html` (`html_handling: "auto-trailing-slash"`).

```sh
npx --yes wrangler@4.173.1 login   # once per machine; opens a browser
npm run preview:cf                 # build, then serve on http://localhost:8787 with wrangler dev
npm run deploy:cf                  # build, then deploy to workers.dev
```

`npm run build:cf` writes the bundle to `out/cloudflare/` (git-ignored). It sets the absolute links in `og:url`, `og:image`, `robots.txt`, `llms.txt` and the `.well-known` manifests to `https://ceiling-cover.08quant.workers.dev` unless `CEILING_SITE_URL` names another origin, such as a custom domain.

## Environment variables

The page needs none: the build reads every address from `deployments/xlayer-mainnet.json` and has no secrets. These are optional:

| Name | Used by | Purpose |
| --- | --- | --- |
| `CEILING_SITE_URL` | `app/build.mjs` | Origin written into the absolute links of a hosted bundle (`--site` overrides it) |
| `CLOUDFLARE_API_TOKEN` | `wrangler` | Deploy without `wrangler login`, such as from CI |
| `CLOUDFLARE_ACCOUNT_ID` | `wrangler` | Choose the account when the token can reach more than one |

The agent gateway, keepers and x402 service stay on Railway and are unchanged; their variables are listed in [`.env.example`](../.env.example).
