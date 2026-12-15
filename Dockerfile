FROM node:22-bookworm-slim

WORKDIR /app

# Install curl/bash for Graftcode Gateway installer & healthchecks
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates bash \
  && rm -rf /var/lib/apt/lists/*

# Install Graftcode Gateway CLI (gg) directly from GitHub Releases (no TTY needed)
RUN ARCH="$(dpkg --print-architecture)" \
  && TMP_DIR="$(mktemp -d)" \
  && curl -fsSL "https://github.com/grft-dev/graftcode-gateway/releases/latest/download/gg_linux_${ARCH}.tar.gz" -o "${TMP_DIR}/gg.tar.gz" \
  && tar -xzf "${TMP_DIR}/gg.tar.gz" -C "${TMP_DIR}" \
  && FOUND_GG="$(find "${TMP_DIR}" -type f -name gg | head -n 1)" \
  && mv "${FOUND_GG}" /usr/local/bin/gg \
  && chmod +x /usr/local/bin/gg \
  && rm -rf "${TMP_DIR}"

# Build backend-ops
COPY backend-ops/package*.json ./backend-ops/
RUN cd backend-ops && npm ci
COPY backend-ops/ ./backend-ops/
RUN cd backend-ops && npm run build

# Build agent-app
COPY agent-app/package*.json ./agent-app/
RUN cd agent-app && npm ci
COPY agent-app/ ./agent-app/
RUN cd agent-app && npm run build

# Copy startup script and normalize line endings
COPY start.sh ./start.sh
RUN sed -i 's/\r$//' ./start.sh && chmod +x ./start.sh

ENV NODE_ENV=production
ENV PORT=10000
ENV GG_PORT=8080
ENV GG_HTTP_PORT=8081
ENV GRAFTCODE_MCP_URL=http://127.0.0.1:8080/mcp

EXPOSE 10000

CMD ["./start.sh"]
