// Serves /blob/{declared|chunked}-{N}m.pdf from /pdf: "declared" with Content-Length, "chunked" with
// Transfer-Encoding: chunked (64 KiB writes, no Content-Length). Files are read once into memory.
import http from 'node:http';
import fs from 'node:fs';
const files = {};
for (const f of fs.readdirSync('/pdf')) files[f] = fs.readFileSync('/pdf/' + f);
http
  .createServer((req, res) => {
    const m = /^\/blob\/(declared|chunked)-(\d+)m\.pdf$/.exec(req.url);
    const body = m && files[`doc-${m[2]}m.pdf`];
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    if (m[1] === 'declared') {
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': body.length });
      res.end(body);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/pdf' });
    let off = 0;
    const pump = () => {
      while (off < body.length) {
        const chunk = body.subarray(off, off + 65536);
        off += chunk.length;
        if (!res.write(chunk)) {
          res.once('drain', pump);
          return;
        }
      }
      res.end();
    };
    pump();
  })
  .listen(8080);
