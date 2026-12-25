# Counts packets, bytes and appearances of a text on every link of this network
# namespace. Prints the totals so far on SIGUSR1. Used by e2e.mjs, scenario listen.
import json, signal, socket, sys

mark = sys.argv[1].encode()
seen = {'packets': 0, 'bytes': 0, 'found': 0, 'lost': 0}
s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.ntohs(3))
s.setsockopt(socket.SOL_SOCKET, 33, 256 << 20)          # SO_RCVBUFFORCE
s.settimeout(0.1)

def tell(*_):
    seen['lost'] += int.from_bytes(s.getsockopt(263, 6, 8)[4:8], sys.byteorder)   # PACKET_STATISTICS
    print(json.dumps(seen), flush=True)

signal.signal(signal.SIGUSR1, tell)
while True:
    try: p = s.recv(262144)
    except socket.timeout: continue
    seen['packets'] += 1; seen['bytes'] += len(p); seen['found'] += p.count(mark)
