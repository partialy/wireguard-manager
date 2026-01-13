// wgManager.js
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
const execAsync = promisify(exec);
import qrcode from 'qrcode';
import {
  WIREGUARD_DIR,
  CLIENT_CONFIGS_DIR,
  WG_CONF_PATH,
  SERVER_PUBLIC_KEY_PATH
} from './config.js';

// 确保 clientConfigs 目录存在
await fs.mkdir(CLIENT_CONFIGS_DIR, { recursive: true, mode: 0o700 });

// 从 wg0.conf 解析服务端 Address（如 10.0.0.1/24）
async function getServerAddress() {
  const content = await fs.readFile(WG_CONF_PATH, 'utf8');
  const match = content.match(/\bAddress\s*=\s*([0-9.\/]+)/i);
  if (!match) throw new Error('无法从 wg0.conf 解析 Address');
  return match[1]; // e.g. "10.0.0.1/24"
}

// 从 CIDR 计算下一个可用 IP（简单实现，按顺序分配）
function getNextClientIP(serverCIDR, existingPeers = []) {
  const [base, mask] = serverCIDR.split('/');
  const parts = base.split('.').map(Number);
  parts[3]++; // 从 .2 开始（.1 是服务端）

  // 收集已用 IP（从注释或 AllowedIPs 提取，此处简化：只看已有 clientConfigs）
  const usedIPs = new Set();
  for (const peer of existingPeers) {
    if (peer.allowedIPs) {
      usedIPs.add(peer.allowedIPs.split('/')[0]);
    }
  }

  let ip;
  for (let i = parts[3]; i <= 254; i++) {
    ip = `${parts[0]}.${parts[1]}.${parts[2]}.${i}`;
    if (!usedIPs.has(ip)) return `${ip}/${mask}`;
  }
  throw new Error('IP 地址池耗尽');
}

// 解析 wg0.conf 中所有 Peer 的 AllowedIPs（用于 IP 分配）
async function parsePeersForIP() {
  const content = await fs.readFile(WG_CONF_PATH, 'utf8');
  const peers = [];
  let currentPeer = null;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '[Peer]') {
      currentPeer = { allowedIPs: null };
      peers.push(currentPeer);
    } else if (currentPeer && trimmed && !trimmed.startsWith('#')) {
      const [key, value] = trimmed.split('=', 2).map(s => s.trim());
      if (key === 'AllowedIPs') currentPeer.allowedIPs = value;
    }
  }
  return peers;
}

// 读取服务端公钥
async function getServerPublicKey() {
  return (await fs.readFile(SERVER_PUBLIC_KEY_PATH, 'utf8')).trim();
}

// 生成客户端配置内容
function generateClientConfig({
  clientPrivateKey,
  clientPublicKey,
  serverPublicKey,
  serverEndpoint,
  clientIP,
  dns = ''
}) {
  let config = `[Interface]\n`;
  config += `PrivateKey = ${clientPrivateKey}\n`;
  config += `Address = ${clientIP}\n`;
  if (dns) config += `DNS = ${dns}\n\n`;
  else config += '\n';

  config += `[Peer]\n`;
  config += `PublicKey = ${serverPublicKey}\n`;
  // 确保Endpoint包含端口号，默认51820
  let endpoint = serverEndpoint;
  if (!endpoint.includes(':')) {
    endpoint = `${endpoint}:51820`;
  }
  config += `Endpoint = ${endpoint}\n`;
  config += `AllowedIPs = 0.0.0.0/0\n`; // 全路由
  config += `PersistentKeepalive = 25\n`;

  return config;
}

// 保存客户端配置 + QR
async function saveClientConfig(clientName, configContent) {
  const dir = join(CLIENT_CONFIGS_DIR, clientName);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const confPath = join(dir, `${clientName}.conf`);
  const qrPath = join(dir, `${clientName}.png`);

  await fs.writeFile(confPath, configContent, { mode: 0o600 });
  const qrData = await qrcode.toBuffer(configContent, { type: 'png' });
  await fs.writeFile(qrPath, qrData, { mode: 0o600 });

  return { confPath, qrPath };
}

// ✅ 新：将新 Peer 追加到 wg0.conf，并用注释标记
async function appendPeerToConfig(clientName, clientPublicKey, clientIP) {
  if (typeof clientPublicKey !== 'string' || clientPublicKey.length !== 44) {
    throw new Error(`Invalid public key format: ${clientPublicKey}`);
  }

  const ip = clientIP.split('/')[0];
  const peerBlock = `\n# ${clientName}.start\n[Peer]\nPublicKey = ${clientPublicKey}\nAllowedIPs = ${ip}/32\n# ${clientName}.end\n`;
  await fs.appendFile(WG_CONF_PATH, peerBlock, { mode: 0o600 });
}

// ✅ 新：根据 clientName 从 wg0.conf 中移除整个标记块
async function removePeerFromConfigByName(clientName) {
  const startMarker = `# ${clientName}.start`;
  const endMarker = `# ${clientName}.end`;

  const content = await fs.readFile(WG_CONF_PATH, 'utf8');
  const lines = content.split('\n');
  const newLines = [];
  let skip = false;

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed === startMarker) {
      skip = true;
      continue;
    }

    if (trimmed === endMarker) {
      skip = false;
      continue;
    }

    if (!skip) {
      newLines.push(line);
    }
  }

  // 移除末尾空行
  while (newLines.length > 0 && newLines[newLines.length - 1] === '') {
    newLines.pop();
  }

  await fs.writeFile(WG_CONF_PATH, newLines.join('\n') + '\n', { mode: 0o600 });
}

