# Server and pipeline setup

How the node-shop server, pipeline and HTTPS were set up, why they were built this way, and the problems solved along the way. For the architecture and everyday commands, see the [README](../README.md).

Values in angle brackets, such as `<EC2-IP>`, are placeholders.

1. [Design decisions](#1-design-decisions)
2. [AWS network rules](#2-aws-network-rules)
3. [SSH access](#3-ssh-access)
4. [Server hardening](#4-server-hardening)
5. [Node.js, pm2 and nginx](#5-nodejs-pm2-and-nginx)
6. [Jenkins](#6-jenkins)
7. [Domain and HTTPS](#7-domain-and-https)
8. [Problems solved](#8-problems-solved)
9. [Possible improvements](#9-possible-improvements)

## 1. Design decisions

| Decision | Reason |
|---|---|
| `app.js` is separate from `server.js` | Tests import the app directly, without opening a port. |
| nginx sits in front of the app | It handles HTTPS, and port 3000 stays closed to the internet. |
| Jenkins has its own user and SSH key | `deploy` has no sudo. If its key leaks, it can be revoked without affecting admin access. |
| Node.js is installed with apt, not nvm | Commands that Jenkins runs over SSH don't load nvm, so `npm` wouldn't be found. |
| Jenkins polls GitHub | Jenkins runs on a local machine that GitHub webhooks can't reach. |
| The pipeline checks `/health` after deploying | A build passes only if the new version is responding. |

## 2. AWS network rules

Security group rules for incoming traffic:

| Port | Source | Purpose |
|---|---|---|
| 22 | `<YOUR-IP>/32` | SSH, from one address only |
| 80 | `0.0.0.0/0` | HTTP, redirected to HTTPS |
| 443 | `0.0.0.0/0` | HTTPS |

## 3. SSH access

| Key | Used by | Logs in as |
|---|---|---|
| `node-shop-admin` | Administrator | `ubuntu` (sudo) |
| `node-shop-deploy` | Jenkins | `deploy` (no sudo) |

Generate the deploy key. It has no passphrase because Jenkins uses it unattended and stores it encrypted.

```bash
ssh-keygen -t ed25519 -f ~/.ssh/node-shop-deploy -C "jenkins-deploy" -N ""
```

Local `~/.ssh/config`:

```
Host node-shop-admin
    HostName <EC2-IP>
    User ubuntu
    IdentityFile ~/.ssh/node-shop-admin
    IdentitiesOnly yes

Host node-shop-deploy
    HostName <EC2-IP>
    User deploy
    IdentityFile ~/.ssh/node-shop-deploy
    IdentitiesOnly yes
```

## 4. Server hardening

Run as `ubuntu`. Keep the current session open until both logins have been tested in a new terminal, so a mistake can't lock you out.

**Automatic security updates**

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

**Deploy user**

```bash
sudo adduser --disabled-password --gecos "" deploy
sudo mkdir -p /home/deploy/.ssh
sudo nano /home/deploy/.ssh/authorized_keys     # paste node-shop-deploy.pub
sudo chown -R deploy:deploy /home/deploy/.ssh
sudo chmod 700 /home/deploy/.ssh
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

**SSH: keys only, no root login**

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

sshd uses the first value it reads for each setting. The `00-` prefix makes this file load before Ubuntu's own.

**Firewall**

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH          # must come before enable
sudo ufw allow 80,443/tcp
sudo ufw enable
```

**fail2ban:** five failed logins within 10 minutes blocks the address for an hour.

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
```

## 5. Node.js, pm2 and nginx

**Install**

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx
sudo npm i -g pm2
```

**First deploy**, from the project folder on the local machine:

```bash
ssh node-shop-deploy 'mkdir -p ~/node-shop'
scp -r src package.json package-lock.json ecosystem.config.js node-shop-deploy:~/node-shop/
```

Then on the server as `deploy`:

```bash
cd ~/node-shop
npm ci --omit=dev
pm2 start ecosystem.config.js
pm2 save
curl localhost:3000/health
```

**Start on boot**, as `ubuntu`:

```bash
sudo pm2 startup systemd -u deploy --hp /home/deploy
```

**nginx**, in `/etc/nginx/sites-available/node-shop`:

```nginx
server {
    listen 80;
    server_name shop.lazyskd.com;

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

## 6. Jenkins

```bash
docker run -d --name jenkins --restart unless-stopped \
  -p 8080:8080 \
  -v jenkins_home:/var/jenkins_home \
  jenkins/jenkins:lts
```

The named volume keeps jobs, plugins and settings if the container is replaced.

1. Open `http://localhost:8080`, install the suggested plugins and add the **NodeJS** plugin.
2. Add the Node installation, credential and environment variable listed in the [README](../README.md#jenkins-setup).
3. Create a Pipeline job using *Pipeline script from SCM*, with branch `*/main` and script path `Jenkinsfile`.
4. Run the job once by hand. Jenkins reads the polling schedule from the `Jenkinsfile` during that build.

## 7. Domain and HTTPS

1. In Cloudflare, add an `A` record for `shop` that points to the server, set to **DNS only**.
2. Get the certificate on the server. Certbot adds the HTTPS settings to the nginx config and renews the certificate automatically.

   ```bash
   sudo apt install -y certbot python3-certbot-nginx
   sudo certbot --nginx -d shop.lazyskd.com
   sudo certbot renew --dry-run
   ```

3. In Cloudflare, set SSL/TLS to **Full (strict)**, then switch the record to **Proxied**.

*Flexible* mode would cause a redirect loop: Cloudflare would connect over HTTP, and nginx would keep redirecting to HTTPS.

## 8. Problems solved

**SSH to the new server timed out.** A timeout points to the network, while a key problem gives `Permission denied`. The AWS console's *My IP* button had added an IPv6 address, but SSH was connecting over IPv4. Adding the IPv4 address, found with `curl -4 ifconfig.me`, fixed it.

**The first Jenkins build failed within seconds.** The console output showed that the `Jenkinsfile` asked for a Node installation called `node22`, but it was named `node 22` in Jenkins. Renaming it fixed the build.

**Docker commands failed in WSL.** The Docker CLI was installed, but no engine was running. The engine came from Rancher Desktop on Windows, and needed the `dockerd (moby)` engine and WSL integration turned on.

## 9. Possible improvements

- Keep previous releases on the server so a bad deploy can be rolled back.
- Monitor `/health` and send an alert when it fails.
- Automate the server setup with Ansible.
