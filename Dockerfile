# Development image shared by every workspace service.
#
# This is deliberately not a production image: it installs dev dependencies and
# the services built on it run watch-mode commands. Both `backend` and
# `frontend` reuse this image and differ only by the command compose gives them.
FROM node:26.15.1-bookworm

WORKDIR /app

# Container-owned cache paths kept outside /app (bind-mounted at runtime),
# writable by any configured non-root UID/GID without touching source ownership.
ENV NPM_CONFIG_CACHE=/home/node/.npm \
    XDG_CACHE_HOME=/home/node/.cache

# Install workspace dependencies against the root lockfile. Only the manifests
# are copied first so this layer is cached until a package.json changes.
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
COPY packages/package.json ./packages/package.json

RUN npm ci \
    && mkdir -p "$NPM_CONFIG_CACHE" "$XDG_CACHE_HOME" \
    && for dir in "$NPM_CONFIG_CACHE" "$XDG_CACHE_HOME" \
        /app/node_modules /app/backend/node_modules \
        /app/frontend/node_modules /app/packages/node_modules; do \
        if [ -d "$dir" ]; then \
            chown -R node:node "$dir" \
            && chmod -R a+rwX "$dir"; \
        fi; \
    done

# Copy the remaining workspace. `node_modules`, `.env`, build output, and `.git`
# are excluded by .dockerignore. At runtime compose bind-mounts the repo root
# over this path, so host edits hot-reload in place.
COPY . .

# Default command; services override it with their own dev command.
CMD ["npm", "run", "dev", "--workspace", "backend"]
