"""A2S probe for Rust servers: INFO, PLAYER and RULES via the Steam server query protocol.

Usage: python3 -I tools/a2s_probe.py <ip:queryport> [<ip:queryport> ...]
Only the Python standard library is used. See docs/RESEARCH-datenquellen.md.
"""
import json
import socket
import struct
import sys

HEADER = b"\xff\xff\xff\xff"


def _req(sock, addr, payload):
    sock.sendto(payload, addr)
    data, _ = sock.recvfrom(65535)
    if data[:4] == b"\xfe\xff\xff\xff":  # split packet, Source format
        _, total, num, _ = struct.unpack("<lBBh", data[4:12])
        parts = {num: data[12:]}
        while len(parts) < total:
            d, _ = sock.recvfrom(65535)
            _, _, n, _ = struct.unpack("<lBBh", d[4:12])
            parts[n] = d[12:]
        data = b"".join(parts[i] for i in range(total))
    return data[4:]


def _cstr(b, i):
    j = b.index(b"\x00", i)
    return b[i:j].decode("utf-8", "replace"), j + 1


def info(sock, addr):
    p = HEADER + b"TSource Engine Query\x00"
    d = _req(sock, addr, p)
    if d[0:1] == b"A":  # challenge
        d = _req(sock, addr, p + d[1:5])
    i = 2
    name, i = _cstr(d, i)
    mp, i = _cstr(d, i)
    _, i = _cstr(d, i)  # folder
    _, i = _cstr(d, i)  # game
    i += 2  # app id
    players, maxp = d[i], d[i + 1]
    i += 3 + 4  # bots, type, env, visibility, vac
    ver, i = _cstr(d, i)
    edf = d[i]
    i += 1
    r = dict(name=name, map=mp, players=players, max=maxp, version=ver)
    if edf & 0x80:
        r["game_port"] = struct.unpack("<H", d[i:i + 2])[0]
        i += 2
    if edf & 0x10:
        r["server_steamid"] = struct.unpack("<Q", d[i:i + 8])[0]
        i += 8
    if edf & 0x40:
        i += 2
        _, i = _cstr(d, i)
    if edf & 0x20:
        r["keywords"], i = _cstr(d, i)
    return r


def _challenged(sock, addr, code):
    d = _req(sock, addr, HEADER + code + HEADER)
    if d[0:1] == b"A":
        return _req(sock, addr, HEADER + code + d[1:5])
    return d


def players(sock, addr):
    d = _challenged(sock, addr, b"U")
    i, out = 2, []
    for _ in range(d[1]):
        i += 1
        name, i = _cstr(d, i)
        _, dur = struct.unpack("<lf", d[i:i + 8])
        i += 8
        out.append((name, round(dur)))
    return out


def rules(sock, addr):
    d = _challenged(sock, addr, b"V")
    i, out = 3, {}
    for _ in range(struct.unpack("<H", d[1:3])[0]):
        k, i = _cstr(d, i)
        v, i = _cstr(d, i)
        out[k] = v
    return out


def probe(address, timeout=3.0):
    ip, port = address.rsplit(":", 1)
    addr = (ip, int(port))
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(timeout)
    res = {"addr": address, "info": info(s, addr)}
    for fn in (players, rules):
        try:
            res[fn.__name__] = fn(s, addr)
        except Exception as e:  # noqa: BLE001 - report and continue
            res[fn.__name__] = f"ERR {type(e).__name__}: {e}"
    return res


if __name__ == "__main__":
    for a in sys.argv[1:]:
        try:
            print(json.dumps(probe(a), ensure_ascii=False, indent=1))
        except Exception as e:  # noqa: BLE001
            print(f"{a}: no INFO response ({type(e).__name__})")
