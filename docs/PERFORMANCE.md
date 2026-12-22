# Running well on a small server

Opus is meant for one 2 GB server, next to Tailscale. One Node process, one SQLite file, no queue, cache or search service.

## Budget

| What | Limit | How it is kept |
|---|---|---|
| Opus memory | 900 MB hard stop | `mem_limit` in `docker-compose.yml`. If something ran away, only Opus restarts |
| JavaScript heap | 384 MB | start command in the `Dockerfile` |
| Container logs | 15 MB each | three files of 5 MB |
| Heavy jobs at once | 1 | mail, bank, money, backups and paystubs share one queue (`src/scheduler.ts`) |
| Failing jobs | wait longer each time, up to an hour | same file |
| Activity log | 180 days | money, mail, clients, notes and files are never pruned |
| Backups | newest 14 daily copies | `src/backups.ts` |

## Measured

On a development machine (4 CPUs, 16 GB, Node 22), **not on the server**, with the same made-up data for both versions:
2,895 transactions, 9,000 emails, 40,000 log lines, 25 subscriptions, 60 clients.

| | Before | After |
|---|---|---|
| Memory when idle | 256 MB in 3 processes | 46 MB in 1 |
| Memory after 40 page loads | 538 MB | 56 MB |
| Ready after start | 2.6 s | 0.3 s |
| Building the dashboard data after something changed | 192 ms | 20 ms |
| Page data when nothing changed | 225 ms (built every time) | 2 ms (reused), or a "nothing new" reply with no body |
| Page data sent | 209 KB, uncompressed | 17 KB |
| Working out the outlook | 83 ms | 3 ms |
| Morning brief | 86 ms | 11 ms |
| First JavaScript file (gzip) | 156 KB | 113 KB, the rest loads per page |

Expect different numbers on the server, with real mail and bank sync running. Settings, **System** shows the real ones:
memory, disk, answer times, and each job's last run and last error.

Most of the saving comes from compiling the TypeScript when the image is built (instead of on the server at every start),
loading only the two Google libraries Opus uses, and reusing answers until the database changes.

## Measure it yourself

```bash
cd agent && npm run build && npm run bench
```
On the server:
```bash
docker stats --no-stream
```

## Building on the server

The image build is the heaviest moment. The dashboard step alone peaked near 300 MB. If a build is ever killed on a 2 GB server, add swap once (see [DEPLOY.md](DEPLOY.md)) and build again; the running copy stays up until the new one is ready.
