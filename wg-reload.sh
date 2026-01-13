#!/bin/sh
exec wg syncconf wg0 <(wg-quick strip /etc/wireguard/wg0.conf)