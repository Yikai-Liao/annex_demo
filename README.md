# git-annex demo

这是一个最小可运行的 `git-annex` 演示项目，目标是用 3 个 Docker 容器说明下面这条链路：

- `annex` 容器提供一个中央 bare repo
- `minio` 容器提供对象存储
- `node` 容器通过最小 JavaScript 代码调用 `git annex` CLI
- 一个 fake binary file 被加入 annex、同步到中央仓库、复制到两个 S3 remote、在本地删除、再从远端恢复

## 架构

### `annex` 容器是什么

这里的 `annex` 容器不是 Gitea、GitLab 这种完整 Git 托管平台，也不是对象存储服务。

它承载的是一个 **central bare repository**：

- `bare repo` 只有 Git 仓库数据，没有工作区
- 它适合充当远端仓库，让别的仓库对它执行 `clone`、`push`、`fetch`、`git annex sync`
- 它的职责是保存 Git 提交历史和 `git-annex` 元数据分支
- 它不负责保存对象存储里的大文件内容

可以把它粗略理解成“一个极简远端仓库载体”，但它不是带 UI、权限系统、PR、Webhook 的 Git 服务平台。

### 三个容器如何分工

- `minio`
  - 提供对象存储
  - demo 中创建两个 bucket：`annex-main` 和 `annex-backup`
  - 这两个 bucket 在 `git-annex` 里分别注册为两个独立的 S3 special remote：`s3main` 和 `s3backup`
- `annex`
  - 初始化中央 bare repo `/srv/annex/central.git`
  - 用于接收 `node` 工作仓库的 `git annex sync`
- `node`
  - 持有工作仓库 `/workspace/repo`
  - 通过 Node.js 的 `child_process` 调用 `git` / `git annex`
  - 暴露最小 HTTP API，并提供一键演示脚本

## 为什么 Node 侧还是调用 CLI

这个项目没有在宿主机安装 `git-annex`。

容器内的 `git-annex` 也不再依赖 Debian 包管理器，而是使用宿主机预先下载好的官方 Linux standalone 二进制包。构建镜像时，Docker 只会把这个本地 tarball `COPY` 进镜像再解压到 `/opt/git-annex.linux`，然后额外把 `git-annex` 和 `git-annex-shell` 软链到 `/usr/local/bin`。

这样做有两个目的：

- 默认跟随官方 `current` 通道，拿到最近稳定版
- 如果要 pin 到一个确定版本，可以直接覆盖下载 URL，不受 Debian 仓库版本影响

这里重新把它放回 `PATH`，原因不是为了方便手敲命令，而是因为 `git-annex` 会被 Git 在很多隐式场景里调用，比如：

- checkout 时的 `filter-process`
- annex 内容的 clean/smudge 过滤
- 其他由 Git 直接触发的 annex 子流程

这些调用不是 Node 代码显式 `exec` 出去的，所以如果 `git-annex` 不在 `PATH` 里，哪怕业务代码用的是绝对路径，Git 自己仍然会报 `git-annex: not found`。

另外，这个 demo 会在工作仓库里设置：

- `annex.security.allowed-ip-addresses=all`

原因是 MinIO 跑在 Docker 私网里，`git-annex` 默认会拒绝访问私有网段地址。这个配置只适合当前这种完全私有、教学用途的演示环境，不适合直接照搬到不受信任仓库。

还有一个和 MinIO 直连相关的关键事实需要明确说明：

- `git-annex` 原生 `S3` remote 在这个环境里对 **非默认端口** 的签名处理存在兼容问题
- 当 MinIO 监听在 `9000` 这类非默认端口时，`git-annex` 发出的请求能到达 MinIO，但会得到 `SignatureDoesNotMatch`
- 根因不是 Docker 网络不通，也不是 DNS 解析失败；`strace` 已确认 `git-annex` 成功连接到了 `minio`
- 为了保持“原生 MinIO + 原生 git-annex S3 remote”的直连方案，这个 demo 让 MinIO 在 compose 内部直接监听 `80` 端口
- `node -> minio` 走的是 Docker 自带 DNS 直连：`http://minio`
- 默认 compose 不再把 MinIO API 映射到宿主机端口，避免把“给宿主机看的端口映射”误当成真实数据通路
- 如果你在生产里必须保留 `:9000` 这类非默认端口，那么当前稳定版 `git-annex` 对 MinIO 原生 S3 remote 仍然有兼容风险；更稳妥的部署方式是对 `git-annex` 暴露标准 `80/443`

