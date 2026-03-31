FROM debian:bookworm-slim

ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG ALL_PROXY
ARG NO_PROXY

RUN HTTP_PROXY="${HTTP_PROXY}" \
    HTTPS_PROXY="${HTTPS_PROXY}" \
    ALL_PROXY="${ALL_PROXY}" \
    NO_PROXY="${NO_PROXY}" \
    http_proxy="${HTTP_PROXY}" \
    https_proxy="${HTTPS_PROXY}" \
    all_proxy="${ALL_PROXY}" \
    no_proxy="${NO_PROXY}" \
    rm -f /etc/apt/sources.list.d/debian.sources \
    && printf '%s\n' \
        'deb http://mirrors.tuna.tsinghua.edu.cn/debian/ bookworm main contrib non-free non-free-firmware' \
        'deb http://mirrors.tuna.tsinghua.edu.cn/debian/ bookworm-updates main contrib non-free non-free-firmware' \
        'deb http://mirrors.tuna.tsinghua.edu.cn/debian/ bookworm-backports main contrib non-free non-free-firmware' \
        'deb http://mirrors.tuna.tsinghua.edu.cn/debian-security bookworm-security main contrib non-free non-free-firmware' \
        > /etc/apt/sources.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        git \
        netbase \
    && rm -rf /var/lib/apt/lists/*

COPY vendor/git-annex/git-annex-standalone-amd64.tar.gz /tmp/git-annex-standalone.tar.gz

RUN mkdir -p /opt \
    && tar -xzf /tmp/git-annex-standalone.tar.gz -C /opt \
    && ln -sf /opt/git-annex.linux/git-annex /usr/local/bin/git-annex \
    && ln -sf /opt/git-annex.linux/git-annex-shell /usr/local/bin/git-annex-shell \
    && rm -f /tmp/git-annex-standalone.tar.gz

WORKDIR /srv/annex

COPY docker/annex/entrypoint.sh /usr/local/bin/annex-entrypoint.sh

RUN chmod +x /usr/local/bin/annex-entrypoint.sh

ENTRYPOINT ["/usr/local/bin/annex-entrypoint.sh"]
