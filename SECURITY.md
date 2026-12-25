# Security

ProcessRig is a self-hosted control plane for a trusted operator group. Keep it bound to loopback by default. For shared access, use a trusted HTTPS proxy, configure a strong operator token, and set `BSF_SECURE_COOKIE=true`. Operators on one instance share access to its factories and integrations. [Deployment and access](docs/enterprise.md)

## Report a vulnerability

Use the repository's **Security → Advisories → Report a vulnerability** form when private reporting is enabled. Include the affected version, the deployment configuration relevant to the issue, and the observed impact. Redact credentials, private URLs, repository contents, and user data. Keep security details out of public issues while a fix is being coordinated. [GitHub private reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-a-vulnerability)
