#!/usr/bin/env bash
# Runs on the server as root; home-tunnel.ps1 copies it up with ~/maestro-tunnel.pub.
#
# Creates the "maestro-tunnel" login that a home machine uses to open a SOCKS proxy on
# the server (ssh -R 172.17.0.1:1080), so yt-dlp can reach YouTube from a home IP.
# The key may do nothing else: no shell, no other forwards, and the proxy only listens
# on the Docker bridge (172.17.0.1), which only this server's containers can reach.
set -euo pipefail

user=maestro-tunnel
listen=172.17.0.1:1080
pub=~/maestro-tunnel.pub

if ! id "$user" > /dev/null 2>&1; then
    useradd --system --create-home --shell /usr/sbin/nologin "$user"
    echo "Created user $user"
fi
# "*" instead of a locked password ("!"), which sshd refuses even for key logins
usermod -p '*' "$user"

home=$(getent passwd "$user" | cut -d: -f6)
install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
key=$(head -n 1 "$pub")
case "$key" in
    ssh-ed25519\ *) ;;
    *) echo "That isn't an ed25519 public key"; exit 1 ;;
esac
printf 'restrict,port-forwarding,permitlisten="%s" %s\n' "$listen" "$key" > "$home/.ssh/authorized_keys"
chown "$user:$user" "$home/.ssh/authorized_keys"
chmod 600 "$home/.ssh/authorized_keys"
rm -f "$pub"

# GatewayPorts lets the proxy listen on the bridge instead of only 127.0.0.1 (which
# containers can't reach). ClientAlive drops a dead tunnel within ~90 s, so a
# reconnect can take the port again.
conf=/etc/ssh/sshd_config.d/50-maestro-tunnel.conf
cat > "$conf" << EOF
# Written by Maestro's deploy/server-tunnel.sh
Match User $user
    AllowTcpForwarding remote
    GatewayPorts clientspecified
    PermitTTY no
    X11Forwarding no
    AllowAgentForwarding no
    ClientAliveInterval 30
    ClientAliveCountMax 3
EOF

if ! sshd -t; then
    rm -f "$conf"
    echo "sshd rejected the config; removed it"
    exit 1
fi
# The settings must apply to the tunnel user only
tunnel=$(sshd -T -C "user=$user,host=home,addr=192.0.2.1" | grep -E '^gatewayports ')
root=$(sshd -T -C "user=root,host=home,addr=192.0.2.1" | grep -E '^gatewayports ')
if [ "$tunnel" != "gatewayports clientspecified" ] || [ "$root" != "gatewayports no" ]; then
    rm -f "$conf"
    echo "Unexpected sshd settings (tunnel: $tunnel, root: $root); removed the config"
    exit 1
fi
systemctl reload ssh
echo "Tunnel login ready: $user may only listen on $listen"
