# AI Sales Intelligence

React + Vite frontend and Node.js + Express backend, ready for VS Code.

## Develop

Open this folder in VS Code, open a terminal, and run:

```powershell
npm.cmd install
npm.cmd run dev
```

Open http://127.0.0.1:5173. The API runs on http://127.0.0.1:3001; Vite proxies `/api` requests to it. Ctrl+C stops both services.

Alternatively: Ctrl+Shift+P → Tasks: Run Task → Start React + Node.js.

## Files

- `src/App.jsx`: React interface.
- `src/style.css`: styles (Tailwind CSS).
- `server/app.js`: Express app and API routes.
- `server/index.js`: backend server.
- `vite.config.js`: frontend development and API proxy.

## Validate and build

```powershell
npm.cmd test
npm.cmd run build
npm.cmd start
```

After building, Express serves both the built frontend and API at http://127.0.0.1:3001. Stop the development server first to free the port. For backend debugging, stop the running backend and use VS Code's Debug Node.js API launch configuration.

The existing Node.js installation is used. PHP and Composer are not required. No database or AI integration is configured yet. The previous Laravel project is preserved in the sibling `ai-sales-intelligence-laravel-backup` folder, including its SQLite database.

References: https://vite.dev/config/server-options and https://expressjs.com/en/starter/installing.html
