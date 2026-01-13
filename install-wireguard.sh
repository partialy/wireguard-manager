#!/bin/bash

set -e  # 遇错退出

# 颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log() {
    echo -e "${GREEN}[INFO]${NC} $1"
}

warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

error() {
    echo -e "${RED}[ERROR]${NC} $1" >&2
    exit 1
}

# 检查是否为 root
if [ "$EUID" -ne 0 ]; then
    error "请以 root 身份运行此脚本（或使用 sudo）"
fi

# 检查是否为 Debian/Ubuntu
if ! command -v apt &> /dev/null; then
    error "此脚本仅支持基于 Debian/Ubuntu 的系统（需 apt 包管理器）"
fi

log "开始安装 WireGuard 服务端..."

# 1. 更新并安装 wireguard（若未安装）
if ! command -v wg &> /dev/null; then
    log "正在更新软件包列表并安装 WireGuard..."
    apt update
    apt install -y wireguard
else
    log "WireGuard 已安装，跳过安装步骤。"
fi

# 2. 启用 BBR（去重检查）
enable_bbr() {
    if ! grep -q "net.core.default_qdisc=fq" /etc/sysctl.conf; then
        echo "net.core.default_qdisc=fq" >> /etc/sysctl.conf
    fi
    if ! grep -q "net.ipv4.tcp_congestion_control=bbr" /etc/sysctl.conf; then
        echo "net.ipv4.tcp_congestion_control=bbr" >> /etc/sysctl.conf
    fi
    sysctl -p >/dev/null
    log "BBR 拥塞控制已启用。"
}
enable_bbr

# 3. 创建配置目录（安全权限）
WG_DIR="/etc/wireguard"
if [ ! -d "$WG_DIR" ]; then
    mkdir -p "$WG_DIR"
    chmod 700 "$WG_DIR"
    log "创建配置目录：$WG_DIR"
else
    warn "配置目录 $WG_DIR 已存在，将复用现有目录。"
fi

cd "$WG_DIR"
umask 077  # 确保新文件权限为 600

# 4. 生成服务端密钥对（如不存在）
if [ ! -f "server_private.key" ]; then
    log "正在生成服务端密钥对..."
    wg genkey | tee server_private.key | wg pubkey > server_public.key
else
    warn "服务端密钥已存在，跳过生成。"
fi

# 5. 获取用户输入：监听端口
read -rp "$(echo -e ${GREEN}[INPUT]${NC} 请输入监听端口（默认 51820）:)" WG_PORT
WG_PORT=${WG_PORT:-51820}

# 校验端口
if ! [[ "$WG_PORT" =~ ^[0-9]+$ ]] || [ "$WG_PORT" -lt 1 ] || [ "$WG_PORT" -gt 65535 ]; then
    error "无效端口：$WG_port，请输入 1-65535 之间的数字"
fi

# 6. 获取用户输入：虚拟 IP 段
read -rp "$(echo -e ${GREEN}[INPUT]${NC} 请输入服务端虚拟 IP（CIDR 格式，默认 10.0.0.1/24）: )" WG_ADDR
WG_ADDR=${WG_ADDR:-"10.0.0.1/24"}

# 简单 CIDR 校验（不完美但够用）
if ! [[ "$WG_ADDR" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+$ ]]; then
    error "IP 格式应为 a.b.c.d/mask（如 10.0.0.1/24）"
fi

# 7. 自动检测主网卡
MAIN_IFACE=$(ip route show default | awk '{print $5}' | head -n1)
if [ -z "$MAIN_IFACE" ]; then
    error "无法自动检测主网络接口，请手动编辑 wg0.conf 中的 PostUp/PostDown 规则"
fi
log "检测到主网卡：$MAIN_IFACE"

# 8. 生成 wg0.conf（仅服务端，无客户端）
SERVER_PRIVATE_KEY=$(cat server_private.key)

cat > wg0.conf <<EOF
[Interface]
PrivateKey = $SERVER_PRIVATE_KEY
Address = $WG_ADDR
ListenPort = $WG_PORT
PostUp = iptables -A FORWARD -i %i -j ACCEPT; iptables -t nat -A POSTROUTING -o $MAIN_IFACE -j MASQUERADE
PostDown = iptables -D FORWARD -i %i -j ACCEPT; iptables -t nat -D POSTROUTING -o $MAIN_IFACE -j MASQUERADE
EOF

chmod 600 wg0.conf
log "已生成配置文件：$WG_DIR/wg0.conf"

# 9. 启用 IP 转发（去重）
if ! grep -q "net.ipv4.ip_forward = 1" /etc/sysctl.conf; then
    echo "net.ipv4.ip_forward = 1" >> /etc/sysctl.conf
    sysctl -p >/dev/null
    log "已启用 IPv4 转发。"
else
    log "IPv4 转发已启用。"
fi

# 安装wireguard tool
if ! command -v wg &> /dev/null; then
    log "正在安装 wireguard-tools..."
    apt install -y wireguard-tools
else
    log "wireguard-tools 已安装✔️"
fi

# 10. 启动 WireGuard 并设置开机自启
log "正在启动 WireGuard 接口 wg0..."
wg-quick up wg0
systemctl enable wg-quick@wg0 --quiet

# 11. 防火墙提示
warn "请确保防火墙放行 UDP 端口 $WG_PORT（如使用 ufw：sudo ufw allow $WG_PORT/udp）"
warn "若使用云服务器（如 AWS、阿里云），还需在安全组中放行该端口。"

log "✅ WireGuard 服务端安装完成！"
echo
echo "下一步建议："
echo "1. 使用你的 Node.js 后端管理客户端配置"
echo "2. 客户端配置中的 Endpoint 应为：$(curl -s ifconfig.me):$WG_PORT"
echo "3. 服务端公钥：$(cat server_public.key)"
echo