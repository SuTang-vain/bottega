#!/usr/local/bin/python3 -I
"""search "<query>" | get_document <docid>: ask the search service, and print what it answers."""

import json
import os
import socket
import sys
import time

SOCKET = os.environ.get("SEARCH_SOCKET", "/run/search/socket")


def main() -> int:
    tool = os.path.basename(sys.argv[0])
    # The service may still be starting when the first command comes.
    for _ in range(100):
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            conn.connect(SOCKET)
            break
        except (FileNotFoundError, ConnectionRefusedError):
            conn.close()
            time.sleep(0.2)
    else:
        print(f"{tool}: the search service is not answering", file=sys.stderr)
        return 1
    with conn:
        conn.sendall(json.dumps({"tool": tool, "args": sys.argv[1:]}).encode() + b"\n")
        chunks = []
        while chunk := conn.recv(1 << 16):
            chunks.append(chunk)
    reply = json.loads(b"".join(chunks))
    try:
        sys.stdout.write(reply["out"])
        sys.stdout.flush()
    except BrokenPipeError:
        # `get_document 9 | head`: the reader has what it wanted.
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
    return int(reply["code"])


if __name__ == "__main__":
    sys.exit(main())
