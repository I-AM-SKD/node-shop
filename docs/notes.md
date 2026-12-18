# node-shop: Build & Deploy Notes

A step-by-step log of building a small Node.js API, testing it locally, running Jenkins in Docker, and preparing a hardened EC2 server to deploy it to.

> IPs and key names below are placeholders (`<EC2-IP>`, `<YOUR-IP>`). Never commit real IPs, `.pem` files or private keys.

**Contents**

1. [Build the API](#1-build-the-api)
2. [Test locally](#2-test-locally)
3. [Push to GitHub over SSH](#3-push-to-github-over-ssh)
4. [Run Jenkins in Docker](#4-run-jenkins-in-docker)
5. [SSH keys and SSH config](#5-ssh-keys-and-ssh-config)
6. [Launch the EC2 instance and connect](#6-launch-the-ec2-instance-and-connect)
7. [Harden the server](#7-harden-the-server)
8. [Install the runtime: Node, pm2, nginx](#8-install-the-runtime-node-pm2-nginx)
9. [Useful shell concepts](#9-useful-shell-concepts)
10. [Next steps](#10-next-steps)

---

## 1. Build the API

A minimal Express app with three endpoints.

```
node-shop/
├── src/
│   ├── app.js        routes (exported, no server started)
│   └── server.js     starts the server on PORT (default 3000)
├── tests/
│   └── app.test.js   Jest + Supertest tests
├── docs/notes.md     this file
└── package.json
```

| Endpoint | Returns |
|---|---|
| `GET /` | list of endpoints |
| `GET /products` | dummy cart: 3 items, `count`, `total` |
| `GET /health` | `{ status: "UP", uptime, timestamp }` |

**Why `app.js` and `server.js` are separate:** tests import `app` directly, without opening a real port. `server.js` is only used to actually run the app.

### Install packages

```bash
npm install express                    # runtime dependency
npm install -D jest supertest          # dev-only: test runner + HTTP testing
```

- `-D` (`--save-dev`) puts them in `devDependencies`, which are not needed on the production server.
- `package-lock.json` records exact versions; commit it so every install is identical.

### package.json scripts

```json
"scripts": {
  "start": "node src/server.js",
  "test": "jest"
},
"jest": { "testEnvironment": "node" }
```

> The original `"test": "npm test"` called itself forever; it was replaced with `jest`.

---

## 2. Test locally

### Automated tests

```bash
npm test
```

How Jest works:
- Finds files named `*.test.js` and runs them.
- `describe()` groups tests, `it()` / `test()` defines one test.
- `expect(value).toBe(...)`, `.toEqual(...)` etc. are assertions; a failed one fails the test.
- Exit code `0` = all passed, non-zero = something failed (this is what CI tools like Jenkins check).
- **Supertest** (`request(app).get('/products')`) sends real HTTP requests to the app in memory.

Useful variants:

```bash
npx jest --watch        # re-run on every save
npx jest -t "health"    # run only tests whose name matches
```

### Manual test

```bash
npm start                                  # "node-shop listening on port 3000"
curl http://localhost:3000/products
curl http://localhost:3000/health
curl -i http://localhost:3000/nope         # -i shows status code (404)
PORT=4000 npm start                        # run on another port
```

Stop with `Ctrl + C`.

---

## 3. Push to GitHub over SSH

Pushing over HTTPS failed (`could not read Username`) because no credentials were stored. Switched to SSH.

```bash
# 1. Show the public key and add it on GitHub: Settings → SSH and GPG keys → New SSH key
cat ~/.ssh/github.pub

# 2. Test the key
ssh -T git@github.com          # "Hi <user>! You've successfully authenticated"

# 3. Point the repo at the SSH URL and push
git remote set-url origin git@github.com:<user>/node-shop.git
git push origin main
```

`~/.ssh/config` entry so git uses the right key:

```
Host github.com
    User git
    IdentityFile ~/.ssh/github
    IdentitiesOnly yes
```

---

## 4. Run Jenkins in Docker

### Get a Docker engine in WSL (Rancher Desktop)

The first `docker run` failed with `failed to connect to the docker API at unix:///var/run/docker.sock`, meaning the Docker CLI existed but no engine was running. `sudo service docker start` failed too (`docker.service not found`), because the engine is provided by **Rancher Desktop** on Windows, not installed inside WSL.

Fix in Rancher Desktop:
1. Start Rancher Desktop and wait until it is ready.
2. **Preferences → Container Engine → dockerd (moby)** (not containerd; the `docker` CLI needs dockerd).
3. **Preferences → WSL → Integrations** → enable the Ubuntu distro.
4. Open a new WSL terminal and check:

```bash
docker ps        # empty table, no error = working
```

### Start Jenkins

```bash
docker run -d --name jenkins --restart unless-stopped \
  -p 8080:8080 -p 50000:50000 \
  -v jenkins_home:/var/jenkins_home \
  jenkins/jenkins:lts
```

| Flag | Meaning |
|---|---|
| `-d` | run in the background |
| `--name jenkins` | container name, used in later commands |
| `--restart unless-stopped` | start again after reboot / Docker restart |
| `-p 8080:8080` | Jenkins web UI |
| `-p 50000:50000` | port for Jenkins build agents |
| `-v jenkins_home:/var/jenkins_home` | named volume: jobs, plugins and settings survive container removal |
| `jenkins/jenkins:lts` | official long-term-support image |

### First login

```bash
docker exec jenkins cat /var/jenkins_home/secrets/initialAdminPassword
```

1. Open `http://localhost:8080` and paste the password.
2. **Install suggested plugins**, then create the admin user.
3. Also install the **NodeJS** plugin (Manage Jenkins → Plugins), then add a Node installation under Manage Jenkins → Tools.

Handy commands:

```bash
docker logs -f jenkins       # follow Jenkins logs
docker stop jenkins          # stop
docker start jenkins         # start again
```

> Jenkins runs on the local machine, so GitHub webhooks cannot reach it. Use `pollSCM` in the pipeline instead.

---

## 5. SSH keys and SSH config

### Recommended: separate keys per purpose

| Key | Used by | Logs in as |
|---|---|---|
| AWS `.pem` / `node-shop-admin` | me, for administration | `ubuntu` (has sudo) |
| `node-shop-deploy` | Jenkins only | `deploy` (no sudo) |

Why: if the Jenkins key leaks, delete one line from `authorized_keys` and admin access is unaffected. The admin key is never copied into Jenkins.

### Generate a key

```bash
ssh-keygen -t ed25519 -f ~/.ssh/node-shop-deploy -C "jenkins-deploy" -N ""
```

- `-t ed25519`: modern, short, secure key type.
- `-f`: output file (creates the private key and `.pub` public key).
- `-C`: comment, visible at the end of the public key line.
- `-N ""`: no passphrase (Jenkins can't type one; it stores the key encrypted in its credentials store).

### Local `~/.ssh/config`

```
Host node-shop
    HostName <EC2-IP>
    User ubuntu
    IdentityFile ~/.ssh/node-shop-admin
    IdentitiesOnly yes
    ServerAliveInterval 60

Host node-shop-deploy
    HostName <EC2-IP>
    User deploy
    IdentityFile ~/.ssh/node-shop-deploy
    IdentitiesOnly yes
```

Now `ssh node-shop` and `ssh node-shop-deploy` work without typing IPs or key paths.

- `IdentitiesOnly yes`: only try this key (avoids "too many authentication failures").
- `ServerAliveInterval 60`: keeps idle sessions from dropping.
- Private keys must be `chmod 600`.

> Update `HostName` in **both** entries whenever the EC2 public IP changes.

---

## 6. Launch the EC2 instance and connect

### Security group (AWS firewall, first layer)

| Port | Source | Why |
|---|---|---|
| 22 (SSH) | `<YOUR-IP>/32` (IPv4) | only my machine (and local Jenkins) can SSH |
| 80 (HTTP) | `0.0.0.0/0` | public website via nginx |
| 443 (HTTPS) | `0.0.0.0/0` | later, with certbot |
| 3000 | **not opened** | app is reachable only through nginx |

### Troubleshooting: `Connection timed out`

`ssh -v node-shop` showed `connect to address <EC2-IP> port 22: Connection timed out`. A **timeout** is a network problem (not a key problem; a key problem says `Permission denied`). Checks:

1. Instance is **Running** and its **Public IPv4** matches the SSH config (it changes on every stop/start; an **Elastic IP** keeps it fixed).
2. Security group allows port 22 from my IP.
3. Subnet is public (route `0.0.0.0/0 → internet gateway`).

**Actual cause:** clicking **My IP** in the console added an **IPv6** address (the browser used IPv6), but SSH to an IPv4 address comes from my **IPv4** address. Fix: add an IPv4 rule.

```bash
curl -4 ifconfig.me          # my public IPv4 → use <that>/32 in the security group
ssh node-shop                # works
```

> WSL goes out through the same public IP as Windows, so WSL itself is not the issue.

---

## 7. Harden the server

Run on the server as `ubuntu`. **Keep the current SSH session open** until step 7.6 is tested, so a mistake can't lock you out.

### 7.1 Updates and automatic security patches

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades   # choose "Yes"
```

- `apt update` refreshes the package list; `apt upgrade` installs newer versions.
- `unattended-upgrades` installs security updates automatically.

### 7.2 Create the `deploy` user (for Jenkins)

```bash
sudo adduser --disabled-password --gecos "" deploy
sudo mkdir -p /home/deploy/.ssh
sudo nano /home/deploy/.ssh/authorized_keys     # paste contents of node-shop-deploy.pub
sudo chown -R deploy:deploy /home/deploy/.ssh
sudo chmod 700 /home/deploy/.ssh
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

- `--disabled-password`: no password login at all, key only.
- `--gecos ""`: skip the name/phone prompts.
- `authorized_keys`: list of public keys allowed to log in as this user.
- `chown`/`chmod`: SSH refuses keys if the folder/file is owned by someone else or too open.
- `deploy` has **no sudo**: if the Jenkins key leaks, the attacker can't take over the server.

To revoke Jenkins' access later: delete the `jenkins-deploy` line from that file.

### 7.3 Harden SSH

```bash
sudo tee /etc/ssh/sshd_config.d/00-hardening.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
AllowUsers ubuntu deploy
EOF
sudo sshd -t && sudo systemctl restart ssh
```

| Setting | Effect |
|---|---|
| `PermitRootLogin no` | no direct root login |
| `PasswordAuthentication no` | keys only, so password guessing is useless |
| `KbdInteractiveAuthentication no` | closes the other password-style login path |
| `MaxAuthTries 3` | disconnect after 3 failed attempts |
| `AllowUsers ubuntu deploy` | only these two users may log in |

- The `00-` prefix makes this file load first; for each setting, sshd uses the **first** value it reads, so it wins over Ubuntu's own drop-in files.
- `sshd -t` checks the config for errors; the `&&` restarts only if the check passes.

### 7.4 Firewall with ufw (second layer)

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'      # needs nginx installed; otherwise: sudo ufw allow 80,443/tcp
sudo ufw enable
sudo ufw status verbose
```

> Always `allow OpenSSH` **before** `enable`, or you lock yourself out.

Result:

```
Default: deny (incoming), allow (outgoing), disabled (routed)
22/tcp (OpenSSH)           ALLOW IN    Anywhere
80,443/tcp (Nginx Full)    ALLOW IN    Anywhere
(+ the same for v6)
```

SSH shows "Anywhere" in ufw, which is fine: the **security group** already limits port 22 to my IPv4. Optional tighter rule:

```bash
sudo ufw allow from <YOUR-IP> to any port 22
sudo ufw delete allow OpenSSH
```

(Skip if the home IP changes often: it would need updating in two places.)

### 7.5 fail2ban (block repeated failed logins)

```bash
sudo apt install -y fail2ban python3-systemd
sudo tee /etc/fail2ban/jail.local <<'EOF'
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5
backend  = systemd

[sshd]
enabled = true
EOF
sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

- 5 failures within 10 minutes → that IP is banned for 1 hour.
- `jail.local` overrides the defaults in `jail.conf` (never edit `jail.conf`; updates overwrite it).
- `backend = systemd`: read login failures from the systemd journal (needs `python3-systemd`).
- `enable --now`: start now and on every boot.

### 7.6 Test before closing the original session

From the **local machine**, in a new terminal:

```bash
ssh node-shop "echo admin ok"
ssh node-shop-deploy "echo deploy ok"
```

Only close the original session once both work.

### Day-to-day commands

```bash
sudo fail2ban-client set sshd unbanip <IP>   # if I ban myself
sudo tail -f /var/log/auth.log               # watch login attempts
sudo ufw status numbered                     # list rules (delete with: sudo ufw delete <n>)
```

---

## 8. Install the runtime: Node, pm2, nginx

**What goes where:**
- **One-time server setup** (install Node, nginx, pm2): done on the server by hand. In real teams this is automated with Ansible / Terraform / EC2 user data, not Jenkins.
- **Every deploy** (copy code, `npm ci`, `pm2 restart`): Jenkins.

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx
sudo npm i -g pm2
pm2 startup        # prints a sudo command: copy and run it
```

- Node is installed via **apt** (NodeSource), **not nvm**: commands Jenkins runs over SSH don't load nvm, so `npm` would be "command not found".
- `pm2` keeps the app running, restarts it on crash, and (after `pm2 startup` + `pm2 save`) after reboot.
- pm2 runs per user: run `pm2 startup` as the user that will run the app (the `deploy` user, if Jenkins deploys as `deploy`).

### nginx reverse proxy

`/etc/nginx/sites-available/node-shop`:

```nginx
server {
    listen 80;
    server_name _;

    location / {
        proxy_pass         http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/node-shop /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

- nginx listens publicly on port 80 and forwards to the app on `127.0.0.1:3000`.
- `sites-available` holds configs; a symlink in `sites-enabled` turns one on.
- `nginx -t` validates the config before reloading.

---

## 9. Useful shell concepts

### `tee` + heredoc

```bash
sudo tee /etc/some/file <<'EOF'
line 1
line 2
EOF
```

- `<<'EOF' … EOF` (**heredoc**): everything between the markers becomes the command's input. Quoting `'EOF'` stops `$variables` from being expanded.
- `tee file`: writes its input to the file (and prints it). `tee -a` appends instead of overwriting.

### Why not `sudo cat > file` or `sudo echo > file`?

```bash
sudo cat > /etc/some/file <<'EOF'   # Permission denied
```

`sudo` applies only to `cat`; the `>` redirect is opened by **my own shell**, which is not root. With `sudo tee`, the process writing the file is root.

- My own files: `cat > file <<'EOF'`
- System (root-owned) files: `sudo tee file <<'EOF'`

---

## 10. Next steps

- [ ] Deploy the app to the server by hand once: copy code → `npm ci --omit=dev` → `pm2 start src/server.js --name node-shop` → `pm2 save` → check `http://<EC2-IP>/health`
- [ ] Jenkins: add the `node-shop-deploy` private key as an *SSH Username with private key* credential
- [ ] Jenkins: create a Pipeline job (*Pipeline script from SCM*, script path `Jenkinsfile`)
- [ ] Write the `Jenkinsfile`: `pollSCM` trigger → `npm ci` → `npm test` → copy to EC2 → `pm2 restart`
- [ ] Attach an Elastic IP so the server IP stops changing
- [ ] HTTPS with `certbot` (needs a domain)
- [ ] Later: automate server setup with Ansiblee
