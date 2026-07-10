# Pine

Pine is a local, open-source, agentic LaTeX workspace. It combines a central source/PDF canvas with a project-scoped Codex agent, file management, recoverable drafts, and compilation that must succeed before agent changes are committed.

![Pine workspace](docs/screenshots/pine-workspace.png)

## Why Pine is local

Pine runs through the Codex CLI already authenticated on your computer. It does not ask for or store an OpenAI API key. Your projects stay under `data/projects`, while prompts and selected attachment context are processed through your Codex/ChatGPT session.

## Features

- Agent, Suggest, and Plan modes
- Current Codex model discovery from the local CLI
- Project-scoped threads, files, memory, and attachments
- Read-only Codex sandbox with validated project-file operations
- TeX Live/pdflatex compilation in a network-disabled Docker container
- Compile-before-commit behavior with automatic repair attempts
- Green/red line changes since the last successful compile
- Local recovery drafts and unsaved-change warnings
- Portable `.pine.json` project backups
- Live thinking, tool-call, result, and response output

## Requirements

- Node.js 20.9 or newer
- Docker Desktop or Docker Engine
- [Codex CLI](https://developers.openai.com/codex/cli/), signed in with ChatGPT

## Install and run

```bash
git clone https://github.com/cpalappillil/pine.git
cd pine
npm run setup
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The setup command installs both dependency sets, prepares the compiler image, and builds the static UI. Subsequent launches only need `npm start`.

If setup fails, run:

```bash
npm run doctor
```

See [Troubleshooting](docs/TROUBLESHOOTING.md) for targeted fixes.

## Development

After `npm run setup`:

```bash
npm run dev
```

The cross-platform launcher starts the API on `127.0.0.1:3001` and Next.js on `127.0.0.1:3000`. Run the release gates with:

```bash
npm test
npm --prefix Pine-AI-Latex-Editor-codebase run check
```

## Platform status

- macOS: tested locally
- Linux: clean install, build, tests, and Docker compilation covered by CI
- Windows: clean install, build, and tests covered by native Windows CI; final Docker Desktop + live Codex login verification remains manual

Pine uses Node launchers rather than Unix shell commands, `os.homedir()` for Codex discovery, and portable filesystem handling.

## Configuration

No env file is required. Copy `.env.example` only when you need an advanced override such as a different Docker image, compiler engine, timeout, or resource limit.

## Backups and recovery

Pine stores a local recovery draft on every edit. Unsaved tabs and project switches warn before navigation. Use the download icon in the Workspace header to create a portable `.pine.json` backup after saving.

Runtime project data and env files are intentionally excluded from Git.

## License

[MIT](LICENSE)
