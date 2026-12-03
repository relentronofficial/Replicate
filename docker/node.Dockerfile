# syntax=docker/dockerfile:1
# Multi-stage build for every Node service in the monorepo (PRD 11.4).
# Build context: repository root. Pick a service with --target
# (api, dispatcher, planner, render, web, migrate).

ARG NODE_IMAGE=node:22-trixie-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

# ---- install + build -------------------------------------------------------
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@replicut/api --filter=@replicut/planner --filter=@replicut/render --filter=@replicut/db --filter=@replicut/web
# Motion graphics: bundle the Remotion compositions once, at build time.
RUN pnpm --filter @replicut/render bundle:remotion
# Self-contained production installs per service (workspace deps copied, dev deps dropped).
RUN for pkg in api planner render db; do \
      pnpm --filter "@replicut/$pkg" deploy --prod --legacy "/out/$pkg"; \
    done

# ---- runtime base ----------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

FROM runtime AS migrate
COPY --from=build /out/db .
USER node
# Forward-only migrations, then the idempotent seed (PRD 8.2).
CMD ["sh", "-c", "node dist/cli/migrate.js && node dist/cli/seed.js"]

FROM runtime AS api
# ffprobe/ffmpeg validate and fingerprint uploads (PRD UP-2, UP-3).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/api .
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]

# Local stand-in for Cloud Tasks: pushes queued jobs to the workers (roadmap task 6).
FROM runtime AS dispatcher
COPY --from=build /out/api .
USER node
EXPOSE 4100
CMD ["node", "dist/dispatcher/main.js"]

FROM runtime AS planner
# FFmpeg makes the small proxy of the reference that the video model watches (engine 1).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/planner .
USER node
EXPOSE 8002
CMD ["node", "dist/server.js"]

FROM runtime AS render
# FFmpeg 7 (Debian trixie ships 7.1) and Noto Sans Tamil for correct Tamil caption shaping;
# the shared libraries Remotion's headless Chromium needs.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fontconfig fonts-noto-core \
    libnss3 libdbus-1-3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libxkbcommon0 \
    libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2t64 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/render .
# Remotion's pinned headless Chromium, downloaded into the image (not at run time).
# REMOTION_BROWSER (a mounted Chromium) overrides it, e.g. where remotion.media is unreachable.
ARG SKIP_REMOTION_BROWSER=
RUN if [ -z "$SKIP_REMOTION_BROWSER" ]; then \
      node --input-type=module -e "const r = await import('@remotion/renderer'); await r.ensureBrowser();"; \
    fi
USER node
EXPOSE 8003
CMD ["node", "dist/server.js"]

FROM runtime AS web
ENV HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
