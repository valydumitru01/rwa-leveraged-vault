FROM node:24-bookworm-slim AS builder

WORKDIR /app

# Install from the lockfile first so dependency installation stays cached while
# only application source files change.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist

USER node
EXPOSE 3000

CMD ["npm", "start"]
