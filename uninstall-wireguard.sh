#!/bin/bash

set -e

# 颜色
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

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

# 检查 root
if [ "$EUID" -ne 0 ]; then
    error "请以 root 身份运行此卸载脚本（sudo）"
fi

log "开始卸载 WireGuard 服务端..."

# 1. 停止并禁用 wg0 接口
if wg show wg0 &>/dev/null; then
    log "正在关闭 WireGuard 接口 wg0..."
    wg-quick down wg0 || true
fi

systemctl disable wg-quick@wg0 --quiet 2>/dev/null || true

# 2. 删除配置目录
WG_DIR="/etc/wireguard"
if [ -d "$WG_DIR" ]; then
    log "正在删除配置目录：$WG_DIR"
    rm -rf "$WG_DIR"
else
    warn "配置目录 $WG_DIR 不存在，跳过。"
fi

# 3. 卸载 wireguard 包（可选）
read -rp "是否卸载 wireguard 软件包？(y/N): " REMOVE_PKG
case $REMOVE_PKG in
    [Yy]*)
        if command -v apt &>/dev/null; then
            log "正在卸载 wireguard 和 wireguard-tools..."
            apt remove --purge -y wireguard wireguard-tools
            apt autoremove -y
        else
            warn "非 APT 系统，跳过包卸载。"
        fi
        ;;
    *)
        log "保留 wireguard 软件包。"
        ;;
esac

# 4. 【谨慎】清理 sysctl 配置（仅注释或提示，不强制删除）
SYSCTL_FILE="/etc/sysctl.conf"
if [ -f "$SYSCTL_FILE" ]; then
    log "检测到 sysctl 配置，为安全起见，仅提供清理建议："
    if grep -q "net.core.default_qdisc=fq\|net.ipv4.tcp_congestion_control=bbr\|net.ipv4.ip_forward = 1" "$SYSCTL_FILE"; then
        warn "以下配置可能由 WireGuard 安装脚本添加，如需清理请手动编辑："
        echo "  - net.core.default_qdisc=fq"
        echo "  - net.ipv4.tcp_congestion_control=bbr"
        echo "  - net.ipv4.ip_forward = 1"
        warn "路径：$SYSCTL_FILE"
    fi
fi

# 5. 提示防火墙规则（无法自动清理，因规则无唯一标识）
warn "注意：iptables 的 FORWARD/MASQUERADE 规则无法自动清理。"
warn "如需彻底清除，请手动执行："
echo "  iptables -D FORWARD -i wg0 -j ACCEPT 2>/dev/null || true"
echo "  iptables -t nat -D POSTROUTING -o \$(ip route show default | awk '{print \$5}' | head -n1) -j MASQUERADE 2>/dev/null || true"

log "✅ WireGuard 卸载完成！"