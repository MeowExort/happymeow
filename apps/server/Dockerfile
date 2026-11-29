# Сервер Хэппи. Собирать из корня репозитория:
#   docker build -f apps/server/Dockerfile -t happymeow-server .
FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --prod --filter @happymeow/server...
COPY packages/shared packages/shared
COPY apps/server apps/server
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/index.ts"]
