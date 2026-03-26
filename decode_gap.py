"""
Standalone gap decoder using MCM_TRN.py's exact BitString Decompress.
No import from MCM_TRN to avoid its __main__ execution.
"""
import struct, io, sys, os

# ---- Verbatim from MCM_TRN.py ----
class BitString:
    buf = None
    pos = 0
    rd = 0
    uint = 0
    rmask = (0,1,3,7,0xf,0x1f,0x3f,0x7f,0xff,0x1ff,0x3ff,0x7ff,0xfff,
             0x1fff,0x3fff,0x7fff,0xffff,0x1ffff,0x3ffff,0x7ffff,0xfffff,
             0x1fffff,0x3fffff,0x7fffff,0xffffff,0x1ffffff,0x3ffffff,
             0x7ffffff,0xfffffff,0x1fffffff,0x3fffffff,0x7fffffff,0xffffffff)

    def init(self, buf):
        self.rd = 0
        self.pos = 0
        self.uint = 0
        self.buf = bytearray(buf)
        pad = len(self.buf) & 3
        if pad:
            self.buf += bytearray(pad)
        self.prepNext()

    def prepNext(self):
        self.uint = int.from_bytes(self.buf[self.pos:self.pos+4], byteorder='big')
        self.pos += 4

    def read(self, num):
        self.rd += num
        if self.rd < 0x20:
            return self.rmask[num] & (self.uint >> (0x20 - (self.rd & 0x1f)))
        else:
            self.rd += -0x20
            t = self.rmask[num] & (self.uint << (self.rd & 0x1f))
            self.prepNext()
            if self.rd:
                return t | (self.uint >> (0x20 - (self.rd & 0x1f)))
            else:
                return t


def Decompress(buf, num):
    out = bytearray()
    bs = BitString()
    bs.init(buf)
    bs.read(32)

    f18 = [([0] * 0x200) for _ in range(256)]
    f40 = bytearray(4096)

    while True:
        f14 = 9
        f38 = 0x103
        f10 = 0x1ff

        t = bs.read(f14)
        uvar4 = t
        if t == 0x100:
            break
        out.append(t & 0xFF)
        while True:
            t2 = bs.read(f14)
            if t2 == 0x100:
                return out
            if t2 == 0x102:
                break
            if t2 == 0x101:
                f14 += 1
            else:
                i = 0
                if t2 < f38:
                    i = 0
                    uvar4 = t2
                    while uvar4 > 0xFF:
                        f40[i] = f18[(uvar4 & 0xffffff3f) >> 6][(uvar4 & 0xff) * 2 + 1] & 0xFF
                        uvar4 = f18[(uvar4 & 0xffffff3f) >> 6][(uvar4 & 0xff) * 2]
                        i += 1
                else:
                    f40[0] = uvar4 & 0xFF
                    i = 1
                    uvar4 = t
                    while uvar4 > 0xFF:
                        f40[i] = f18[(uvar4 & 0xffffff3f) >> 6][(uvar4 & 0xff) * 2 + 1] & 0xFF
                        uvar4 = f18[(uvar4 & 0xffffff3f) >> 6][(uvar4 & 0xff) * 2]
                        i += 1
                uvar4 &= 0xFF
                f40[i] = uvar4
                while i >= 0:
                    out.append(f40[i])
                    i -= 1
                f18[(f38 & 0xffffff3f) >> 6][(f38 & 0xff) * 2] = t
                f18[(f38 & 0xffffff3f) >> 6][(f38 & 0xff) * 2 + 1] = uvar4
                f38 += 1
                t = t2

    return out
# ---- End of MCM_TRN copy ----


def i4(d, o): return struct.unpack_from('<I', d, o)[0]
def i2(d, o): return struct.unpack_from('<H', d, o)[0]
def f4(d, o): return struct.unpack_from('<f', d, o)[0]
def i4s(f): return struct.unpack('<I', f.read(4))[0]
def f4s(f): return struct.unpack('<f', f.read(4))[0]


