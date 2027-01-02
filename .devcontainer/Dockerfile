FROM node:22-bookworm

ARG CODEX_VERSION=0.180.0
ARG HC_VERSION=0.1.23

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    bubblewrap \
    ca-certificates \
    curl \
    git \
    jq \
    less \
    procps \
    ripgrep \
    tar \
    unzip \
    && rm -rf /var/lib/apt/lists/*

# Rename default UID 1000 user `node` -> `novel` for a clean dedicated Linux identity
RUN usermod -l novel -d /home/novel -m node \
    && groupmod -n novel node \
    && mkdir -p /workspace/novel-harness /workspace/novel-harness/node_modules /workspace/novel-harness/dist \
    && chown -R novel:novel /workspace /home/novel

# Install pinned Codex CLI globally
RUN npm install -g "@openai/codex@${CODEX_VERSION}" \
    && npm cache clean --force

USER novel
WORKDIR /workspace/novel-harness

ENV HOME=/home/novel \
    USER=novel \
    PATH="/home/novel/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# Install pinned Herdr Core (hc + herdr-core) and Antigravity CLI (agy) into ~/.local/bin
RUN mkdir -p \
    /home/novel/.local/bin \
    /home/novel/.codex \
    /home/novel/.gemini/config \
    /home/novel/.config/herdr-core/templates \
    /home/novel/.local/state/herdr-core \
    /home/novel/.agents \
    && HC_VERSION="${HC_VERSION}" curl -fsSL https://releases.herdr.dev/core/install.sh | sh \
    && curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /home/novel/.local/bin \
    && ln -sf /workspace/novel-harness/dist/cli/index.js /home/novel/.local/bin/novel

# Seed clean defaults for named volumes & skill discovery (zero host leakage)
RUN printf 'cli_auth_credentials_store = "file"\n' > /home/novel/.codex/config.toml \
    && printf '{\n  "entries": [\n    { "path": "/workspace/novel-harness/skills" }\n  ]\n}\n' > /home/novel/.gemini/config/skills.json \
    && ln -s /workspace/novel-harness/skills /home/novel/.agents/skills \
    && git config --global core.autocrlf input \
    && git config --global init.defaultBranch main \
    && git config --global --add safe.directory /workspace/novel-harness