// 重载 WireGuard 配置（热更新）
let reloadLock = false;
const RELOAD_COOLDOWN_MS = 5000;

export async function reloadWireGuard() {
  if (reloadLock) {
    throw new Error('重载操作过于频繁，请稍后再试');
  }

  reloadLock = true;
  setTimeout(() => {
    reloadLock = false;
  }, RELOAD_COOLDOWN_MS);

  return new Promise((resolve, reject) => {
    // 直接执行 wg 命令重载配置，使用 bash -c 支持进程替换语法
    exec('bash -c "wg syncconf wg0 <(wg-quick strip wg0)"', (error, stdout, stderr) => {
      reloadLock = false;
      if (error) {
        console.error('重载失败:', stderr);
        reject(new Error(`重载失败: ${stderr || error.message}`));
      } else {
        resolve();
      }
    });
  });
}

// 密钥生成（已修复）
async function generateWireGuardKeys() {
  try {
    const { stdout: privateKeyRaw } = await execAsync('wg genkey');
    const privateKey = privateKeyRaw.trim();
    const { stdout: publicKeyRaw } = await execAsync(`echo "${privateKey}" | wg pubkey`);
    const publicKey = publicKeyRaw.trim();

    if (privateKey.length !== 44 || publicKey.length !== 44) {
      throw new Error('Generated keys have invalid length');
    }
    return { privateKey, publicKey };
  } catch (err) {
    console.error('密钥生成失败:', err);
    throw new Error('无法生成 WireGuard 密钥对，请确保系统已安装 wireguard-tools');
  }
}

// 主函数：创建新客户端
export async function createClient(clientName, serverEndpoint, dns = '') {
  if (!/^[a-zA-Z0-9_-]+$/.test(clientName)) {
    throw new Error('客户端名称只能包含字母、数字、下划线、短横线');
  }

  const serverCIDR = await getServerAddress();
  const serverPublicKey = await getServerPublicKey();
  const existingPeers = await parsePeersForIP(); // 仅用于 IP 分配

  const { privateKey, publicKey } = await generateWireGuardKeys();
  const clientIP = getNextClientIP(serverCIDR, existingPeers);

  const configContent = generateClientConfig({
    clientPrivateKey: privateKey,
    clientPublicKey: publicKey,
    serverPublicKey,
    serverEndpoint,
    clientIP,
    dns
  });

  await saveClientConfig(clientName, configContent);
  await appendPeerToConfig(clientName, publicKey, clientIP); // ✅ 带标记写入
  await reloadWireGuard();

  return {
    name: clientName,
    publicKey,
    ip: clientIP,
    config: configContent
  };
}

// 列出所有客户端
export async function listClients() {
  try {
    const names = await fs.readdir(CLIENT_CONFIGS_DIR);
    return names.filter(name => !name.startsWith('.'));
  } catch {
    return [];
  }
}

// 获取单个客户端配置（用于下载）
export async function getClientConfig(clientName) {
  const confPath = join(CLIENT_CONFIGS_DIR, clientName, `${clientName}.conf`);
  const content = await fs.readFile(confPath, 'utf8');
  return content;
}

// ✅ 全新：删除客户端（基于名称标记）
export async function deleteClient(clientName) {
  if (!/^[a-zA-Z0-9_-]+$/.test(clientName)) {
    throw new Error('无效的客户端名称');
  }

  const clientDir = join(CLIENT_CONFIGS_DIR, clientName);

  // 1. 从 wg0.conf 移除标记块
  await removePeerFromConfigByName(clientName);

  // 2. （可选）从内核移除 Peer —— 但因为我们不知道公钥，跳过
  // 如果需要热删除，可考虑记录公钥到文件，但非必需，重载后自动生效

  // 3. 删除 clientConfigs 下的目录
  await fs.rm(clientDir, { recursive: true, force: true });

  // 4. 重载使删除生效
  await reloadWireGuard();

  return { success: true };
}

// 供前端获取纯文本配置
export async function getClientConfigText(clientName) {
  if (!/^[a-zA-Z0-9_-]+$/.test(clientName)) {
    throw new Error('无效的客户端名称');
  }
  const confPath = join(CLIENT_CONFIGS_DIR, clientName, `${clientName}.conf`);
  const content = await fs.readFile(confPath, 'utf8');
  return { config: content };
}

// 供前端获取base64格式的二维码
export async function getClientQRCode(clientName) {
  if (!/^[a-zA-Z0-9_-]+$/.test(clientName)) {
    throw new Error('无效的客户端名称');
  }
  const confPath = join(CLIENT_CONFIGS_DIR, clientName, `${clientName}.conf`);
  const content = await fs.readFile(confPath, 'utf8');
  // 生成base64格式的二维码
  const qrDataUrl = await qrcode.toDataURL(content, { type: 'png', errorCorrectionLevel: 'M' });
  return { qrCode: qrDataUrl };
}