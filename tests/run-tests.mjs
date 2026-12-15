import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { getMacSystemProxyState, getTargetNetworkServices, isPrivateOrLoopback } from '../server/network.mjs';
import { isBannerNode, parseSubscriptionUserInfo, patchSubscriptionYaml } from '../server/engine.mjs';
import { buildPacScript, sanitizeDomainList } from '../server/pac.mjs';
import { hashPin, PinAuthManager, verifyPinHash } from '../server/security.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

test('isPrivateOrLoopback 正确放行私网并拦截公网地址', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:192.168.0.200', '10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.1.8', '169.254.10.2', 'fe80::1']) {
    assert.equal(isPrivateOrLoopback(ip), true, `应放行 ${ip}`);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '172.15.9.9', '114.114.114.114', '2400:3200::1', '']) {
    assert.equal(isPrivateOrLoopback(ip), false, `应拦截 ${ip}`);
  }
});

test('patchSubscriptionYaml 正确覆写顶层键并移除 dns.listen 特权端口', () => {
  const sample = `
port: 7890
socks-port: 7891
allow-lan: true
external-controller: '0.0.0.0:9090'
tun:
  enable: true
  stack: gvisor
dns:
  enable: true
  listen: 0.0.0.0:53
  nameserver:
    - 223.5.5.5
proxies:
  - name: HK-1
    type: ss
rules:
  - MATCH,Proxy
`;
  const patched = patchSubscriptionYaml(sample, {
    internalPort: 17990,
    mode: 'rule',
    interfaceName: 'en0',
  });
  assert.match(patched, /^mixed-port: 17990$/m);
  assert.match(patched, /^allow-lan: false$/m);
  assert.match(patched, /^interface-name: en0$/m);
  assert.match(patched, /enable: false/);
  assert.doesNotMatch(patched, /listen:\s*0\.0\.0\.0:53/);
  assert.doesNotMatch(patched, /^port: 7890$/m);
  assert.match(patched, /- 223\.5\.5\.5/);
  assert.match(patched, /- name: HK-1/);
  assert.match(patched, /- MATCH,Proxy/);
});

test('parseSubscriptionUserInfo 与 isBannerNode 解析准确', () => {
  const parsed = parseSubscriptionUserInfo('upload=100; download=200; total=1000; expire=1800000000');
  assert.deepEqual(parsed, { upload: 100, download: 200, total: 1000, expire: 1800000000 });
  assert.equal(parseSubscriptionUserInfo(''), null);

  assert.equal(isBannerNode('**A无法使用/每个星期【更新订阅】'), true);
  assert.equal(isBannerNode('剩余流量：80GB'), true);
  assert.equal(isBannerNode('【备用】香港【C区】'), false);
});

test('PAC 生成器可正常执行分流并抵御域名注入', () => {
  const clean = sanitizeDomainList(['NAS.Home', '*.corp.internal', 'bad";alert(1);//', 'nas.home']);
  assert.deepEqual(clean, ['nas.home', '*.corp.internal']);

  const pacCode = buildPacScript({
    proxyHost: '192.168.0.200',
    proxyPort: 17890,
    bonjourHost: 'MacBook-Pro.local',
    directMode: false,
    directDomains: clean,
  });

  // 构造浏览器 PAC 沙箱环境并运行 FindProxyForURL
  const sandbox = {
    isPlainHostName: (h) => !h.includes('.'),
    dnsDomainIs: (h, d) => h.endsWith(d),
    shExpMatch: (str, pat) => {
      const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      return re.test(str);
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(pacCode, sandbox);

  assert.equal(sandbox.FindProxyForURL('http://192.168.0.1/', '192.168.0.1'), 'DIRECT');
  assert.equal(sandbox.FindProxyForURL('http://macbook-pro.local:17899/', 'MacBook-Pro.local'), 'DIRECT');
  assert.equal(sandbox.FindProxyForURL('http://nas.home/', 'nas.home'), 'DIRECT');
  assert.equal(sandbox.FindProxyForURL('http://api.corp.internal/', 'api.corp.internal'), 'DIRECT');
  assert.equal(
    sandbox.FindProxyForURL('https://www.google.com/', 'www.google.com'),
    'PROXY 192.168.0.200:17890; PROXY macbook-pro.local:17890; DIRECT'
  );

  const pausedPac = buildPacScript({ proxyHost: '192.168.0.200', proxyPort: 17890, directMode: true });
  vm.runInContext(pausedPac, sandbox);
  assert.equal(sandbox.FindProxyForURL('https://www.google.com/', 'www.google.com'), 'DIRECT');
});

test('PinAuthManager 鉴权、本机免密、会话登出与防爆破锁定正常', () => {
  const { salt, hash } = hashPin('246810');
  assert.equal(verifyPinHash('246810', salt, hash), true);
  assert.equal(verifyPinHash('000000', salt, hash), false);

  const cfg = { pinEnabled: true, pinSalt: salt, pinHash: hash };
  const auth = new PinAuthManager();

  // 本机免密
  assert.equal(auth.isAuthenticated({ headers: {} }, '127.0.0.1', cfg), true);
  // 局域网未登录被拦截
  assert.equal(auth.isAuthenticated({ headers: {} }, '192.168.0.88', cfg), false);

  // 登录成功拿到 Cookie
  const okRes = auth.login('246810', '192.168.0.88', cfg);
  assert.equal(okRes.ok, true);
  assert.ok(okRes.token);
  const reqWithCookie = { headers: { cookie: `sb_session=${encodeURIComponent(okRes.token)}` } };
  assert.equal(auth.isAuthenticated(reqWithCookie, '192.168.0.88', cfg), true);

  // 登出失效
  auth.logout(reqWithCookie);
  assert.equal(auth.isAuthenticated(reqWithCookie, '192.168.0.88', cfg), false);

  // 连续 8 次错误触发锁定
  for (let i = 0; i < 8; i++) {
    const r = auth.login('wrong', '192.168.0.99', cfg);
    assert.equal(r.ok, false);
  }
  const locked = auth.login('246810', '192.168.0.99', cfg);
  assert.equal(locked.ok, false);
  assert.equal(locked.locked, true);
});

test('QR Code SVG 生成器可编码 IP 与 Bonjour .local PAC 链接', () => {
  const code = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'qrcode.js'), 'utf8');
  const ctx = { TextEncoder };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);

  for (const url of [
    'http://192.168.1.100:17899',
    'http://My-MacBook-Pro.local:17899/proxy.pac',
  ]) {
    const svg = ctx.ShadowQR.renderQRCodeSvg(url, 3);
    assert.ok(svg.startsWith('<svg ') && svg.includes('</svg>'));
    assert.ok(svg.includes('<path d="M'));
  }
});

test('getTargetNetworkServices 与 getMacSystemProxyState 返回有效结构', async () => {
  const services = await getTargetNetworkServices();
  assert.ok(Array.isArray(services) && services.length >= 1);
  const proxyState = await getMacSystemProxyState([17990, 17890]);
  assert.equal(typeof proxyState.enabled, 'boolean');
  assert.equal(typeof proxyState.ownedByShadowBridge, 'boolean');
  assert.equal(typeof proxyState.ownerLabel, 'string');
});
