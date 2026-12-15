FROM node:22-bookworm-slim

WORKDIR /app

# Install curl/bash for Graftcode Gateway installer & healthchecks
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates bash \
  && rm -rf /var/lib/apt/lists/*

# Install Graftcode Gateway CLI (gg) for Linux
RUN curl -fsSL https://grft.dev/get | bash \
  && ln -sf /root/.local/bin/gg /usr/local/bin/gg || true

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