之所以没有给 Node 接一个“纯 JS 的 git-annex SDK”，原因很简单：

- `git-annex` 的稳定主接口仍然是 CLI
- 官方的 `webapp/assistant` 更偏向 GUI 和本地辅助控制面，不适合拿来做一个极简、稳定的程序化接口
- 自己对接更底层协议会显著增加复杂度，不符合这个 demo 的目标

所以这里的设计是：

- 宿主机零安装
- 容器内安装 `git-annex`
- JS 只包一层很薄的命令调用

## 一致性语义

这个 demo 演示的是 `git-annex` 的“内容寻址 + 多副本管理”，不是数据库意义上的强一致复制。

- Git 负责版本历史
- `git-annex` 负责记录某个内容对象当前位于哪些 remote
- 它不是靠文件时间戳判定一致性，而是靠 Git 提交和 `git-annex` 分支里的 location log / remote log 记录对象身份与副本位置
- `numcopies=2` 用来保证删除本地副本前，远端至少已有足够副本
- `copy --to` 是显式复制动作，不是两个后端之间自动互相同步

这里的“增量”是 **对象级新增同步**：

- v1 内容上传后会生成一个 annex key
- 当文件被改成 v2 时，会生成新的 annex key
- 需要同步的是新增对象，不是对同一个二进制文件做块级 delta patch

另外，这个 demo 的 bootstrap 现在是幂等的：

- 如果 special remote 是第一次创建，Node 会执行 `initremote`
- 如果仓库已经知道这个 remote，Node 会执行 `enableremote`
- 如果 bucket 里已经有 `annex-uuid`，但中央 bare repo 还没记住 remote 元数据，Node 会读取 bucket 里的 `annex-uuid` 自动恢复 remote
- 恢复或新建后，会立即把 `git-annex` 元数据同步回中央 bare repo，避免下次 clone 再次失忆

## API

Node 服务默认监听 `3000` 端口，提供 3 个接口：

- `POST /bootstrap`
  - 幂等初始化 bucket、工作仓库、annex remote、`numcopies`
- `POST /demo/run`
  - 执行完整演示流程
- `GET /status`
  - 返回 `git annex info`、`whereis` 和 remote 摘要

## 版本固定

默认情况下，宿主机会下载官方 standalone 包：

- `https://downloads.kitenet.net/git-annex/linux/current/git-annex-standalone-amd64.tar.gz`
- 保存位置：`vendor/git-annex/git-annex-standalone-amd64.tar.gz`

先在宿主机执行下载脚本：

```bash
./scripts/fetch_git_annex.sh
```

说明：

- `GIT_ANNEX_STANDALONE_URL` 默认是官方 `current` 稳定通道
- `GIT_ANNEX_DOWNLOAD_INSECURE=true` 是为了兼容本地 HTTPS 证书被代理拦截的构建环境
- 如果你的网络环境不需要跳过 TLS 校验，可以改成 `false`
- standalone 真正文件仍然位于 `/opt/git-annex.linux`
- 为了兼容 Git 的隐式过滤器调用，镜像会额外在 `/usr/local/bin` 放软链

如果你想固定到某个具体版本，在下载前覆盖环境变量即可：

```bash
export GIT_ANNEX_STANDALONE_URL="https://downloads.kitenet.net/git-annex/linux/current/git-annex-standalone-amd64.tar.gz"
export GIT_ANNEX_DOWNLOAD_INSECURE="true"
./scripts/fetch_git_annex.sh
docker compose build --no-cache annex node
```

## 运行

### 1. 启动容器

```bash
./scripts/fetch_git_annex.sh
docker pull "minio/minio:latest"
docker compose up --build -d
```

