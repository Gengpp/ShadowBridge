import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShadowBridgeEngine } from './engine.mjs';
import { isPrivateOrLoopback, testProxyConnectivity } from './network.mjs';
import { buildPacScript } from './pac.mjs';
import { PinAuthManager } from './security.mjs';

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

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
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

function normalizeConnectionsResponse(raw) {
  const list = Array.isArray(raw?.connections) ? raw.connections : [];
  const connections = list
    .map((c) => {
      const meta = c.metadata || {};
      return {
        id: c.id,
        host: meta.host || meta.destinationIP || 'unknown',
        dstIp: meta.destinationIP || '',
        dstPort: meta.destinationPort || '',
        network: meta.network || 'tcp',
        sourceIp: meta.sourceIP || '',
        rule: c.rule || '',
        rulePayload: c.rulePayload || '',
        chains: Array.isArray(c.chains) ? c.chains : [],
        upload: Number(c.upload) || 0,
        download: Number(c.download) || 0,
        start: c.start || '',
      };
    })
    .sort((a, b) => (b.download + b.upload) - (a.download + a.upload))
    .slice(0, 150);

  return {
    downloadTotal: Number(raw?.downloadTotal) || 0,
    uploadTotal: Number(raw?.uploadTotal) || 0,
    activeCount: list.length,
    connections,
  };
}

async function main() {
  const engine = new ShadowBridgeEngine(PROJECT_ROOT);
  const pinAuth = new PinAuthManager();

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
      // PAC 自动代理脚本（同时支持 GET 和 HEAD，兼容 iOS 系统检测，不要求 PIN）
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/proxy.pac') {
        const status = await engine.getStatus();
        const hostHeader = (req.headers.host || '').split(':')[0];
        const useHostHeader =
          hostHeader &&
          hostHeader !== 'localhost' &&
          hostHeader !== '127.0.0.1' &&
          !hostHeader.toLowerCase().endsWith('.local');
        const proxyHost = useHostHeader ? hostHeader : status.lanIp;
        const pac = buildPacScript({
          proxyHost,
          proxyPort: status.proxyPort,
          bonjourHost: status.bonjourHost,
          directMode: !status.sharingEnabled || engine.isIpBlocked(clientIp),
          directDomains: status.pacDirectDomains,
        });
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

      // 鉴权相关免密接口
      if (req.method === 'GET' && pathname === '/api/auth/status') {
        const authenticated = pinAuth.isAuthenticated(req, clientIp, engine.config);
        return sendJson(res, 200, {
          ok: true,
          pinEnabled: Boolean(engine.config.pinEnabled),
          authenticated,
          isLocal: pinAuth.isLoopback(clientIp),
        });
      }

      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const { pin } = await readJsonBody(req);
        const result = pinAuth.login(pin, clientIp, engine.config);
        if (!result.ok) {
          return sendJson(res, 401, result);
        }
        const headers = {};
        if (result.token) {
          headers['Set-Cookie'] = `sb_session=${encodeURIComponent(result.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}`;
        }
        return sendJson(res, 200, { ok: true, authenticated: true }, headers);
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        pinAuth.logout(req);
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': 'sb_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }
        );
      }

      // 其余 /api/* 接口检查 PIN 鉴权
      if (pathname.startsWith('/api/')) {
        if (!pinAuth.isAuthenticated(req, clientIp, engine.config)) {
          return sendJson(res, 401, { ok: false, authRequired: true, error: '请输入控制台 PIN 码解锁' });
        }

        if (req.method === 'GET' && pathname === '/api/status') {
          const status = await engine.getStatus();
          return sendJson(res, 200, { ...status, viewerIp: clientIp });
        }

        if (req.method === 'GET' && pathname === '/api/proxies') {
          const raw = await engine.getMihomoClient().getProxies();
          const normalized = normalizeProxiesResponse(raw);
          return sendJson(res, 200, { ok: true, ...normalized });
        }

        if (req.method === 'GET' && pathname === '/api/connections') {
          const raw = await engine.getMihomoClient().getConnections();
          return sendJson(res, 200, { ok: true, ...normalizeConnectionsResponse(raw) });
        }

        if (req.method === 'POST' && pathname === '/api/connections/close') {
          const { id } = await readJsonBody(req);
          if (id) {
            await engine.getMihomoClient().closeConnection(id);
          } else {
            await engine.getMihomoClient().closeAllConnections();
          }
          return sendJson(res, 200, { ok: true });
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

        if (req.method === 'POST' && pathname === '/api/auto-select') {
          const { group } = await readJsonBody(req);
          const result = await engine.autoSelectFastestNode(group || null, { reason: 'manual' });
          return sendJson(res, 200, result);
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

        if (req.method === 'POST' && pathname === '/api/system-proxy') {
          const { enabled } = await readJsonBody(req);
          const status = await engine.setMacSystemProxyEnabled(Boolean(enabled));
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

        if (req.method === 'POST' && pathname === '/api/launch-at-login') {
          const { enabled } = await readJsonBody(req);
          const active = engine.setLaunchAtLoginEnabled(Boolean(enabled));
          return sendJson(res, 200, { ok: true, launchAtLogin: active });
        }

        if (req.method === 'POST' && pathname === '/api/auto-failover') {
          const { enabled } = await readJsonBody(req);
          const active = engine.setAutoFailover(Boolean(enabled));
          return sendJson(res, 200, { ok: true, autoFailover: active });
        }

        if (req.method === 'POST' && pathname === '/api/pac-rules') {
          const { directDomains } = await readJsonBody(req);
          const cleaned = engine.setPacDirectDomains(directDomains);
          return sendJson(res, 200, { ok: true, pacDirectDomains: cleaned });
        }

        if (req.method === 'POST' && pathname === '/api/security/pin') {
          const { enabled, pin } = await readJsonBody(req);
          const result = engine.setPinProtection({ enabled: Boolean(enabled), pin });
          pinAuth.clearAllSessions();
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (req.method === 'POST' && pathname === '/api/devices/alias') {
          const { ip, alias } = await readJsonBody(req);
          const deviceAliases = engine.setDeviceAlias(ip, alias);
          return sendJson(res, 200, { ok: true, deviceAliases });
        }

        if (req.method === 'POST' && pathname === '/api/devices/block') {
          const { ip, blocked } = await readJsonBody(req);
          const blockedIps = engine.setIpBlocked(ip, Boolean(blocked));
          return sendJson(res, 200, { ok: true, blockedIps });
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
  console.log(`[ShadowBridge] iPhone 代理地址: ${status.lanIp}:${status.proxyPort} | 固定 PAC: ${status.bonjourPacUrl || status.pacUrl}`);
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
