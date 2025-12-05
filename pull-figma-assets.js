#!/usr/bin/env node

const { pullFigmaIcons } = require("./index");

pullFigmaIcons().catch((err) => {
  console.error("❌ Error:", err.message);
  process.exit(1);
});
