import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const BLOCKED_PREFIXES = [
  "/server.js",
  "/package.json",
  "/package-lock.json",
  "/firestore.rules",
  "/firestore.indexes.json",
  "/firebase.json",
  "/eslint.config.mjs",
  "/node_modules",
  "/tests",
];

app.use((req, res, next) => {
  const reqPath = req.path.toLowerCase();
  if (BLOCKED_PREFIXES.some((prefix) => reqPath === prefix || reqPath.startsWith(`${prefix}/`))) {
    return res.status(404).send("Not found");
  }
  next();
});

app.use(
  express.static(__dirname, {
    dotfiles: "ignore",
    index: "index.html",
  })
);

app.listen(PORT, "0.0.0.0", () => {
  console.log(`EduTrack server listening on http://0.0.0.0:${PORT}`);
});
