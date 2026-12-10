# API image. Build context is the repo root (npm workspaces share one lockfile).
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3001 \
    DATA_DIR=/data/listings \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app

# Install only the server's production dependencies (sharp ships prebuilt binaries).
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci -w server --omit=dev && npm cache clean --force

# Chromium (+ its system libraries) for the market scraper (src/marketScrape.js). Adds ~400 MB to the image.
RUN npx playwright install --with-deps chromium && rm -rf /var/lib/apt/lists/* && chmod -R a+rX /ms-playwright

COPY server/ai server/ai
COPY server/src server/src
COPY server/db server/db
COPY server/packs server/packs
COPY server/product_packs server/product_packs

# Uploaded photos live on a volume, writable by the unprivileged user. Everything else is in Postgres (DATABASE_URL).
RUN mkdir -p /data/uploads && chown -R node:node /data
# Set here, not in the ENV block at the top: changing that block would invalidate the cached Chromium layer (very slow to rebuild).
# (DATA_DIR above is no longer used; remove it the next time you do a full rebuild.)
ENV UPLOADS_DIR=/data/uploads
USER node
VOLUME /data

EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

WORKDIR /app/server
CMD ["node", "src/index.js"]
