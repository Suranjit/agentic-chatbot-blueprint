# The chatbot's API and worker for the AWS lane: one image, two commands (see infra/lib/app-stack.ts).
# Built from the repository root: docker build -f docker/app/Dockerfile .
FROM node:24-bookworm-slim

ENV NODE_ENV=production PNPM_HOME=/pnpm CI=true
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate

WORKDIR /app
# Manifests first, so dependency layers are cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY packages/ packages/
RUN find packages -type f ! -name package.json -delete \
 && pnpm install --frozen-lockfile --prod --ignore-scripts \
      --filter "@chatbot/api..." --filter "@chatbot/worker..."

COPY tsconfig.base.json ./
COPY packages/ packages/
COPY apps/api/ apps/api/
COPY apps/worker/ apps/worker/

USER node
# The task definition sets the working directory (apps/api or apps/worker).
CMD ["node", "--import", "tsx", "src/main.ts"]
