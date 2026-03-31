const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  GetObjectCommand,
} = require('@aws-sdk/client-s3');

const execFileAsync = promisify(execFile);

const config = {
  repoDir: process.env.DEMO_REPO_DIR || '/workspace/repo',
  centralRepoPath: process.env.CENTRAL_REPO_PATH || '/srv/annex/central.git',
  gitAnnexBin: process.env.GIT_ANNEX_BIN || '/opt/git-annex.linux/git-annex',
  minioEndpoint: process.env.MINIO_ENDPOINT || 'http://minio',
  minioAccessKey: process.env.MINIO_ACCESS_KEY || 'minioadmin',
  minioSecretKey: process.env.MINIO_SECRET_KEY || 'minioadmin',
  minioRegion: process.env.MINIO_REGION || 'us-east-1',
  mainBucket: process.env.MINIO_MAIN_BUCKET || 'annex-main',
  backupBucket: process.env.MINIO_BACKUP_BUCKET || 'annex-backup',
  gitAuthorName: process.env.GIT_AUTHOR_NAME || 'Annex Demo',
  gitAuthorEmail: process.env.GIT_AUTHOR_EMAIL || 'annex-demo@example.com',
};
const minioUrl = new URL(config.minioEndpoint);

const s3Client = new S3Client({
  endpoint: config.minioEndpoint,
  region: config.minioRegion,
  forcePathStyle: true,
  credentials: {
    accessKeyId: config.minioAccessKey,
    secretAccessKey: config.minioSecretKey,
  },
});

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// 所有 Git / git-annex 调用都收敛到这一层，便于教学时观察实际命令。
async function runCommand(command, args, options = {}) {
  const result = await execFileAsync(command, args, {
    cwd: options.cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: config.gitAuthorName,
      GIT_AUTHOR_EMAIL: config.gitAuthorEmail,
      GIT_COMMITTER_NAME: config.gitAuthorName,
      GIT_COMMITTER_EMAIL: config.gitAuthorEmail,
      AWS_ACCESS_KEY_ID: config.minioAccessKey,
      AWS_SECRET_ACCESS_KEY: config.minioSecretKey,
    },
    maxBuffer: 1024 * 1024 * 10,
  });

  return {
    command: [command, ...args].join(' '),
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
  };
}

async function runGit(args, cwd = config.repoDir) {
  return runCommand('git', args, { cwd });
}

async function runAnnex(args, cwd = config.repoDir) {
  return runCommand(config.gitAnnexBin, args, { cwd });
}

async function retry(fn, attempts, delayMs) {
  let lastError;
  for (let index = 0; index < attempts; index += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (index < attempts - 1) {
        await sleep(delayMs);
      }
    }
  }
  throw lastError;
}

async function waitForCentralRepo() {
  const headPath = path.join(config.centralRepoPath, 'HEAD');
  await retry(async () => {
    if (!(await pathExists(headPath))) {
      throw new Error(`Central repository is not ready: ${headPath}`);
    }
  }, 30, 1000);
}

async function ensureBucket(bucketName) {
  try {
    await s3Client.send(new HeadBucketCommand({ Bucket: bucketName }));
  } catch {
    // demo 用两个 bucket 模拟两个独立的 S3 special remote。
    await s3Client.send(new CreateBucketCommand({ Bucket: bucketName }));
  }
}

async function ensureBuckets() {
  await retry(async () => {
    await ensureBucket(config.mainBucket);
    await ensureBucket(config.backupBucket);
  }, 20, 1000);
}

async function readBucketObject(bucketName, key) {
  try {
    const response = await s3Client.send(new GetObjectCommand({
      Bucket: bucketName,
      Key: key,
    }));
    const chunks = [];
    for await (const chunk of response.Body) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8').trim();
  } catch (error) {
    if (error?.name === 'NoSuchKey' || error?.Code === 'NoSuchKey') {
      return null;
    }
    throw error;
  }
}

async function ensureWorkRepo() {
  await fs.mkdir(path.dirname(config.repoDir), { recursive: true });

  const gitDir = path.join(config.repoDir, '.git');
  if (!(await pathExists(gitDir))) {
    // 这里 clone 的是 annex 容器里的中央 bare repo，并显式指定 main。
    await runGit(['clone', '--branch', 'main', config.centralRepoPath, config.repoDir], path.dirname(config.repoDir));
  }

  // 如果上一次 bootstrap 中途失败，仓库可能停在 detached HEAD 或错误分支。
  await runGit(['fetch', 'origin', 'main']);
  try {
    await runGit(['checkout', 'main']);
  } catch {
    await runGit(['checkout', '-B', 'main', 'origin/main']);
  }
  await runGit(['branch', '--set-upstream-to=origin/main', 'main']);

  await runGit(['config', 'user.name', config.gitAuthorName]);
  await runGit(['config', 'user.email', config.gitAuthorEmail]);
  // demo 的对象存储运行在 docker 私网里，需要放开 git-annex 对私网地址的访问限制。
  await runGit(['config', 'annex.security.allowed-ip-addresses', 'all']);
}

