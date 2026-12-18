# node-shop

A small Express API, tested and deployed to AWS EC2 by a Jenkins pipeline.

**Live:** https://shop.lazyskd.com

| Layer | Tool |
|---|---|
| App | Node.js 22, Express 5 |
| Tests | Jest, Supertest |
| CI/CD | Jenkins (in Docker, on a local machine) |
| Process manager | pm2 |
| Web server | nginx, with a Let's Encrypt certificate |
| DNS and proxy | Cloudflare |
| Server | Ubuntu on AWS EC2 |

For the full server and pipeline setup, see the [setup guide](docs/notes.md).

## Architecture

```mermaid
flowchart LR
    user["Visitor"]
    dev["Developer"]
    github["GitHub<br/>main branch"]
    cf["Cloudflare<br/>DNS and proxy"]

    subgraph local["Local machine"]
        jenkins["Jenkins<br/>in Docker"]
    end

    subgraph ec2["AWS EC2, Ubuntu"]
        nginx["nginx<br/>ports 80 and 443"]
        app["node-shop under pm2<br/>port 3000"]
    end

    user -->|HTTPS| cf
    cf -->|HTTPS| nginx
    nginx -->|HTTP, inside the server| app

    dev -->|git push| github
    jenkins -->|checks every 5 min| github
    jenkins -->|deploys over SSH| app
```

- **Visitors** reach the app only through Cloudflare's address and nginx. Port 3000 is closed to the internet.
- **nginx** handles HTTPS, redirects HTTP to HTTPS and forwards requests to the app.
- **pm2** keeps the app running, restarts it if it crashes and starts it again after a reboot.
- **Jenkins** polls GitHub because it runs on a local machine that GitHub webhooks can't reach.

## Deployment pipeline

Every push to `main` is tested and deployed automatically, usually starting within 5 minutes. The steps are defined in the [Jenkinsfile](Jenkinsfile).

```mermaid
flowchart TD
    push["Push to main"] --> poll["Jenkins finds the new commit"]
    poll --> install["Install: npm ci"]
    install --> test["Test: npm test"]
    test -->|pass| copy["Copy the code to the server over SSH"]
    test -->|fail| stop["Build fails, nothing is deployed"]
    copy --> reload["npm ci --omit=dev, then pm2 reload"]
    reload --> health["Check /health"]
    health -->|UP| ok["Build succeeds"]
    health -->|no response| bad["Build fails, new code is already on the server"]
```

There is no automatic rollback. If the health check fails, revert the commit and push again.

## API

| Endpoint | Returns |
|---|---|
| `GET /` | App name and list of endpoints |
| `GET /products` | Cart items, item count and total price |
| `GET /health` | Status, uptime and current time |

```bash
curl https://shop.lazyskd.com/health
```

```json
{ "status": "UP", "uptime": 660.2, "timestamp": "2026-12-18T19:28:22.657Z" }
```

## Run locally

Needs Node.js 22.

```bash
git clone https://github.com/I-AM-SKD/node-shop.git
cd node-shop
npm ci
npm test
npm start        # http://localhost:3000
```

Set `PORT` to use a different port: `PORT=4000 npm start`.

## Project structure

```
src/app.js             Routes
src/server.js          Starts the server
tests/app.test.js      API tests
ecosystem.config.js    pm2 settings
Jenkinsfile            CI/CD pipeline
docs/notes.md          Server and pipeline setup guide
```

## Jenkins setup

The pipeline expects these to exist in Jenkins:

| What | Name | Value |
|---|---|---|
| Plugin | NodeJS | |
| Node installation | `node22` | Node 22.x (the name must match exactly) |
| Credential | `node-shop-deploy` | SSH private key, username `deploy` |
| Global environment variable | `DEPLOY_HOST` | IP address of the server |

The job is a *Pipeline script from SCM* pointing at the `main` branch. Run it once by hand to turn polling on.

## Security

- **Network:** the server firewall (`ufw`) allows only SSH, HTTP and HTTPS. The AWS security group is a second layer, and limits SSH to a known IP.
- **SSH:** keys only, with no passwords and no root login. `fail2ban` blocks repeated failed logins.
- **Separate users:** Jenkins logs in as `deploy`, which has no sudo. Administration uses `ubuntu` with a different key.
- **Updates:** Ubuntu security updates install automatically.
- **Certificate:** certbot renews it automatically.

## Operations

`node-shop-admin` and `node-shop-deploy` are SSH aliases from `~/.ssh/config`.

| Task | Command |
|---|---|
| App status | `ssh node-shop-deploy 'pm2 ls'` |
| App logs | `ssh node-shop-deploy 'pm2 logs node-shop --lines 50 --nostream'` |
| Restart the app | `ssh node-shop-deploy 'pm2 restart node-shop'` |
| nginx errors | `ssh node-shop-admin 'sudo tail -n 50 /var/log/nginx/error.log'` |
| Certificate expiry | `ssh node-shop-admin 'sudo certbot certificates'` |

### Troubleshooting

| Problem | Likely cause |
|---|---|
| 502 Bad Gateway | The app isn't running. Check the pm2 status and logs. |
| Cloudflare error 521 or 522 | Cloudflare can't reach the server. Check that the instance and nginx are running, and that the DNS record has the right IP. |
| Too many redirects | Cloudflare's SSL mode is *Flexible*. Set it to *Full (strict)*. |
| SSH times out | The server's IP or your own IP changed. Check `~/.ssh/config` and the security group. |
| Push doesn't start a build | Jenkins isn't running, or the job has never been run by hand. Check the job's *Git Polling Log*. |

If the server's IP changes, update the Cloudflare DNS record, `~/.ssh/config` and `DEPLOY_HOST` in Jenkins.
