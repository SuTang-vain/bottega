#!/bin/bash
sudo iptables -D DOCKER-USER -j BENCH-NET 2>/dev/null || true
sudo iptables -F BENCH-NET 2>/dev/null || true
sudo iptables -X BENCH-NET 2>/dev/null || true
echo "containers have the internet again"