async function ensureAnnexInitialized(steps) {
  try {
    await runGit(['config', '--get', 'annex.uuid']);
    steps.push({
      step: 'annex-init',
      ok: true,
      summary: 'git-annex already initialized in working repository.',
    });
  } catch {
    const result = await runAnnex(['init', 'node-demo']);
    steps.push({
      step: 'annex-init',
      ok: true,
      command: result.command,
      stdout: result.stdout,
      stderr: result.stderr,
      summary: 'Initialized git-annex in the working repository.',
    });
  }
}

function buildS3RemoteArgs(name, bucket) {
  // git-annex 的原生 S3 remote 在非默认端口下会出现签名与 Host 头不一致的问题，
  // 所以 compose 内部把 MinIO API 直接监听在 80 端口，避免 S3 v4 签名错配。
  return [
    name,
    'type=S3',
    `bucket=${bucket}`,
    `host=${minioUrl.hostname}`,
    `region=${config.minioRegion}`,
    `protocol=${minioUrl.protocol.replace(':', '')}`,
    'requeststyle=path',
    'signature=v4',
    'encryption=none',
    'embedcreds=yes',
  ];
}

function canRecoverRemote(initError, enableError) {
  return initError.message.includes('Cannot reuse this bucket.')
    && enableError.message.includes('there is no available git remote named');
}

async function recoverRemoteFromBucket(name, bucket, args, steps) {
  // 如果 bucket 里已经写过 annex-uuid，但 git-annex 分支元数据没有同步回来，
  // 这里读取 bucket 里的 UUID 并重新注册 special remote，避免为了 demo 直接删桶。
  const bucketUuid = await readBucketObject(bucket, 'annex-uuid');
  if (!bucketUuid) {
    throw new Error(`Bucket ${bucket} already exists, but annex-uuid is missing.`);
  }

  const recoverResult = await runAnnex(['initremote', ...args, `uuid=${bucketUuid}`]);
  steps.push({
    step: `remote-${name}`,
    ok: true,
    command: recoverResult.command,
    stdout: recoverResult.stdout,
    stderr: recoverResult.stderr,
    summary: `Recovered special remote ${name} from bucket ${bucket} using annex-uuid ${bucketUuid}.`,
  });

  return true;
}

async function ensureRemote(name, bucket, steps) {
  const args = buildS3RemoteArgs(name, bucket);
  try {
    const initResult = await runAnnex(['initremote', ...args]);
    steps.push({
      step: `remote-${name}`,
      ok: true,
      command: initResult.command,
      stdout: initResult.stdout,
      stderr: initResult.stderr,
      summary: `Initialized special remote ${name}.`,
    });
    return true;
  } catch (error) {
    // 再次启动时 remote 往往已经存在，此时改成 enable 即可。
    try {
      const enableResult = await runAnnex(['enableremote', ...args]);
      steps.push({
        step: `remote-${name}`,
        ok: true,
        command: enableResult.command,
        stdout: enableResult.stdout,
        stderr: enableResult.stderr,
        summary: `Enabled existing special remote ${name}.`,
      });
      return false;
    } catch (enableError) {
      if (canRecoverRemote(error, enableError)) {
        return recoverRemoteFromBucket(name, bucket, args, steps);
      }
      throw new Error(`${error.message}\n${enableError.message}`);
    }
  }
}

async function syncAnnexMetadata(steps) {
  // initremote / recoverRemote 改写的是 git-annex 分支元数据。
  // 不把它 sync 回中央 bare repo，下次重新 clone 时就会“知道 bucket 已被占用，
  // 但仓库却不知道这个 remote 叫什么”，从而出现无法 enable 的失配状态。
  const result = await runAnnex([
    'sync',
    '--only-annex',
    '--no-content',
    '--message',
    'Persist special remote metadata',
  ]);
  steps.push({
    step: 'annex-metadata-sync',
    ok: true,
    command: result.command,
    stdout: result.stdout,
    stderr: result.stderr,
    summary: 'Synced git-annex metadata back to the central bare repository.',
  });
}

async function ensureNumCopies(steps) {
  const result = await runAnnex(['numcopies', '2']);
  steps.push({
    step: 'numcopies',
    ok: true,
    command: result.command,
    stdout: result.stdout,
    stderr: result.stderr,
    summary: 'Configured numcopies=2.',
  });
}

async function bootstrapEnvironment() {
  const steps = [];

  await waitForCentralRepo();
  steps.push({
    step: 'central-repo',
    ok: true,
    summary: `Central repository is available at ${config.centralRepoPath}.`,
  });

  await ensureBuckets();
  steps.push({
    step: 'buckets',
    ok: true,
    summary: `Buckets ${config.mainBucket} and ${config.backupBucket} are ready.`,
  });

  await ensureWorkRepo();
  steps.push({
    step: 'work-repo',
    ok: true,
    summary: `Working repository is ready at ${config.repoDir}.`,
  });

  await ensureAnnexInitialized(steps);
  const metadataChanged = [
    await ensureRemote('s3main', config.mainBucket, steps),
    await ensureRemote('s3backup', config.backupBucket, steps),
  ].some(Boolean);
  if (metadataChanged) {
    await syncAnnexMetadata(steps);
  }
  await ensureNumCopies(steps);

  return {
    ok: true,
    summary: 'Bootstrap completed.',
    steps,
  };
}

