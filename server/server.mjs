import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShadowBridgeEngine } from './engine.mjs';
import { isPrivateOrLoopback, testProxyConnectivity } from './network.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(PROJECT_ROOT, 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 256 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('JSON 格式无效'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 生成供 iPhone「配置代理 → 自动」使用的 PAC 自动代理脚本
 * 局域网私有地址与本地控制台直连，其他流量交给 Mac 端 Mihomo 进行精细规则分流
 */
function buildPacScript(proxyHost, proxyPort, directMode = false) {
  if (directMode) {
    return `function FindProxyForURL(url, host) {\n  return "DIRECT";\n}\n`;
  }
  return `// ShadowBridge Auto Proxy (PAC)
// 局域网地址直连，其余流量交由 MacBook Pro 上的 Mihomo 引擎分流
function FindProxyForURL(url, host) {
  var h = host.toLowerCase();
  if (
    isPlainHostName(h) ||
    h === "localhost" ||
    h === "${proxyHost}" ||
    shExpMatch(h, "*.local") ||
    shExpMatch(h, "*.lan") ||
    shExpMatch(h, "127.*") ||
    shExpMatch(h, "10.*") ||
    shExpMatch(h, "192.168.*") ||
    shExpMatch(h, "169.254.*") ||
    /^172\\.(1[6-9]|2[0-9]|3[0-1])\\./.test(h)
  ) {
    return "DIRECT";
  }
  return "PROXY ${proxyHost}:${proxyPort}; DIRECT";
}
`;
}

/**
 * 规范化 Mihomo /proxies 返回结构，按策略组和节点分类整理给前端
 */
function normalizeProxiesResponse(raw) {
  const all = raw?.proxies || {};
  const groupTypes = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay']);
  const builtinTypes = new Set(['Direct', 'Reject', 'RejectDrop', 'Pass', 'Compatible']);

  const groups = [];
  const nodes = {};

  for (const [name, item] of Object.entries(all)) {
    const history = Array.isArray(item.history) ? item.history : [];
    const lastDelay = history.length > 0 ? history[history.length - 1].delay : null;

    if (groupTypes.has(item.type) && Array.isArray(item.all)) {
      groups.push({
        name,
        type: item.type,
        now: item.now || '',
        all: item.all,
        hidden: Boolean(item.hidden),
      });
    } else {
      nodes[name] = {
        name,
        type: item.type || 'Unknown',
        udp: Boolean(item.udp),
        delay: typeof lastDelay === 'number' && lastDelay > 0 ? lastDelay : null,
        isBuiltin: builtinTypes.has(item.type),
      };
    }
  }

  // 将 Proxy / 节点选择 排在最前面，GLOBAL 放后面
  const priority = (g) => {
    if (['Proxy', '节点选择', 'PROXY', 'Select'].includes(g.name)) return 0;
    if (g.name === 'GlobalTV') return 1;
    if (g.name === 'Others') return 2;
    if (g.name === 'GLOBAL') return 99;
    return 10;
  };
  groups.sort((a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name));

  return { groups, nodes };
}

