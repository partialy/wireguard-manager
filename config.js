// config.js
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const PORT = 38080;
export const HOST = '121.196.203.176:51820';
export const WIREGUARD_DIR = '/etc/wireguard';
export const CLIENT_CONFIGS_DIR = join(WIREGUARD_DIR, 'clientConfigs');
export const WG_CONF_PATH = join(WIREGUARD_DIR, 'wg0.conf');
export const SERVER_PRIVATE_KEY_PATH = join(WIREGUARD_DIR, 'server_private.key');
export const SERVER_PUBLIC_KEY_PATH = join(WIREGUARD_DIR, 'server_public.key');

