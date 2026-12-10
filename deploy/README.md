# Deploy Arkade Heroes on Mutinynet

## Deployments from main

The [CI workflow](../.github/workflows/ci.yml) requests a Dokploy deployment after the repository gate and Docker build pass for a push to `main`. It checks that the tested commit is still at the tip of `main`, then forwards the push event. Dokploy builds its configured source branch. Check Dokploy’s deployment log for the build result after it accepts the request.

Store the application’s deploy URL as the repository Actions secret `DOKPLOY_DEPLOY_WEBHOOK_URL`. Keep **Auto Deploy** enabled in Dokploy so its endpoint accepts requests. Disable the separate push webhook in the GitHub repository settings when switching to Actions as the trigger.

Configure the host for `heroes.mutinynet.arkade.sh` to build the root `Dockerfile` using the repository root as the build context on every push to `main`. The build uses Node 24, the pnpm version in `package.json`, and the committed lockfile. The resulting image runs the coordination server and serves the built page, `/world.json`, and `/api` on the same origin. Route HTTPS traffic for the host to container port `5310`.

Attach one persistent volume at `/data`. It holds `heroes.sqlite` and any SQLite sidecar files. The process runs as the `node` user, UID and GID `1000`. Give that user write access to the mounted directory. The image prepares `/data` for a new named volume.

## Runtime configuration

| Variable | Value or default | Secret |
| --- | --- | --- |
| `PORT` | `5310`. If you override it, route traffic to the new port. | No |
| `HEROES_WEB` | `dist`, relative to the app directory. Leave the image default to serve the built page. | No |
| `HEROES_MANIFEST` | `../../deploy/mutinynet/manifest.json`, relative to the app directory. Leave the image default for Mutinynet. | No |
| `HEROES_DB` | `/data/heroes.sqlite`. Keep the database under `/data`. | No |
| `HEROES_TICK_MS` | `2000`, the interval between coordination ticks in milliseconds. | No |
| `HEROES_PUBLISHER_KEY_FILE` | Path to the publisher key supplied by the host as a read-only secret file readable by UID `1000`. | Secret file |
| `HEROES_PUBLISHER_KEY` | Publisher's hex key supplied through a runtime secret variable instead of the file. If both are set, this value takes precedence. | Yes |

Supply the publisher key at runtime. The server signs renewals of the world's lane, stock, pool and Forge coins with it. It keeps submitted Forge purchases' signed checkpoints in SQLite so finalization can continue after a restart. Give the funding wallet key to the genesis command only. The funding wallet also holds the lane treasury. Keep both keys out of the repository, build context and build arguments.

The image checks `GET /api/ready` on `127.0.0.1:$PORT` every 10 seconds, with a 3-second timeout and a 30-second startup period. HTTP 200 means the server has opened the world and its readiness checks are passing. Check `warnings` for conditions that can leave the public world online while a feature is unavailable. Route `/api/ready` to the same server if the host also checks readiness.

## Operator console

The image binds the console to `0.0.0.0:5311` inside the container. Keep Dokploy's public game domain on port `5310`. For direct console access, map `5311` to the same port on a trusted interface and open `http://<host-ip>:5311/`. The console is token-free, so restrict access to your private network. Set `HEROES_ADMIN_HOST=127.0.0.1` to limit the listener to container loopback.

To open the console on its own domain, point a Dokploy domain at port `5311` and set `HEROES_ADMIN_TOKEN` to a random value of at least 32 characters. The browser then asks for user `operator` and that value. Without the token, the console refuses requests that name a domain.

For SSH access, use an account with permission to run `docker exec` and find the running container name with `docker ps`. Run the tunnel from the repository root on your workstation.

```sh
node deploy/operator-tunnel.mjs user@docker-host heroes-container
```

Open `http://127.0.0.1:5311/`. Pass the same port as a third argument if `HEROES_ADMIN_PORT` differs. Restart the tunnel with the new container name after a replacement.

## Build arguments

None are needed on Mutinynet. The build sets `VITE_WORLD` to the SHA-256 of `deploy/mutinynet/manifest.json`, the file the image serves as `/world.json`, and the rest default to Mutinynet's services:

| Argument | Default |
| --- | --- |
| `VITE_EXECUTOR` | `https://executor.mutinynet.arkade.sh` |
| `VITE_LNURL` | `https://lnurl.mutinynet.arkade.sh` |
| `VITE_EXPLORER` | `https://explorer.mutinynet.arkade.sh` |
| `VITE_SOLVER` | Unset. For a pinned build, provide the solver URL together with `VITE_SOLVER_CARD`. |
| `VITE_SOLVER_CARD` | Unset. For a pinned build, provide the solver's signed card as JSON together with `VITE_SOLVER`. |

The Mutinynet build starts executor registration in the background for the wallet's Arkade receive address and eligible owned heroes. The world server renews publisher-controlled coins separately. The Mutinynet build gets Lightning solvers from the network registry. The wallet uses `https://mempool.mutinynet.arkade.sh/api` for Bitcoin reads and links to the configured Arkade explorer.

## Create the Mutinynet world

For a fresh multi-lane world, pass `--lanes <count>` to the genesis command. It accepts 1–8 lanes, with a default of one. Each additional lane needs a separate 2,000-sat control output and receives the same starter supply and prices. The operator console sets the concurrency limit using the lanes funded at genesis.

Use the Mutinynet operator at `https://mutinynet.arkade.sh`. Its unilateral exit delay is 2,048 seconds, its batch session is 60 seconds, and it accepts up to `maxTxWeight` 40,000 and three `OP_RETURN` outputs. The intent fee is 0.2% for an unswept coin with more than 518,656 seconds left. The operator classifies swept coins as recoverable inputs with a zero fee under this policy.

From the repository root, give the genesis command a file containing a dedicated wallet's 32-byte key in hex. Use a wallet without assets. This example uses a key in the ignored `.world` directory. The command prints the required spendable balance (42,440 sats with the default stock) and its funding address. Fund that address on Mutinynet and wait for confirmation. The command boards the deposit, waits for spendable coins and creates the world. It writes `publisher.key` before submitting world transactions and `manifest.json` after creating the world. Use `--funding-timeout <seconds>` if the funding window needs to exceed the default of 3,600 seconds.

```powershell
pnpm --filter @heroes/app genesis -- `
  --operator https://mutinynet.arkade.sh `
  --esplora https://mempool.mutinynet.arkade.sh/api `
  --wallet-key .world/mutinynet-wallet.key `
  --out .world/mutinynet
New-Item -ItemType Directory -Force deploy/mutinynet | Out-Null
Copy-Item -LiteralPath .world/mutinynet/manifest.json -Destination deploy/mutinynet/manifest.json
```

Commit `deploy/mutinynet/manifest.json` as written. The next build pins the page to it, and the page checks the pin against `/world.json` before opening the world. Put `publisher.key` into the host's runtime secret store. Until the manifest is present, the image can build and its default command exits with a message naming the missing manifest.

To replace a world while keeping the host's publisher secret, pass that key with `--publisher-key <file>`; otherwise genesis makes a new one. The server refuses to start with a publisher key that is not the manifest's publisher. A new world has new assets and coins, so clear the server's SQLite volume when its image starts serving the new manifest.
