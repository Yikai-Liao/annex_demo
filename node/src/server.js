const http = require('node:http');
const { bootstrapEnvironment, getStatus, runDemo } = require('./annex-demo');

const port = Number(process.env.PORT || 3000);

let activeJob = Promise.resolve();

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(payload, null, 2));
}

function runSerialized(task) {
  // 同一时间只执行一个 Git / annex 任务，避免并发写仓库把 demo 搅乱。
  const nextJob = activeJob.then(task, task);
  activeJob = nextJob.catch(() => undefined);
  return nextJob;
}

const server = http.createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/status') {
      const payload = await runSerialized(() => getStatus());
      sendJson(response, 200, payload);
      return;
    }

    if (request.method === 'POST' && request.url === '/bootstrap') {
      const payload = await runSerialized(() => bootstrapEnvironment());
      sendJson(response, 200, payload);
      return;
    }

    if (request.method === 'POST' && request.url === '/demo/run') {
      const payload = await runSerialized(() => runDemo());
      sendJson(response, 200, payload);
      return;
    }

    sendJson(response, 404, {
      ok: false,
      error: 'Not found',
    });
  } catch (error) {
    sendJson(response, 500, {
      ok: false,
      error: error.message,
      stack: process.env.NODE_ENV === 'production' ? undefined : error.stack,
    });
  }
});

server.listen(port, () => {
  console.log(`annex-demo server listening on port ${port}`);
});
