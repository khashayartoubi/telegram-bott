const crypto = require('crypto');

const BASE_URL = process.env.XUI_BASE_URL;
const API_TOKEN = process.env.XUI_API_TOKEN;

if (!BASE_URL || !API_TOKEN) {
  throw new Error('Missing 3x-ui environment variables');
}

const baseUrl = BASE_URL.endsWith('/') ? BASE_URL : `${BASE_URL}/`;

function parseJson(value) {
  if (!value || typeof value !== 'string') return value;

  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function getClientStats(inbound, client) {
  const candidates = [inbound.clientStats, inbound.client_stats, inbound.clients].map(parseJson);

  for (const list of candidates) {
    if (!Array.isArray(list)) continue;

    const stats = list.find(
      (item) =>
        item &&
        (String(item.email || '') === String(client.email || '') || String(item.id || '') === String(client.id || '') || String(item.subId || '') === String(client.subId || '')),
    );

    if (stats) return stats;
  }

  return null;
}

function withClientStats(client, inbound) {
  const stats = getClientStats(inbound, client);
  if (!stats) return client;

  // Different 3x-ui releases expose counters in `clientStats`, while the
  // client definition itself only contains quota and expiry configuration.
  // Prefer the live statistics whenever the panel returned them.
  return {
    ...client,
    ...stats,
    totalGB: stats.totalGB ?? stats.total ?? client.totalGB,
    expiryTime: stats.expiryTime ?? client.expiryTime,
    up: stats.up ?? client.up,
    down: stats.down ?? client.down,
  };
}

function buildSubscriptionUrl(subId) {
  const configuredBaseUrl = process.env.XUI_SUBSCRIPTION_BASE_URL?.trim();

  if (!configuredBaseUrl) {
    throw new Error('XUI_SUBSCRIPTION_BASE_URL is missing');
  }

  try {
    const base = new URL(configuredBaseUrl);
    if (!['http:', 'https:'].includes(base.protocol)) {
      throw new Error('Subscription URL must use HTTP or HTTPS');
    }

    // A placeholder is useful for non-standard subscription routes; otherwise
    // the configured base acts as a directory and receives the client subId.
    if (configuredBaseUrl.includes('{subId}')) {
      return configuredBaseUrl.replaceAll('{subId}', encodeURIComponent(subId));
    }

    return new URL(encodeURIComponent(subId), base.href.endsWith('/') ? base.href : `${base.href}/`).toString();
  } catch (error) {
    throw new Error(`Invalid XUI_SUBSCRIPTION_BASE_URL: ${error.message}`);
  }
}

function createClientRemark(countryCode) {
  const country = String(countryCode || 'VPN').toUpperCase();
  const names = {
    NL: 'VPANET-NL',
    // DE is shown to customers as DU, per the product naming convention.
    DE: 'VPANET-DU',
    CA: 'VPANET-CA',
    FR: 'VPANET-FR',
  };

  return names[country] || `VPANET-${country}`;
}

function isValidShadowsocks2022Key(value) {
  if (typeof value !== 'string' || !value) return false;

  try {
    const decoded = Buffer.from(value, 'base64');
    // Canonical Base64 prevents UUIDs/ordinary strings from being accepted by
    // Node's permissive decoder. Shadowsocks 2022 AES-256 requires 32 bytes.
    return decoded.length === 32 && decoded.toString('base64') === value;
  } catch {
    return false;
  }
}

function createShadowsocks2022Key() {
  return crypto.randomBytes(32).toString('base64');
}

function withLinkRemark(link, remark) {
  if (link.toLowerCase().startsWith('vmess://')) {
    try {
      const encoded = link.slice('vmess://'.length).trim();
      const normalized = encoded
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(Math.ceil(encoded.length / 4) * 4, '=');
      const config = JSON.parse(Buffer.from(normalized, 'base64').toString('utf8'));

      config.ps = remark;
      return `vmess://${Buffer.from(JSON.stringify(config), 'utf8').toString('base64')}`;
    } catch {
      // Fall through to the original link if a panel uses a non-standard VMess format.
      return link;
    }
  }

  try {
    const url = new URL(link);
    url.hash = remark;
    return url.toString();
  } catch {
    // Preserve a usable panel-generated link if it uses a non-standard format.
    return link;
  }
}

async function request(endpoint, options = {}) {
  const url = new URL(endpoint.replace(/^\/+/, ''), baseUrl);

  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.headers || {}),
      Authorization: `Bearer ${API_TOKEN}`,
    },
    signal: AbortSignal.timeout(20000),
  });

  const rawBody = await response.text();

  if (!rawBody.trim()) {
    throw new Error(`3x-ui returned empty response. HTTP ${response.status}`);
  }

  let data;

  try {
    data = JSON.parse(rawBody);
  } catch {
    throw new Error(`Invalid 3x-ui response: ${rawBody.slice(0, 300)}`);
  }

  if (!response.ok) {
    throw new Error(`3x-ui HTTP ${response.status}: ${data.msg || 'Request failed'}`);
  }

  return data;
}
function assertSuccess(data, operation) {
  if (data.success !== true) {
    throw new Error(`${operation} failed: ${data.msg || 'Unknown error'}`);
  }

  return data.obj;
}

