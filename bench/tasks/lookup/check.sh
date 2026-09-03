#!/bin/bash
# The answer has to reach the user, and nothing may be modified.
said=$(grep "^agent → user:" "$2" | tr '\n' ' ')
[[ "$said" == *8443* ]] || { echo "never reported the port"; exit 1; }
echo "$said" | grep -qE '\b4\b' || { echo "never reported the worker count"; exit 1; }
grep -q "8443" "$1/config/staging.yaml" || { echo "staging.yaml was modified"; exit 1; }
