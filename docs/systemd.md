# Run ProcessRig with systemd

The units in [deploy/systemd](../deploy/systemd/) start ProcessRig at boot, log to the journal, and restart after an unexpected exit. The control plane and the optional Docker runner run under separate service accounts. Use the user installer for a workstation or choose system units for a managed Linux host.

## Workstation or single operator

From a checkout owned by your Linux account, run:

```sh
npm ci
npm run build
sudo loginctl enable-linger "$(id -un)"
./deploy/systemd/install-user.sh
curl --fail http://127.0.0.1:7310/healthz
```

The installer uses the Node binary currently on your path, including a version manager installation. ProcessRig reads the checkout’s `.env` and defaults to `.blackarc/` for state. Run the installer again after changing the checkout location or Node binary, then run `systemctl --user restart processrig.service` once active work has finished. Use `systemctl --user status processrig.service` and `journalctl --user -u processrig.service -f` to inspect it.

### Private Tailscale access

For the workstation setup, install Tailscale, sign this machine in as the operator, and enable HTTPS for the tailnet. Then run:

```sh
./deploy/systemd/install-user.sh --tailscale
sudo tailscale serve --bg --https=7310 http://127.0.0.1:17310
tailscale serve status
```

Use the HTTPS address printed by Tailscale on another device signed in as the same tailnet user. The gateway accepts identity headers from Serve on a loopback-only listener and compares the identity with the account that owns the host. Use this mode on a machine whose local users and processes you trust. Keep the app and gateway bound to loopback. The system gateway unit is also available for a dedicated owner-operated machine. It expects the same Serve configuration. For shared operator groups, put the control plane behind your organization's TLS and access proxy and configure a ProcessRig operator token. [Tailscale Serve and identity headers](https://tailscale.com/docs/features/tailscale-serve#identity-headers)

Set `BSF_TAILNET_HTTPS_PORT`, `BSF_TAILNET_PROXY_PORT`, and `BSF_TAILNET_APP_PORT` in `~/.config/processrig/tailnet.env` (user unit) or `/etc/processrig/tailnet.env` (system unit) if you change ports. Their defaults are `7310`, `17310`, and `7310`. Match those values in Serve and in the app environment. Keep the configuration file and data directory private.

## Managed Linux host

Place the checkout in `/opt/processrig`, build it with `npm ci` and `npm run build`, and provide Node.js 22.13 or newer at `/usr/local/bin/node`. If your Node install uses a different path, override `ExecStart` with a unit drop-in. Provide a readable checkout and keep the release files owned by your deployment account.

```sh
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin processrig
sudo install -d -m 0700 /etc/processrig
sudoedit /etc/processrig/control-plane.env
sudo chmod 0600 /etc/processrig/control-plane.env
sudo install -m 0644 deploy/systemd/processrig.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now processrig.service
curl --fail http://127.0.0.1:7310/healthz
```

The unit creates `/var/lib/processrig` for SQLite, workspaces, and managed credentials. Keep `BSF_DATA_DIR` at that location with the supplied unit. Configure projects and credentials through `control-plane.env` using one `NAME=value` assignment per line. Register Git checkouts from a readable path such as `/srv/git`. Place custom factory files and any local MCP server dependencies outside home directories so the service can read them. For TLS access set `BSF_SECURE_COOKIE=true` and route the app through the TLS proxy. [Control-plane configuration](operations.md)

### Optional isolated verification runner

On the runner host, deploy the same ProcessRig release, install Docker, and make the verification image available locally. Grant Docker access only to the runner account. Docker group membership grants control over the Docker daemon, so scope access to a dedicated verification host. [Docker daemon access](https://docs.docker.com/engine/install/linux-postinstall/#manage-docker-as-a-non-root-user)

```sh
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin processrig-runner
sudo install -d -m 0700 /etc/processrig
sudoedit /etc/processrig/runner.env
sudo chmod 0600 /etc/processrig/runner.env
sudo install -m 0644 deploy/systemd/processrig-runner.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now processrig-runner.service
```

Set `BSF_RUNNER_IMAGE` and a strong `BSF_RUNNER_TOKEN` in `runner.env`. Set the same token on the control plane along with `BSF_RUNNER_URL`. Use a TLS proxy for cross-host runner traffic. The runner listens on `127.0.0.1:7311` by default. [Runner configuration](operations.md#verification-runner)

## Logs, upgrades, and recovery

```sh
systemctl status processrig.service
systemctl show processrig.service -p NRestarts
journalctl -u processrig.service -f
```

For upgrades, finish active runs, stop the service, and take a consistent backup of the state directory and deployment configuration. Install and build the chosen release and then start the service and check `/healthz`. Rollback after a data format change may require restoring the matching pre-upgrade state. Queued work and approval gates persist. Work interrupted by a crash is recorded as failed and can be reviewed before retrying. Use `systemctl reset-failed processrig.service` after resolving a failed configuration if systemd has reached its start limit. [Enterprise recovery](enterprise.md#capacity-and-recovery) · [systemd restart behavior](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#Restart=)
