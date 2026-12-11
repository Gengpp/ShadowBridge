/**
 * 校验并标准化域名规则（防止 PAC 脚本注入）
 */
export function sanitizeDomainList(domains) {
  if (!Array.isArray(domains)) return [];
  const valid = [];
  const seen = new Set();
  for (const raw of domains) {
    const d = String(raw || '').trim().toLowerCase();
    if (!d || d.length > 200) continue;
    // 仅允许安全域名字符和通配符 *
    if (!/^[a-z0-9.*-]+$/.test(d)) continue;
    if (!seen.has(d)) {
      seen.add(d);
      valid.push(d);
    }
  }
  return valid.slice(0, 100);
}

/**
 * 生成供 iPhone「配置代理 → 自动」使用的 PAC 自动代理脚本
 * 局域网私有地址、本机 Bonjour (.local) 与用户自定义直连域名直连，
 * 其余流量交给 MacBook Pro 上的 Mihomo 引擎按规则分流
 */
export function buildPacScript({
  proxyHost,
  proxyPort,
  bonjourHost = '',
  directMode = false,
  directDomains = [],
}) {
  if (directMode) {
    return `// ShadowBridge Auto Proxy (Paused -> Direct)\nfunction FindProxyForURL(url, host) {\n  return "DIRECT";\n}\n`;
  }

  const safeProxyHost = String(proxyHost || '127.0.0.1').replace(/[^a-zA-Z0-9.:_-]/g, '');
  const safeBonjour = String(bonjourHost || '').toLowerCase().replace(/[^a-z0-9.-]/g, '');
  const safePort = Number(proxyPort) || 17890;
  const extraDirect = sanitizeDomainList(directDomains);

  const extraChecks = extraDirect
    .map((d) => {
      if (d.includes('*')) {
        return `    shExpMatch(h, ${JSON.stringify(d)})`;
      }
      return `    (h === ${JSON.stringify(d)} || dnsDomainIs(h, ${JSON.stringify('.' + d)}))`;
    })
    .join(' ||\n');

  const bonjourCheck = safeBonjour ? `    h === ${JSON.stringify(safeBonjour)} ||\n` : '';
  const extraBlock = extraChecks ? ` ||\n${extraChecks}` : '';
  const proxyReturn = safeBonjour && safeBonjour !== safeProxyHost.toLowerCase()
    ? `PROXY ${safeProxyHost}:${safePort}; PROXY ${safeBonjour}:${safePort}; DIRECT`
    : `PROXY ${safeProxyHost}:${safePort}; DIRECT`;

  return `// ShadowBridge Auto Proxy (PAC)
// 局域网私有网段、本机控制台与自定义直连域名自动直连，其余交由 MacBook Pro 上的 Mihomo 分流
function FindProxyForURL(url, host) {
  var h = host.toLowerCase();
  if (
    isPlainHostName(h) ||
    h === "localhost" ||
    h === ${JSON.stringify(safeProxyHost.toLowerCase())} ||
${bonjourCheck}    shExpMatch(h, "*.local") ||
    shExpMatch(h, "*.lan") ||
    shExpMatch(h, "127.*") ||
    shExpMatch(h, "10.*") ||
    shExpMatch(h, "192.168.*") ||
    shExpMatch(h, "169.254.*") ||
    /^172\\.(1[6-9]|2[0-9]|3[0-1])\\./.test(h)${extraBlock}
  ) {
    return "DIRECT";
  }
  return ${JSON.stringify(proxyReturn)};
}
`;
}