async function writeDemoPayload(version) {
  const demoDir = path.join(config.repoDir, 'demo');
  const payloadPath = path.join(demoDir, 'payload.bin');
  await fs.mkdir(demoDir, { recursive: true });

  // 用固定体积的 fake binary file 演示 annex 对象的复制与恢复。
  const header = Buffer.from(`git-annex-demo:${version}\n`, 'utf8');
  const body = Buffer.alloc(256 * 1024, version === 'v1' ? 0x11 : 0x22);
  const footer = Buffer.from(`\nupdated-at:${new Date().toISOString()}\n`, 'utf8');
  await fs.writeFile(payloadPath, Buffer.concat([header, body, footer]));
  return payloadPath;
}

async function recordStep(steps, step, summary, action) {
  const result = await action();
  steps.push({
    step,
    ok: true,
    command: result.command,
    stdout: result.stdout,
    stderr: result.stderr,
    summary,
  });
  return result;
}

async function runDemo() {
  const bootstrap = await bootstrapEnvironment();
  const steps = [...bootstrap.steps];
  const relativePayloadPath = 'demo/payload.bin';

  // v1：生成对象、同步元数据、复制到两个后端、删除本地内容、再恢复。
  await writeDemoPayload('v1');
  steps.push({
    step: 'payload-v1',
    ok: true,
    summary: 'Created demo/payload.bin with v1 content.',
  });

  await recordStep(steps, 'annex-add-v1', 'Added v1 payload to git-annex.', () =>
    runAnnex(['add', relativePayloadPath]));
  await recordStep(steps, 'annex-sync-v1', 'Synced v1 metadata to the central bare repository.', () =>
    runAnnex(['sync', '--message', 'Store payload v1']));
  await recordStep(steps, 'copy-main-v1', 'Copied v1 payload to the primary S3 remote.', () =>
    runAnnex(['copy', relativePayloadPath, '--to', 's3main']));
  await recordStep(steps, 'copy-backup-v1', 'Copied v1 payload to the backup S3 remote.', () =>
    runAnnex(['copy', relativePayloadPath, '--to', 's3backup']));
  await recordStep(steps, 'drop-local-v1', 'Dropped local v1 content after two remote copies existed.', () =>
    runAnnex(['drop', relativePayloadPath]));
  await recordStep(steps, 'get-local-v1', 'Recovered local v1 content from remote storage.', () =>
    runAnnex(['get', relativePayloadPath]));

  // v2：重写同一路径，生成新的 annex key，演示对象级新增同步。
  await writeDemoPayload('v2');
  steps.push({
    step: 'payload-v2',
    ok: true,
    summary: 'Rewrote demo/payload.bin with v2 content.',
  });

  await recordStep(steps, 'annex-add-v2', 'Updated the tracked payload to a new annex key.', () =>
    runAnnex(['add', relativePayloadPath]));
  await recordStep(steps, 'annex-sync-v2', 'Synced v2 metadata to the central bare repository.', () =>
    runAnnex(['sync', '--message', 'Update payload to v2']));
  await recordStep(steps, 'copy-main-v2', 'Copied v2 payload to the primary S3 remote.', () =>
    runAnnex(['copy', relativePayloadPath, '--to', 's3main']));
  await recordStep(steps, 'copy-backup-v2', 'Copied v2 payload to the backup S3 remote.', () =>
    runAnnex(['copy', relativePayloadPath, '--to', 's3backup']));

  const whereis = await runAnnex(['whereis', relativePayloadPath]);
  steps.push({
    step: 'whereis',
    ok: true,
    command: whereis.command,
    stdout: whereis.stdout,
    stderr: whereis.stderr,
    summary: 'Collected the final replica placement for demo/payload.bin.',
  });

  return {
    ok: true,
    summary: 'Demo completed. The payload was replicated to two S3 remotes, dropped locally, restored, and updated to a new version.',
    steps,
  };
}

async function getStatus() {
  // status 也先经过 bootstrap，保证第一次访问接口时环境已经完整。
  await bootstrapEnvironment();

  const [info, remotes, whereis] = await Promise.all([
    runAnnex(['info']),
    runGit(['remote', '-v']),
    runAnnex(['whereis', 'demo/payload.bin']).catch(() => ({
      command: 'git annex whereis demo/payload.bin',
      stdout: 'demo/payload.bin is not available yet.',
      stderr: '',
    })),
  ]);

  return {
    ok: true,
    summary: 'Collected git-annex status information.',
    info,
    remotes,
    whereis,
  };
}

module.exports = {
  bootstrapEnvironment,
  getStatus,
  runDemo,
};