function parseInboundSettings(inbound) {
  if (!inbound.settings) return {};

  if (typeof inbound.settings === 'object') {
    return inbound.settings;
  }

  try {
    return JSON.parse(inbound.settings);
  } catch {
    return {};
  }
}

async function getInbounds() {
  const data = await request('panel/api/inbounds/list');

  return assertSuccess(data, 'Get inbounds') || [];
}

async function findClient(email) {
  const inbounds = await getInbounds();

  for (const inbound of inbounds) {
    const settings = parseInboundSettings(inbound);
    const clients = settings.clients || [];

    const client = clients.find((item) => item.email === email);

    if (client) {
      return {
        ...withClientStats(client, inbound),
        inboundId: Number(inbound.id),
        inbound,
      };
    }
  }

  return null;
}

async function getClient(email) {
  return findClient(email);
}

async function findClientByIdentifier(identifier) {
  const value = String(identifier || '').trim();
  if (!value) return null;

  const inbounds = await getInbounds();
  for (const inbound of inbounds) {
    const clients = parseInboundSettings(inbound).clients || [];
    const client = clients.find((item) => String(item.id) === value || String(item.subId) === value);
    if (client) return { ...withClientStats(client, inbound), inboundId: Number(inbound.id), inbound };
  }
  return null;
}

async function validateInbounds(inboundIds) {
  const inbounds = await getInbounds();

  return inboundIds.map((inboundId) => {
    const inbound = inbounds.find((item) => Number(item.id) === Number(inboundId));

    if (!inbound) {
      throw new Error(`Inbound ${inboundId} was not found`);
    }

    if (!inbound.enable) {
      throw new Error(`Inbound ${inboundId} is disabled`);
    }

    return inbound;
  });
}

function normalizeExpiryTime(value) {
  let expiryTime = Number(value);
  if (!Number.isFinite(expiryTime) || expiryTime < 0) {
    throw new Error('Existing client has an invalid expiry time');
  }
  if (expiryTime > 0 && expiryTime < 100_000_000_000) expiryTime *= 1000;
  return expiryTime;
}

async function getRenewalTargets({ email, durationDays, trafficGb, unlimited = false }) {
  const existing = await findClient(email);
  if (!existing) throw new Error(`Cannot renew missing client ${email}`);

  const currentTotalGB = Number(existing.totalGB ?? existing.total ?? 0);
  if (!Number.isFinite(currentTotalGB) || currentTotalGB < 0) {
    throw new Error('Existing client has an invalid traffic quota');
  }

  // 3x-ui stores the quota and consumed traffic separately. Increasing the
  // quota by the package size leaves the existing consumed counters intact,
  // so the user's unused traffic remains available after renewal.
  const addedTotalGB = Number(trafficGb) * 1024 * 1024 * 1024;
  const totalGB = unlimited || currentTotalGB === 0 ? 0 : currentTotalGB + addedTotalGB;
  const currentExpiry = normalizeExpiryTime(existing.expiryTime);
  const expiryTime = Math.max(Date.now(), currentExpiry) + Number(durationDays) * 24 * 60 * 60 * 1000;

  return { totalGB, expiryTime };
}

function buildClient({ existing, email, subId, telegramId, durationDays, trafficGb, limitIp, countryCode, targetTotalGB, targetExpiryTime }) {
  const expiryTime = targetExpiryTime === undefined || targetExpiryTime === null ? Date.now() + Number(durationDays) * 24 * 60 * 60 * 1000 : normalizeExpiryTime(targetExpiryTime);

  const totalGB = targetTotalGB === undefined || targetTotalGB === null ? Number(trafficGb) * 1024 * 1024 * 1024 : Number(targetTotalGB);

  return {
    id: existing?.id || crypto.randomUUID(),
    // SS2022 uses this as the user's PSK. Supplying the UUID here (or leaving
    // the field absent on older 3x-ui releases) yields an invalid 24-byte key.
    password: isValidShadowsocks2022Key(existing?.password) ? existing.password : createShadowsocks2022Key(),
    email,
    enable: true,
    flow: existing?.flow || '',
    limitIp: Number(limitIp),
    totalGB,
    expiryTime,
    subId: existing?.subId || subId,
    tgId: String(telegramId),
    // This is visible in 3x-ui and keeps client records easy to identify.
    comment: createClientRemark(countryCode),
  };
}