async function main() {
  const engine = new ShadowBridgeEngine(PROJECT_ROOT);

  // 允许通过环境变量覆盖控制台端口
  if (process.env.SHADOWBRIDGE_UI_PORT) {
    engine.saveConfig({ uiPort: Number(process.env.SHADOWBRIDGE_UI_PORT) });
  }

  await engine.start();

  const sseClients = new Set();

  const server = http.createServer(async (req, res) => {
    const rawIp = req.socket.remoteAddress || '';
    const clientIp = rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;

    if (!isPrivateOrLoopback(clientIp)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: ShadowBridge only accepts LAN connections.');
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    try {
      // PAC 自动代理脚本（同时支持 GET 和 HEAD，兼容 iOS 系统检测）
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/proxy.pac') {
        const status = await engine.getStatus();
        // 如果请求通过具体 IP 访问，则优先返回该 Host IP，防止多网卡场景 IP 不一致
        const hostHeader = (req.headers.host || '').split(':')[0];
        const proxyHost = hostHeader && hostHeader !== 'localhost' && hostHeader !== '127.0.0.1'
          ? hostHeader
          : status.lanIp;
        const pac = buildPacScript(proxyHost, status.proxyPort, !status.sharingEnabled);
        res.writeHead(200, {
          'Content-Type': 'application/x-ns-proxy-autoconfig; charset=utf-8',
          'Content-Length': Buffer.byteLength(pac),
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(pac);
        }
        return;
      }

      // API 路由
      if (pathname.startsWith('/api/')) {
        if (req.method === 'GET' && pathname === '/api/status') {
          const status = await engine.getStatus();
          return sendJson(res, 200, { ...status, viewerIp: clientIp });
        }

        if (req.method === 'GET' && pathname === '/api/proxies') {
          const raw = await engine.getMihomoClient().getProxies();
          const normalized = normalizeProxiesResponse(raw);
          return sendJson(res, 200, { ok: true, ...normalized });
        }

        if (req.method === 'POST' && pathname === '/api/select') {
          const { group, name } = await readJsonBody(req);
          if (!group || !name) {
            return sendJson(res, 400, { ok: false, error: '缺少 group 或 name 参数' });
          }
          await engine.getMihomoClient().selectProxy(group, name);
          engine.recordSelectedNode(group, name);
          return sendJson(res, 200, { ok: true, group, name });
        }

        if (req.method === 'POST' && pathname === '/api/mode') {
          const { mode } = await readJsonBody(req);
          await engine.getMihomoClient().setMode(mode);
          engine.saveConfig({ preferredMode: String(mode).toLowerCase() });
          return sendJson(res, 200, { ok: true, mode: String(mode).toLowerCase() });
        }

        if (req.method === 'POST' && pathname === '/api/sharing') {
          const { enabled } = await readJsonBody(req);
          const status = await engine.setSharingEnabled(Boolean(enabled));
          return sendJson(res, 200, status);
        }

        if (req.method === 'POST' && pathname === '/api/engine') {
          const { engineMode } = await readJsonBody(req);
          const status = await engine.setEngineMode(engineMode);
          return sendJson(res, 200, status);
        }

        if (req.method === 'POST' && pathname === '/api/port') {
          const { proxyPort } = await readJsonBody(req);
          const status = await engine.setProxyPort(proxyPort);
          return sendJson(res, 200, status);
        }

        if (req.method === 'POST' && pathname === '/api/sleep') {
          const { preventSleep } = await readJsonBody(req);
          const active = engine.setPreventSleep(Boolean(preventSleep));
          return sendJson(res, 200, { ok: true, preventSleep: active });
        }

        if (req.method === 'POST' && pathname === '/api/subscription') {
          const { subscriptionUrl } = await readJsonBody(req);
          const result = await engine.updateSubscription(subscriptionUrl || null);
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/import-clash-verge') {
          const result = engine.importFromClashVergeProfile();
          if (engine.config.engineMode === 'standalone') {
            await engine.startStandaloneMihomo();
          }
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (req.method === 'POST' && pathname === '/api/delay/node') {
          const { name } = await readJsonBody(req);
          if (!name) return sendJson(res, 400, { ok: false, error: '缺少节点名称' });
          try {
            const r = await engine.getMihomoClient().testProxyDelay(name);
            return sendJson(res, 200, { ok: true, name, delay: r.delay ?? null });
          } catch (err) {
            return sendJson(res, 200, { ok: false, name, delay: null, error: err.message });
          }
        }

        if (req.method === 'POST' && pathname === '/api/delay/group') {
          const { group } = await readJsonBody(req);
          if (!group) return sendJson(res, 400, { ok: false, error: '缺少策略组名称' });
          try {
            const delays = await engine.getMihomoClient().testGroupDelay(group);
            return sendJson(res, 200, { ok: true, group, delays });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: err.message });
          }
        }

        if (req.method === 'POST' && pathname === '/api/connectivity') {
          const status = await engine.getStatus();
          if (!status.sharingEnabled) {
            return sendJson(res, 400, { ok: false, error: '代理共享未开启' });
          }
          const targets = [
            { id: 'google', label: 'Google', url: 'https://www.gstatic.com/generate_204' },
            { id: 'github', label: 'GitHub', url: 'https://github.com/robots.txt' },
            { id: 'youtube', label: 'YouTube', url: 'https://www.youtube.com/generate_204' },
            { id: 'apple', label: 'Apple 国内直连', url: 'https://captive.apple.com/hotspot-detect.html' },
          ];
          const results = await Promise.all(
            targets.map(async (t) => ({
              ...t,
              ...(await testProxyConnectivity('127.0.0.1', status.proxyPort, t.url, 6000)),
            }))
          );
          return sendJson(res, 200, { ok: true, results });
        }

        if (req.method === 'GET' && pathname === '/api/logs') {
          return sendJson(res, 200, { ok: true, logs: engine.mihomoLogs });
        }

        if (req.method === 'GET' && pathname === '/api/traffic') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write('retry: 3000\n\n');
          sseClients.add(res);

          let cancelTraffic = null;
          let closed = false;
          const attach = () => {
            if (closed) return;
            try {
              cancelTraffic = engine.getMihomoClient().subscribeTraffic(
                (sample) => {
                  if (!closed) {
                    res.write(`data: ${JSON.stringify(sample)}\n\n`);
                  }
                },
                () => {
                  if (!closed) {
                    res.write(`data: ${JSON.stringify({ up: 0, down: 0 })}\n\n`);
                  }
                }
              );
            } catch {
              // ignore
            }
          };
          attach();

          const keepalive = setInterval(() => {
            if (!closed) res.write(': ping\n\n');
          }, 15000);

          req.on('close', () => {
            closed = true;
            clearInterval(keepalive);
            if (cancelTraffic) cancelTraffic();
            sseClients.delete(res);
          });
          return;
        }

        return sendJson(res, 404, { ok: false, error: '未知 API 路径' });
      }

      // 静态前端资源
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, relPath);
      if (!fullPath.startsWith(WEB_DIR + path.sep) && fullPath !== path.join(WEB_DIR, 'index.html')) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      const stat = fs.statSync(fullPath);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        fs.createReadStream(fullPath).pipe(res);
      }
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || '服务器内部错误' });
    }
  });

  const uiPort = Number(engine.config.uiPort);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(uiPort, '0.0.0.0', resolve);
  });

  const status = await engine.getStatus();
  console.log(`[ShadowBridge] 控制台已启动: http://${status.lanIp}:${status.uiPort} (本机 http://127.0.0.1:${status.uiPort})`);
  console.log(`[ShadowBridge] iPhone 代理地址: ${status.lanIp}:${status.proxyPort} | PAC: ${status.pacUrl}`);
  console.log(`[ShadowBridge] 当前引擎模式: ${status.engineMode} | 节点数: ${status.nodeCount}`);

  let exiting = false;
  const gracefulExit = async () => {
    if (exiting) return;
    exiting = true;
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    server.close();
    await engine.shutdown();
    process.exit(0);
  };

  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);
}

main().catch((err) => {
  console.error('[ShadowBridge] 启动失败:', err);
  process.exit(1);
});
