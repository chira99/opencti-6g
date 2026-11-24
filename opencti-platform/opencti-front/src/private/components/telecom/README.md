# Telecom workspace

UI layout preview at `/dashboard/telecom`, available from the authenticated navigation for users with knowledge access. It inherits the platform theme and uses the Filigran Design System.

Two selectable demonstrations are held in browser memory and never imported by this page. Context selection and the Investigation, Evidence and STIX mapping tabs are functional. Changing entry resets the context and tab; reloading returns to the first entry.

- **Radio activity review** is the original constructed layout example; its STIX mapping view remains empty.
- **Attach-storm alert** is a snapshot of the lab sample `testbed-data/alerts.csv`, line 4, and native Indicator/System/Sighting records read from the local Community platform on 3 November 2026. It is not live telemetry or a live GraphQL view. Its mapping tab lists verified native STIX IDs and separately marks revised-model mapping as pending. The source has no stored Incident.

The second entry displays the imported FiGHT technique FGT1498.501, Flooding Core Network Component, as a **manually selected reference**, with imported theoretical status and a summary of its detection guidance/mitigation relationship. No alert-to-technique attribution or relationship is asserted. The raw CSV wording/severity is distinguished from the current stored Indicator name. Missing measurement windows, counts, UE/IP identity bindings, core impact and DU associations remain explicit. Sighting count 1 is not an attach-request count.

The model is being revised; neither example is a schema or API contract, and neither demonstrates the revised model's implementation or verified export. The snapshot must be replaced by an agreed authenticated query/view-model adapter for live data. Refresh its provenance if the source or stored data changes.

## Local development

Start the existing Docker platform at `http://localhost:8080`, then run from `opencti-platform/opencti-front` in PowerShell:

```powershell
corepack yarn install --immutable
$env:BACK_END_URL = "http://localhost:8080"
corepack yarn dev
```

Open `http://localhost:3000/dashboard/telecom` and sign in normally. The development proxy forwards GraphQL/auth/storage routes to the local backend. An ignored `.env.development.local` can hold these non-secret development settings. No admin token belongs in frontend code or this file. Stop the Vite process to stop the preview.

The installed dependency graph remains pinned by the existing package.json/yarn.lock. No backend, connector, Docker image or data migration is included in this UI change.

## Next integration step

Replace the presentation fixture through a versioned view-model adapter after agreeing the model/query contract. Keep source evidence, unknowns, mapping version, stored IDs and server export independently traceable. Do not draw a successful mapping from browser-only fixture data.
