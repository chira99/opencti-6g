# 6G CTI Docker frontend release

Release `7.261016.0-ui.20261103.3` is deployed at http://localhost:8080. The local image is `opencti-local/platform:7.261016.0-ui.20261103.3`, image digest `sha256:7bf895c885f45567af365ceb2341eb3ff456457986ee32e21bc25937b8594cd5`. It contains the production 6G CTI frontend on the exact previously running OpenCTI 7.261016.0 base (`opencti/platform@sha256:53221acc481844a9026bea52088783fbe982190984c957766389f2488b169a93`). The backend bundle hash matches the original. Workers/connectors retain their existing images; persistent data volumes are preserved.

This is a frontend-only release. The Telecom Workspace now offers the original constructed example and an Attach-storm alert snapshot from the lab CSV and verified native records, with a manually selected FiGHT reference. It is not a live query or confirmed technique match. Revised-model mapping remains pending. This image was built from local changes above commit 2c68214032; those new changes are not committed or pushed. The sealed release manifest records the exact frontend source fingerprint. The image exists locally, not in a published registry.

## Current operation

The paths below describe the current Windows lab deployment; substitute your own checkout and deployment paths on another host. Compose project `xtm` is in `C:/Users/Chirantha/Documents/Work/PhD Research/CTI Platform for 6G/deployment`. Its normal `docker-compose.override.yml` now sets only `services.opencti.image` to the custom tag. All previous override settings and custom connector definitions remain. The existing default Compose invocation therefore keeps the custom image:

```powershell
Set-Location -LiteralPath "C:\Users\Chirantha\Documents\Work\PhD Research\CTI Platform for 6G\deployment"
docker compose -p xtm -f docker-compose.yml -f docker-compose.override.yml up -d --no-deps --pull never --wait --wait-timeout 180 opencti
```

The source development preview remains at http://localhost:3000. It is optional for the deployed frontend; stopping Vite does not stop port 8080.

## Build the next frontend release

Use a new release/tag and output directory each time. Do not reuse a release directory or overwrite an image that is needed for rollback. From the source fork, using the installed frontend dependencies:

```powershell
Set-Location -LiteralPath "C:\Users\Chirantha\Documents\Work\PhD Research\CTI Platform for 6G\repositories\opencti-6g\opencti-platform\opencti-front"
node node_modules/relay-compiler/cli.js relay.config.json
node --max-old-space-size=8192 node_modules/vite/bin/vite.js build
node node_modules/vitest/vitest.mjs run src/buildConfig.test.ts
```

Stop on a failed command. Keep the generated index placeholders: the backend substitutes title, favicon, script and base path at runtime. Build output uses relative asset paths. The Docker package must contain the entire dist, including static assets, lazy chunks and Monaco workers. Do not copy node_modules, environment files or credentials into the build context.

For example, replace `ui.NEXT` with the new release identifier:

```powershell
Set-Location -LiteralPath "C:\Users\Chirantha\Documents\Work\PhD Research\CTI Platform for 6G\repositories\opencti-6g"
python scripts/package-frontend-release.py --release 7.261016.0-ui.NEXT --image opencti-local/platform:7.261016.0-ui.NEXT --base-image opencti/platform@sha256:53221acc481844a9026bea52088783fbe982190984c957766389f2488b169a93 --output "C:\Users\Chirantha\Documents\Work\PhD Research\CTI Platform for 6G\deployment\releases\7.261016.0-ui.NEXT"
Set-Location -LiteralPath "C:\Users\Chirantha\Documents\Work\PhD Research\CTI Platform for 6G\deployment\releases\7.261016.0-ui.NEXT"
$release = Get-Content -Raw release-manifest.json | ConvertFrom-Json
docker build --pull=false --build-arg "BASE_IMAGE=$($release.baseImage)" --build-arg "UI_RELEASE=$($release.release)" --build-arg "SOURCE_FINGERPRINT=$($release.sourceFingerprint)" -t $release.image .
```

The packager uses Python 3 standard-library modules and refuses an existing output directory. Its manifest records exact asset hashes, source-file hashes and a source fingerprint. `scripts/Dockerfile.frontend` changes only public assets, release metadata and labels; it inherits the upstream entrypoint and backend. Use a full compatible platform build if backend/schema dependencies change; do not overlay a different release's frontend.

Before rollout, verify the image's asset hashes and unchanged backend bundle, preserve the previous image and override, and change only `services.opencti.image` in the existing default override to the new tag. Validate with `docker compose ... config -q`, then use the current-operation command above. Do not run `down -v`, renew volumes or recreate dependencies for this frontend-only update.

After rollout, inspect health and the other container IDs, sign in on port 8080, and verify themes, navigation, representative stored-data reads and old Enterprise-link redirects. Check HTTP content types and hashes as well as status: a missing asset can fall through to index HTML with status 200. A browser hard refresh can clear an old cached frontend after an update.

## Roll back this release

The previous image is `opencti-local/platform:7.261016.0-ui.20261103.2`. Review its archived manifest before selecting it. Historical rollback scripts in `releases/` preserve old paths and configuration guards and must not be executed directly after relocation. Preserve the current override, change only `services.opencti.image` to the reviewed previous image, validate configuration and use the targeted platform command above. This retains newer connector configuration. Rollback has not been executed as part of relocation.

Release contexts and local configuration backups are under `releases/`, which is ignored by the deployment repository. No credentials are recorded in the verification files. Deployment verification is a bounded smoke check, not a complete test of every role, mutation or realtime subscription.

## Relocation on 23 November 2026

The deployment now lives in the sibling `deployment` folder. Archived rollback scripts retain historical paths and guards and must not be executed directly. Follow `../../deployment/README.md` for current operation and reviewed rollback. Connector source remains in the separate opencti-connectors checkout.
