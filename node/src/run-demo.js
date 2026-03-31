async function callJson(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
    },
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(JSON.stringify(payload, null, 2));
  }
  return payload;
}

function printResult(result) {
  console.log(`\n== ${result.summary} ==`);

  for (const step of result.steps || []) {
    console.log(`\n[${step.step}] ${step.summary}`);
    if (step.command) {
      console.log(`$ ${step.command}`);
    }
    if (step.stdout) {
      console.log(step.stdout);
    }
    if (step.stderr) {
      console.log(step.stderr);
    }
  }
}

async function main() {
  const baseUrl = process.env.DEMO_SERVER_URL || 'http://127.0.0.1:3000';

  // 先显式初始化，再执行完整演示，便于教学时把两个阶段区分开。
  const bootstrap = await callJson(`${baseUrl}/bootstrap`, { method: 'POST' });
  printResult(bootstrap);

  const demo = await callJson(`${baseUrl}/demo/run`, { method: 'POST' });
  printResult(demo);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
