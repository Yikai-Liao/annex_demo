#!/bin/sh
set -eu

CENTRAL_REPO="${CENTRAL_REPO:-/srv/annex/central.git}"
GIT_ANNEX_BIN="${GIT_ANNEX_BIN:-/opt/git-annex.linux/git-annex}"
SEED_DIR="/tmp/annex-seed"
ANNEX_SEED_NAME="${ANNEX_SEED_NAME:-central-seed}"
ANNEX_BARE_NAME="${ANNEX_BARE_NAME:-central-bare}"
AUTHOR_NAME="${GIT_AUTHOR_NAME:-Annex Demo}"
AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-annex-demo@example.com}"

mkdir -p "$(dirname "$CENTRAL_REPO")"

# 中央 bare repo 只负责承载 Git 与 git-annex 元数据，不负责对象内容存储。
if [ ! -d "$CENTRAL_REPO" ]; then
  git init --bare "$CENTRAL_REPO"
fi

# bare repo 默认会把 HEAD 指到 master，这里显式改成 main，
# 避免 clone 后落到一个不存在的默认分支。
git --git-dir="$CENTRAL_REPO" symbolic-ref HEAD refs/heads/main

# 第一次启动时用临时工作仓库生成 main 与 git-annex 分支，
# 让 node 容器后续 clone 到的是一个已初始化的中央仓库。
if ! git --git-dir="$CENTRAL_REPO" show-ref --verify --quiet refs/heads/main; then
  rm -rf "$SEED_DIR"
  git clone "$CENTRAL_REPO" "$SEED_DIR"
  cd "$SEED_DIR"

  git config user.name "$AUTHOR_NAME"
  git config user.email "$AUTHOR_EMAIL"
  git checkout -b main
  "$GIT_ANNEX_BIN" init "$ANNEX_SEED_NAME"

  cat <<'EOF' > README.md
# git-annex demo seed repository

This repository is initialized by the annex container and used as the central bare remote.
EOF

  git add README.md
  git commit -m "Initialize git-annex demo repository"
  git push origin main
  git push origin git-annex
  cd /
  rm -rf "$SEED_DIR"
fi

# 尝试给 bare repo 自身补一个 annex 身份；失败不阻塞 demo 主流程。
if ! git --git-dir="$CENTRAL_REPO" config --get annex.uuid >/dev/null 2>&1; then
  "$GIT_ANNEX_BIN" --git-dir="$CENTRAL_REPO" init "$ANNEX_BARE_NAME" >/dev/null 2>&1 || true
fi

echo "central repository ready at $CENTRAL_REPO"
exec sleep infinity