如果你本机需要代理来访问 Debian / npm / Docker Hub，这个项目当前默认把构建代理参数指向：

- `HTTP_PROXY=http://127.0.0.1:7890`
- `HTTPS_PROXY=http://127.0.0.1:7890`
- `ALL_PROXY=socks5://127.0.0.1:7890`

并且在 `docker-compose.yml` 的 `build.network` 中使用了 `host`，这样 Dockerfile 里的 `apt-get` 和 `npm install` 才能真正访问宿主机上的本地代理。

另外，两个自定义镜像都已经把 Debian 软件源切到了清华镜像的传统 `/etc/apt/sources.list` 格式，并显式移除了默认的 `deb822` 源文件，避免源配置混用。

由于这个项目的构建链路需要先在容器里安装 `ca-certificates`，如果你的代理会拦截 HTTPS 证书，那么初始 `apt update` 不能直接走 HTTPS 源。当前 Dockerfile 改成了 HTTP 版清华源，等基础证书装好后再使用 HTTPS 访问其他服务。

镜像里还额外安装了 `netbase`。这不是为了 shell 工具，而是为了给 `git-annex` 提供 `/etc/protocols`，否则某些网络 remote 在初始化时会报 `getProtocolByName("tcp")` 相关错误。

构建代理只在 Docker build 阶段使用，不会再保留到运行时容器环境中，避免运行中的 `git-annex` 错误地继承 `127.0.0.1:7890` 这类仅宿主机有效的代理地址。

`node` 镜像里的 `npm install` 也做了同样的兼容处理：

- registry 切到 `http://registry.npmmirror.com`
- 构建阶段关闭 `strict-ssl`

这是为了适配本地代理做 HTTPS 拦截的场景，避免构建卡在 npm 包下载。

### 2. 跑 demo

```bash
docker compose exec node npm run demo
```

### 3. 查看状态

```bash
curl "http://127.0.0.1:3000/status"
```

### 4. 打开 MinIO 控制台

- URL: `http://127.0.0.1:9001`
- 用户名: `minioadmin`
- 密码: `minioadmin`

你会看到两个 bucket：

- `annex-main`
- `annex-backup`

## demo 做了什么

`npm run demo` 会依次执行：

1. `POST /bootstrap`
2. 生成 `demo/payload.bin` 的 v1 内容
3. `git annex add demo/payload.bin`
4. `git annex sync`
5. `git annex copy --to s3main`
6. `git annex copy --to s3backup`
7. `git annex drop demo/payload.bin`
8. `git annex get demo/payload.bin`
9. 把 `demo/payload.bin` 改写成 v2 内容
10. 再次 `git annex add`
11. 再次 `git annex sync`
12. 再次复制到两个 S3 remote
13. 输出 `git annex whereis demo/payload.bin`

## 目录结构

```text
.
├── docker-compose.yml
├── docker
│   ├── annex
│   │   ├── Dockerfile
│   │   └── entrypoint.sh
│   └── node
│       └── Dockerfile
└── node
    ├── package.json
    └── src
        ├── annex-demo.js
        ├── run-demo.js
        └── server.js
```

## 限制

- 这是最小 demo，不包含 SSH、Git daemon、Gitea 或 GitLab
- 这是双 bucket 模拟双 S3 remote，不是异构云存储联动
- 没有实现块级增量传输演示
- 没有额外做权限、租户或生产级鉴权设计

## MinIO 镜像说明

本项目当前使用官方镜像 `minio/minio:latest`。

- 选择它的原因很直接：兼容性更稳，和官方文档、社区示例更一致
- `docker-compose.yml` 里显式指定了 `server /data --address ":80" --console-address ":9001"`
- 当前使用 named volume 挂载到 `/data`，不需要你额外处理宿主机目录权限
- 容器内监听 `80` 是为了让 `git-annex` 原生 S3 remote 和 MinIO 直接兼容
- 默认只把控制台映射到宿主机 `9001`；MinIO API 不经过宿主机端口中转
- 如果你确实需要从宿主机直接访问 MinIO API，可以临时把 `9000:80` 加回 compose，但这不是 demo 的必需路径
