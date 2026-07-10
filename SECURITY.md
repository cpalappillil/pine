# Security

Pine is a local application. Its API binds to `127.0.0.1` by default, Codex runs in a read-only project sandbox, agent-proposed file operations are validated and applied by Pine, and LaTeX compiles in a resource-limited Docker container with networking disabled.

Do not expose Pine's local ports to the public internet. Keep Codex CLI and Docker updated.

To report a vulnerability privately, use GitHub's private vulnerability reporting for this repository.