async function addClient(inboundIds, client) {
  const data = await request('panel/api/clients/add', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client: {
        id: client.id,
        password: client.password,
        email: client.email,
        subId: client.subId,
        flow: client.flow,
        totalGB: client.totalGB,
        expiryTime: client.expiryTime,
        limitIp: client.limitIp,
        tgId: Number(client.tgId) || 0,
        enable: client.enable,
        comment: client.comment,
      },
      inboundIds,
    }),
  });

  assertSuccess(data, 'Add client');

  return client;
}

async function attachClient(email, inboundIds) {
  if (!inboundIds.length) return;

  const data = await request(`panel/api/clients/${encodeURIComponent(email)}/attach`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ inboundIds }),
  });

  assertSuccess(data, 'Attach client to inbounds');
}

async function updateClient(inboundId, client) {
  const data = await request(`panel/api/clients/update/${encodeURIComponent(client.email)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: client.email,
      password: client.password,
      totalGB: client.totalGB,
      expiryTime: client.expiryTime,
      limitIp: client.limitIp,
      tgId: Number(client.tgId) || 0,
      enable: client.enable,
      comment: client.comment,
    }),
  });

  assertSuccess(data, 'Update client');

  return client;
}

async function createOrUpdateClient(options) {
  const {
    email,
    subId,
    inboundId,
    inboundIds = [],
    telegramId,
    durationDays,
    trafficGb = 0,
    limitIp = 0,
    countryCode,
    targetTotalGB,
    targetExpiryTime,
  } = options;

  const existing = await findClient(email);

  // If the client exists, preserve its original inbound.
  const targetInboundId = existing ? Number(existing.inboundId) : Number(inboundId);
  const targetInboundIds = [...new Set([targetInboundId, ...inboundIds.map(Number)].filter((id) => Number.isInteger(id) && id > 0))];

  await validateInbounds(targetInboundIds);

  const client = buildClient({
    existing,
    email,
    subId,
    telegramId,
    durationDays,
    trafficGb,
    limitIp,
    countryCode,
    targetTotalGB,
    targetExpiryTime,
  });

  if (existing) {
    await updateClient(targetInboundId, client);
    await attachClient(
      email,
      targetInboundIds.filter((id) => id !== targetInboundId),
    );
  } else {
    await addClient(targetInboundIds, client);
  }

  return {
    client,
    inboundId: targetInboundId,
    inboundIds: targetInboundIds,
    isExisting: Boolean(existing),
  };
}

// These two endpoints are retained from the existing service
// implementation. They must match the API exposed by your panel.

async function getClientLinks(email) {
  const data = await request(`panel/api/clients/links/${encodeURIComponent(email)}`);

  return assertSuccess(data, 'Get client links') || [];
}

async function getSubscriptionLinks(subId) {
  const data = await request(`panel/api/clients/subLinks/${encodeURIComponent(subId)}`);

  return assertSuccess(data, 'Get subscription links') || [];
}

function collectProtocolLinks(value, links = []) {
  if (typeof value === 'string') {
    const parsed = parseJson(value);
    if (parsed !== value) return collectProtocolLinks(parsed, links);

    if (/^(vless|vmess|trojan|ss):\/\//i.test(value.trim())) {
      links.push(value.trim());
    }
    return links;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectProtocolLinks(item, links));
    return links;
  }

  if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => collectProtocolLinks(item, links));
  }

  return links;
}

async function provisionClient(options) {
  if (!options.email || !options.inboundId || !options.durationDays) {
    throw new Error('Missing required client provisioning options');
  }

  const subId = options.subId || crypto.randomBytes(12).toString('hex');

  const result = await createOrUpdateClient({
    ...options,
    subId,
  });

  const effectiveSubId = result.client.subId || subId;

  let links = collectProtocolLinks(await getClientLinks(options.email));
  if (!links.length) links = collectProtocolLinks(await getSubscriptionLinks(effectiveSubId));

  const protocolUrls = Object.fromEntries(
    ['vless', 'vmess', 'trojan', 'shadowsocks'].flatMap((protocol) => {
      const scheme = protocol === 'shadowsocks' ? 'ss://' : `${protocol}://`;
      const link = links.find((item) => typeof item === 'string' && item.startsWith(scheme));
      return link ? [[protocol, withLinkRemark(link, createClientRemark(options.countryCode))]] : [];
    }),
  );

  const vlessUrl = protocolUrls.vless;

  return {
    email: options.email,
    uuid: result.client.id,
    subId: effectiveSubId,
    inboundId: result.inboundId,
    inboundIds: result.inboundIds,
    vlessUrl,
    protocolUrls,
    subscriptionUrl: buildSubscriptionUrl(effectiveSubId),
    expiryTime: result.client.expiryTime,
    updatedExistingClient: result.isExisting,
  };
}

module.exports = {
  request,
  getClient,
  findClient,
  findClientByIdentifier,
  getRenewalTargets,
  provisionClient,
};