def skip_to_gap(data):
    f = io.BytesIO(data)
    f.read(12)
    fc = i4s(f); cc = i4s(f); tp = i4s(f)
    if tp != 0:
        t = i4s(f); f.read(t)
        t = i4s(f); f.read(t)
        t = i4s(f); f.read(t)
    else:
        f.read(0x300 + 0x8000 + 0x10000)
    gtype = i4s(f); scale = f4s(f); cnt = i4s(f)
    offsets = [i4s(f) for _ in range(cnt)]
    c = i4s(f); d = i4s(f); f.read(c)
    return f.tell(), offsets[0], scale, gtype


def analyze(fname, W, B):
    data = open(fname, 'rb').read()
    gs, ge, scale, gtype = skip_to_gap(data)
    gap = data[gs:ge]
    total_tiles = W * B
    print(f'\n{"="*65}')
    print(f'{fname}  W={W} B={B}  scale={scale}  gap_len={len(gap):,}')

    # 1. Try decompress directly at various offsets
    print('\n[1] Direct decompress at gap offsets:')
    for skip in [0, 4, 8, total_tiles * 4, total_tiles * 4 + 4]:
        if skip >= len(gap): continue
        chunk = gap[skip:skip + min(1000000, len(gap) - skip)]
        try:
            raw = Decompress(chunk, 0x200)
            if len(raw) > 50:
                print(f'  gap[{skip}]: decompressed {len(raw)} bytes')
                print(f'    first 32 raw: {bytes(raw[:32]).hex()}')
                print(f'    as uint16: {[i2(bytes(raw), i*2) for i in range(min(16, len(raw)//2))]}')
        except Exception as e:
            pass

    # 2. Try scanning for c/d compressed blocks using REAL Decompress
    print('\n[2] Scanning (c/d pairs) with real Decompress (c<d, got>=32):')
    off = 0
    found = []
    scan_end = min(len(gap), 600000)
    while off + 8 <= scan_end and len(found) < 20:
        c = i4(gap, off)
        d_val = i4(gap, off + 4)
        if 4 < c < 5000000 and 4 < d_val < 5000000 and c < d_val:
            try:
                raw = Decompress(gap[off + 8: off + 8 + c], 0x200)
                if len(raw) >= 32:
                    found.append((off, c, d_val, len(raw)))
                    off += 8 + c
                    continue
            except Exception:
                pass
        off += 4

    if found:
        for boff, c, d_val, got in found[:15]:
            guess = ''
            for w in [512, 320, 257, 256, 192, 128, 65, 64, 32]:
                if abs(got - w * w * 2) <= w * 4: guess = f'  ~{w}x{w} uint16?'; break
                if abs(got - w * w * 3) <= w * 6: guess = f'  ~{w}x{w} RGB?'; break
                if abs(got - w * w) <= w * 2: guess = f'  ~{w}x{w} u8?'; break
            print(f'  [file+{boff+gs}] c={c} d={d_val} got={got}{guess}')
            raw = Decompress(gap[boff + 8: boff + 8 + c], 0x200)
            print(f'    first 24: {bytes(raw[:24]).hex()}')
    else:
        print('  (none found)')

    # 3. Inspect first 160 bytes of gap
    print('\n[3] First 160 bytes of gap:')
    for row in range(0, min(160, len(gap)), 16):
        hx = ' '.join(f'{gap[row+i]:02x}' for i in range(min(16, len(gap)-row)))
        print(f'  {row:4d}: {hx}')


if __name__ == '__main__':
    tests = [
        ('TrackEditor/DispMaps/Nat.trn', 5, 5),
        ('TrackEditor/DispMaps/end.trn', 6, 6),
        ('sx01_game/SX01.TRN', 3, 3),
        ('hillside_game/hillside.trn', 5, 5),
    ]
    for fname, W, B in tests:
        if os.path.exists(fname):
            analyze(fname, W, B)
