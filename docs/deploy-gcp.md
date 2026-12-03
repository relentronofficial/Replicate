# Google Cloud demo deployment

A **temporary demo** of the MVP on Google Cloud: one Compute Engine VM in `asia-south1` runs the
same Docker Compose stack as local development, with Caddy in front for HTTPS on a free
`<ip>.sslip.io` address and one shared password (the MVP has no login). This is **not** the PRD's
production architecture (Cloud Run, Cloud SQL, Cloud Storage, Cloud Tasks), which stays deferred
(see `CLAUDE.md`).

```
browser ──HTTPS──> Caddy (password) ──> web (Next.js) ──/api──> api ─┐
                     └── /storage/* ──> fake-gcs-server            ├─ Postgres
                                         dispatcher ─> analyze / planner / render
```

## One-time setup (about 10 minutes)

1. Open [Google Cloud Shell](https://shell.cloud.google.com) (signed in as an owner of the project
   or of the organization).
2. Upload `deploy/gcp/bootstrap.sh` (Cloud Shell menu → Upload), then run it with a new or existing
   project ID and, if billing is not linked yet, your billing account ID
   (`gcloud billing accounts list`):

   ```bash
   bash bootstrap.sh replicut-demo-12345 0X0X0X-0X0X0X-0X0X0X
   ```

   It enables the APIs, creates two service accounts (`replicut-deployer` for GitHub Actions,
   `replicut-vm` for the VM), sets up Workload Identity Federation for
   `relentronofficial/Replicate`, adds a 20 USD/month budget alert, and prints four values.
   It creates **no service-account keys**. It is safe to run again.
3. In GitHub, `relentronofficial/Replicate` → Settings → Secrets and variables → Actions, add:

   | Secret | Value |
   | --- | --- |
   | `GCP_PROJECT_ID` | printed by the script (not secret: a repository variable works too) |
   | `GCP_WIF_PROVIDER` | printed by the script |
   | `GCP_SA_EMAIL` | printed by the script |
   | `APP_PASSWORD` | a password you choose for the demo site |
   | `OPENROUTER_API_KEY` | already there |
   | `AUDD_API_TOKEN` | optional: an [AudD](https://audd.io) token, to name the song playing in a reference Reel (audio fingerprint of a 12 s clip). |
   | `FAL_KEY` | optional: a [fal.ai](https://fal.ai) API key, for animated B-roll and backgrounds (image-to-video, about USD 0.47 per 5 s clip, at most 3 clips per Reel). Without it, OpenRouter's video models (Veo 3.1 Lite, Seedance, Wan) animate them with the OpenRouter key. |

## Deploy

Run **Deploy (Google Cloud demo)** from the Actions tab (available once the workflow is on the
default branch), or push a commit whose message contains `[deploy-gcp]`. The workflow
(`.github/workflows/deploy.yml`):

1. builds the seven images and pushes them to Artifact Registry (`asia-south1-docker.pkg.dev/<project>/replicut`);
2. stores `OPENROUTER_API_KEY`, `APP_PASSWORD` and, when set, `FAL_KEY` in Secret Manager;
3. reserves a static IP and opens ports 80/443 to the VM only;
4. creates the VM `replicut-demo` (e2-standard-4, Debian 12, 80 GB) or, on later runs, updates its
   metadata and resets it;
5. waits for `https://<ip>.sslip.io/healthz` and writes the URL into the run summary.

The first deploy takes 15–25 minutes (Docker install, ~5 GB of images, certificate). Later ones
take a few minutes. Sign in with user `replicut` and your `APP_PASSWORD`.

## Running it

- **Cost:** about 0.15–0.20 USD an hour while the VM runs, plus disk and the static IP while it is
  stopped (a few USD a month). Stop it when you are not testing:
  `gcloud compute instances stop replicut-demo --zone=asia-south1-a` (start it again with `start`;
  the startup script brings the stack back up).
- **Logs:** `gcloud compute ssh replicut-demo --zone=asia-south1-a -- sudo tail -100 /var/log/replicut-startup.log`,
  then `cd /opt/replicut && sudo docker compose -f docker-compose.yml -f compose.gcp.yml logs -f`.
- **Speech recognition:** faster-whisper `small` (pick another model with the workflow's
  `asr_model` input). The model downloads on the first video with speech.
- **Data** (Postgres, uploads, renders) lives on the VM's disk; resetting keeps it, deleting the VM
  loses it.
- **Remove everything:** delete the VM, the static IP `replicut-demo-ip`, the firewall rule
  `replicut-allow-web`, the Artifact Registry repository `replicut` and the two secrets, or delete
  the whole project.

## If the workflow says secrets are missing

The first step checks every value before touching Google Cloud. If it reports names as missing,
they are not stored where the workflow can read them. Check
Settings → Secrets and variables → **Actions** (not Codespaces or Dependabot), at **repository**
level (not under Settings → Environments), one name per value, exactly as in the table above.

## Organization policy restrictions

- **Service-account key creation disabled** (`iam.disableServiceAccountKeyCreation`): not a problem;
  this setup uses Workload Identity Federation instead of keys.
- **External IPs disallowed** (`compute.vmExternalIpAccess`): the VM needs one for the demo URL. An
  organization admin can allow it for this project, or put the VM behind a load balancer instead.
- **Restricted regions** (`gcp.resourceLocations`): change `REGION`/`ZONE` at the top of
  `.github/workflows/deploy.yml` to an allowed region.
