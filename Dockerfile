# Stage 1: Builder
FROM node:24-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install ALL dependencies (including devDeps needed for build)
RUN npm ci

# Copy source code
COPY . .

# Compile TypeScript
RUN npm run build

# Stage 2: Production Runner
FROM node:24-alpine AS runner

WORKDIR /app

# The release NestJS Observe reports (.git is not in the image). Railway passes
# RAILWAY_GIT_COMMIT_SHA; elsewhere: docker build --build-arg GIT_SHA=$(git rev-parse HEAD) .
ARG GIT_SHA
ARG RAILWAY_GIT_COMMIT_SHA
ENV OBSERVE_SERVICE_VERSION=${GIT_SHA:-$RAILWAY_GIT_COMMIT_SHA}

# Chromium for PDF rendering in the worker (core/pdf, PDF_CHROMIUM_PATH=/usr/bin/chromium)
RUN apk add --no-cache chromium nss freetype harfbuzz ttf-freefont font-noto

# Create non-root user (security best practice)
RUN addgroup -S lanx && adduser -S lanx -G lanx

# Copy package files
COPY package*.json ./

# Install ONLY production dependencies
RUN npm ci --omit=dev

# Copy compiled output from builder stage.
# Includes dist/core/database/migrations (copied as assets by nest build), which
# dist/core/database/migrate.js applies at release time.
COPY --from=builder /app/dist ./dist

# Own the files as the non-root user
RUN chown -R lanx:lanx /app
USER lanx

# Expose port
EXPOSE 3000

# Liveness of the api (busybox wget ships with alpine). The worker serves no HTTP, so its
# service disables this check (docker-compose.prod.yml).
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/health/live" || exit 1

# Start compiled API (the worker overrides this with dist/worker.js)
CMD ["node", "dist/main.js"]
