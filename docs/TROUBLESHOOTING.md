# Troubleshooting Pine

Start with:

```bash
npm run doctor
```

The doctor checks Node.js, Docker, the configured LaTeX image, Codex installation, ChatGPT login, and the local model cache.

## Codex is missing or signed out

Confirm the CLI is available:

```bash
codex --version
codex login
codex login status
```

Pine does not use an OpenAI API key. If the model list is empty after login, run Codex once in a terminal so it can refresh `~/.codex/models_cache.json`, then restart Pine.

## Docker is unavailable

Start Docker Desktop on macOS or Windows, or start Docker Engine on Linux. Confirm it works:

```bash
docker info
```

Then rerun `npm run setup`. Pine defaults to the full `texlive/texlive:latest` image for broad package compatibility and compiles with networking disabled. The initial image download is large.

## The compiler image is missing

Run:

```bash
npm run setup
```

To use a smaller TeX Live scheme, copy `.env.example` to `.env.local` and set, for example:

```dotenv
PINE_LATEX_DOCKER_IMAGE=texlive/texlive:latest-small
PINE_LATEX_ENGINE=pdflatex
```

Smaller schemes download faster but may not contain packages required by some projects.

## A port is already in use

Pine uses `127.0.0.1:3000`; development also uses `127.0.0.1:3001`. Close the process using that port and start Pine again. Pine never kills unrelated processes automatically.

## Rebuild a damaged install

```bash
npm run setup
```

The setup command uses the checked-in lockfiles, reinstalls both workspaces, prepares the compiler, and rebuilds the UI.

## Recover unsaved work

Pine records recovery drafts in the browser's local storage while you type. Return to the same project and file to restore the draft. Saving removes the recovery draft.

Project data lives in `data/projects`. Do not delete that directory unless you intend to remove every local Pine project. Export important projects regularly with the backup icon in the Workspace header.

## Windows notes

Use current Node.js, Codex CLI, and Docker Desktop with Linux containers enabled. Native Windows installation/build behavior is covered by CI, while the final live Codex and Docker Desktop combination should still be verified on the target machine.
