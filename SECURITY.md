# Security

## Report a vulnerability

Use **Report a vulnerability** in the repository's Security tab if private reporting is enabled. If it is not available, ask a maintainer for a private reporting channel without including the details in a public issue. Report the affected version or commit, the affected surface, and the smallest reproduction using synthetic data. Do not include bearer tokens, invite codes, or a real review database in a report.

## Trust boundaries

- Prefer `wom mcp` locally. It validates review responses against the contract and the bundled catalog. It cannot verify that a remote service's reported numbers are true.
- Connect a harness directly to a remote `/mcp` endpoint only if you run or fully trust it. The server controls its tool metadata and results; there is no local Word of Model validation in that configuration.
- The service stores token hashes, not token values. Treat `~/.config/wom/credentials.json`, invite codes, the database, and its backups as sensitive. Rotate an exposed reporter token immediately or have the operator revoke the reporter. Keep the database, its sidecars, and backups in operator-only directories (mode 0700). Check that existing files are mode 0600.
- Put TLS in front of non-loopback instances. Set the public origin and trusted proxy count deliberately. Do not give the container access to its host's credentials or sockets.
- Public review reads exclude anonymous reviews and omit individual reviews and reporter or group identifiers. Each published outcome statistic covers the configured minimum number of independent groups. Comparing overlapping queries or successive answers can reveal an individual review’s contents. Count buckets are for presentation. Keep the minimum at five independent groups or higher on a public instance. Choose invite groups that really represent independent parties.
