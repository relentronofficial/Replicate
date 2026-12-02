#!/usr/bin/env bash
# One-time Google Cloud setup for the Replicut demo. Run in Google Cloud Shell:
#
#   bash bootstrap.sh PROJECT_ID [BILLING_ACCOUNT_ID]
#
# Safe to re-run: every step checks first. Creates no service-account keys (GitHub Actions signs
# in with Workload Identity Federation). Prints the values to store as GitHub secrets.
set -euo pipefail

PROJECT_ID="${1:?usage: bash bootstrap.sh PROJECT_ID [BILLING_ACCOUNT_ID]}"
BILLING_ACCOUNT="${2:-}"
GITHUB_REPO="relentronofficial/Replicate"
POOL=github
PROVIDER=github
DEPLOYER=replicut-deployer
VM_SA=replicut-vm

step() { printf '\n== %s\n' "$*"; }
exists() { "$@" >/dev/null 2>&1; }

step "Project ${PROJECT_ID}"
if ! exists gcloud projects describe "$PROJECT_ID"; then
  gcloud projects create "$PROJECT_ID" --name="replicut-demo"
fi
gcloud config set project "$PROJECT_ID" >/dev/null
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')

step "Billing"
if [[ -n "$BILLING_ACCOUNT" ]]; then
  gcloud billing projects link "$PROJECT_ID" --billing-account="$BILLING_ACCOUNT" >/dev/null
fi
if [[ "$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingEnabled)')" != "True" ]]; then
  echo "Billing is not enabled. List your accounts with: gcloud billing accounts list"
  echo "then re-run: bash bootstrap.sh $PROJECT_ID BILLING_ACCOUNT_ID"
  exit 1
fi

step "APIs (takes a minute the first time)"
gcloud services enable \
  compute.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com \
  cloudresourcemanager.googleapis.com billingbudgets.googleapis.com

step "Service accounts"
for sa in "$DEPLOYER:Replicut GitHub deployer" "$VM_SA:Replicut demo VM"; do
  name="${sa%%:*}"
  if ! exists gcloud iam service-accounts describe "${name}@${PROJECT_ID}.iam.gserviceaccount.com"; then
    gcloud iam service-accounts create "$name" --display-name="${sa#*:}"
  fi
done
DEPLOYER_EMAIL="${DEPLOYER}@${PROJECT_ID}.iam.gserviceaccount.com"
VM_EMAIL="${VM_SA}@${PROJECT_ID}.iam.gserviceaccount.com"

grant() {
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$1" --role="$2" \
    --condition=None --quiet >/dev/null
  echo "  $1 -> $2"
}
# Deployer (GitHub Actions): images, secrets, the VM and its network.
for role in roles/compute.admin roles/iam.serviceAccountUser roles/artifactregistry.admin roles/secretmanager.admin; do
  grant "$DEPLOYER_EMAIL" "$role"
done
# VM: pull images, read the two secrets, write logs.
for role in roles/artifactregistry.reader roles/secretmanager.secretAccessor roles/logging.logWriter roles/monitoring.metricWriter; do
  grant "$VM_EMAIL" "$role"
done

step "Workload Identity Federation for ${GITHUB_REPO}"
if ! exists gcloud iam workload-identity-pools describe "$POOL" --location=global; then
  gcloud iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub Actions"
fi
if ! exists gcloud iam workload-identity-pools providers describe "$PROVIDER" --location=global --workload-identity-pool="$POOL"; then
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" \
    --location=global --workload-identity-pool="$POOL" --display-name="GitHub" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
    --attribute-condition="assertion.repository == '${GITHUB_REPO}'"
fi
gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER_EMAIL" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/attribute.repository/${GITHUB_REPO}" \
  --quiet >/dev/null

step "Budget alert (20 USD/month)"
if [[ -n "$BILLING_ACCOUNT" ]]; then
  if ! gcloud billing budgets list --billing-account="$BILLING_ACCOUNT" --format='value(displayName)' 2>/dev/null | grep -qx replicut-demo; then
    gcloud billing budgets create --billing-account="$BILLING_ACCOUNT" --display-name=replicut-demo \
      --budget-amount=20USD --filter-projects="projects/${PROJECT_ID}" \
      --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 \
      || echo "  (could not create the budget: you may lack Billing Account Administrator; add it in the console)"
  fi
else
  echo "  skipped (no billing account given); add one under Billing -> Budgets & alerts"
fi

cat <<OUT

== Done. Add these as GitHub repository secrets in ${GITHUB_REPO}
   (Settings -> Secrets and variables -> Actions -> New repository secret):

   GCP_PROJECT_ID     ${PROJECT_ID}
   GCP_WIF_PROVIDER   projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}
   GCP_SA_EMAIL       ${DEPLOYER_EMAIL}
   APP_PASSWORD       (choose a password for the demo site)

Then run the "Deploy (Google Cloud demo)" workflow.
OUT
