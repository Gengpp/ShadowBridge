import http from 'node:http';

/**
 * Mihomo / Clash Meta REST API 客户端
 * 同时支持 Unix Socket（macOS）与 HTTP + Bearer Secret（Windows / 跨平台）
 */
export class MihomoClient {
  constructor(target) {
    if (typeof target === 'string') {
      this.socketPath = target;
      this.host = null;
      this.port = null;
      this.secret = '';
    } else {
      this.socketPath = target?.socketPath || null;
      this.host = target?.host || '127.0.0.1';
      this.port = target?.port ? Number(target.port) : null;
      this.secret = target?.secret || '';
    }
  }

  buildConnectionOptions(method, apiPath, headers = {}, timeoutMs = 8000) {
    const reqHeaders = { ...headers };
    if (this.secret) {
      reqHeaders.Authorization = `Bearer ${this.secret}`;
    }
    const opts = {
      path: apiPath,
      method,
      headers: reqHeaders,
      timeout: timeoutMs,
    };
    if (this.socketPath) {
      opts.socketPath = this.socketPath;
    } else {
      opts.host = this.host || '127.0.0.1';
      opts.port = this.port;
    }
    return opts;
  }

  request(method, apiPath, body = null, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const payload = body !== null ? JSON.stringify(body) : null;
      const headers = {};
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }

      const req = http.request(this.buildConnectionOptions(method, apiPath, headers, timeoutMs), (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            if (!text) return resolve({});
            try {
              resolve(JSON.parse(text));
            } catch {
              resolve({ raw: text });
            }
          } else {
            reject(new Error(`Mihomo API ${res.statusCode}: ${text || 'request failed'}`));
          }
        });
      });

      req.on('timeout', () => {
        req.destroy(new Error('Mihomo API 请求超时'));
      });
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  getVersion() {
    return this.request('GET', '/version', null, 3000);
  }

  getConfigs() {
    return this.request('GET', '/configs', null, 3000);
  }

  setMode(mode) {
    const normalized = String(mode || '').toLowerCase();
    if (!['rule', 'global', 'direct'].includes(normalized)) {
      throw new Error(`不支持的模式: ${mode}`);
    }
    return this.request('PATCH', '/configs', { mode: normalized }, 4000);
  }

  getProxies() {
    return this.request('GET', '/proxies', null, 5000);
  }

  selectProxy(groupName, proxyName) {
    const path = `/proxies/${encodeURIComponent(groupName)}`;
    return this.request('PUT', path, { name: proxyName }, 5000);
  }

  async testProxyDelay(proxyName, url = 'https://www.gstatic.com/generate_204', timeout = 5000) {
    const path = `/proxies/${encodeURIComponent(proxyName)}/delay?timeout=${encodeURIComponent(String(timeout))}&url=${encodeURIComponent(url)}`;
    return this.request('GET', path, null, timeout + 2500);
  }

  async testGroupDelay(groupName, url = 'https://www.gstatic.com/generate_204', timeout = 5000) {
    const path = `/group/${encodeURIComponent(groupName)}/delay?timeout=${encodeURIComponent(String(timeout))}&url=${encodeURIComponent(url)}`;
    return this.request('GET', path, null, timeout + 4000);
  }

  getConnections() {
    return this.request('GET', '/connections', null, 3000);
  }

  closeAllConnections() {
    return this.request('DELETE', '/connections', null, 3000);
  }

  closeConnection(id) {
    return this.request('DELETE', `/connections/${encodeURIComponent(id)}`, null, 3000);
  }

  subscribeTraffic(onSample, onError) {
    let buffer = '';
    const req = http.request(this.buildConnectionOptions('GET', '/traffic', {}, 0), (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          try {
            onSample(JSON.parse(line));
          } catch {
            // ignore malformed line
          }
        }
      });
      res.on('end', () => {
        if (onError) onError(new Error('traffic stream ended'));
      });
    });
    req.on('error', (err) => {
      if (onError) onError(err);
    });
    req.end();

    return () => {
      try {
        req.destroy();
      } catch {
        // ignore
      }
    };
  }
}
