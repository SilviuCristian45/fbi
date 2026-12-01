# ETAPA 1: Build TypeScript -> dist/
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# ETAPA 2: Runtime minim
FROM node:22-alpine AS final
WORKDIR /app

# curl pentru healthcheck-ul din docker-compose.yaml (curl -fsS http://localhost:7002/health)
RUN apk add --no-cache curl

ENV NODE_ENV=production
ENV PORT=7002

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist

EXPOSE 7002

CMD ["node", "dist/main.js"]
