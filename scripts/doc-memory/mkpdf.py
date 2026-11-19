# Writes a valid PDF of about the given size: one page per scanned-image-like (incompressible) greyscale image.
import os, sys, zlib
target = int(float(sys.argv[1]) * 1024 * 1024); out = sys.argv[2]
w, h = 1240, 1754  # A4 at 150 dpi, 8-bit grey: about 2.1 MB raw per page
objs = []
def add(b): objs.append(b); return len(objs)
pages = []; size = 0
pages_id_placeholder = None
page_ids = []
contents = []
n = 0
while True:
    left = target - size - 3000 * (n + 2)
    if left < 4096: break
    noise = min(w * h // 4, left)  # up to a quarter noise, the rest blank: compresses like a scan
    data = zlib.compress(os.urandom(noise) + bytes(w * h - noise), 6)
    img = add(b'<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length %d >>\nstream\n' % (w, h, len(data)) + data + b'\nendstream')
    text = b'BT /F1 12 Tf 72 800 Td (Prison court register, page %d) Tj ET q 595 0 0 842 0 0 cm /Im%d Do Q' % (n + 1, n)
    cs = add(b'<< /Length %d >>\nstream\n' % len(text) + text + b'\nendstream')
    contents.append((img, cs)); size += len(data) + len(text); n += 1
font = add(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
pages_id = len(objs) + len(contents) + 1
for i, (img, cs) in enumerate(contents):
    page_ids.append(add(b'<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 %d 0 R >> /XObject << /Im%d %d 0 R >> >> /Contents %d 0 R >>' % (pages_id, font, i, img, cs)))
assert add(b'<< /Type /Pages /Kids [' + b' '.join(b'%d 0 R' % p for p in page_ids) + b'] /Count %d >>' % len(page_ids)) == pages_id
cat = add(b'<< /Type /Catalog /Pages %d 0 R >>' % pages_id)
buf = bytearray(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'); offs = []
for i, o in enumerate(objs):
    offs.append(len(buf)); buf += b'%d 0 obj\n' % (i + 1) + o + b'\nendobj\n'
x = len(buf)
buf += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1) + b''.join(b'%010d 00000 n \n' % o for o in offs)
buf += b'trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, cat, x)
open(out, 'wb').write(buf); print(out, len(buf), n, 'pages')
