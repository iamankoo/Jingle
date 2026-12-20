# Entry proxy (OD-35)

`Caddyfile` is the routing for launch. Nothing is deployed.

Local check, in the Codespace, with the dev dependencies and server processes running and
`CLIENT_IP_XFF_POSITION=1` for the HTTP API:

```sh
JINGLE_PUBLIC_API_MODE=real npm run build -w apps/web
docker run -d --name jingle-entry --network host \
  -v "$PWD/infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$PWD/apps/web/dist:/srv/jingle:ro" caddy:2.10-alpine
cd apps/web && npx playwright test -c playwright.entry.config.ts
docker rm -f jingle-entry
```
