// index.js
const fs = require("fs");
const path = require("path");
const fetch = require("node-fetch");
const dotenv = require("dotenv");
const readline = require("readline");

const ENV_FILE = path.join(process.cwd(), ".env.local");
const OUTPUT_BASE_DIR = path.join(process.cwd(), "wwwroot", "images", "figma");

const ENV_TEMPLATE = `# Figma API token (required)
FIGMA_TOKEN=""

# Figma file ID (required)
FIGMA_FILE_ID=""

# Optional: specific page to pull icons from
FIGMA_ICONS_PAGE="IconsForDev"
`;

// Slugify function for clean names
function slugify(name) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

// Helper to prompt user
function askQuestion(query) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) =>
    rl.question(query, (ans) => {
      rl.close();
      resolve(ans.trim().toLowerCase());
    })
  );
}

// Recursive function to find all components in a node
function findComponents(node) {
  let components = [];
  if (node.type === "COMPONENT") {
    components.push(node);
  }
  if (node.children && node.children.length > 0) {
    for (const child of node.children) {
      components = components.concat(findComponents(child));
    }
  }
  return components;
}

// Extract sections (or frames) with their components
function extractSectionsWithComponents(page) {
  const result = {};

  for (const node of page.children) {
    if (node.type === "SECTION" || node.type === "FRAME") {
      const sectionSlug = slugify(node.name);
      const components = findComponents(node);

      if (components.length > 0) {
        if (!result[sectionSlug]) {
          result[sectionSlug] = [];
        }
        result[sectionSlug] = result[sectionSlug].concat(components);
      }
    }
  }

  return result;
}

// Main exported function – note: no process.exit() here
async function pullFigmaIcons() {
  // 1. Ensure .env.local exists
  if (!fs.existsSync(ENV_FILE)) {
    fs.writeFileSync(ENV_FILE, ENV_TEMPLATE, "utf-8");
    throw new Error(".env.local created. Please fill in the values and run again.");
  }

  // Load env
  dotenv.config({ path: ENV_FILE });

  const FIGMA_TOKEN = process.env.FIGMA_TOKEN;
  const FILE_ID = process.env.FIGMA_FILE_ID;
  const PAGE_NAME = process.env.FIGMA_ICONS_PAGE || "IconsForDev";

  if (!FIGMA_TOKEN || !FILE_ID) {
    throw new Error("Missing FIGMA_TOKEN or FIGMA_FILE_ID in .env.local");
  }

  // Ensure base directory exists
  fs.mkdirSync(OUTPUT_BASE_DIR, { recursive: true });

  console.log(`🔗 Fetching icons from Figma page: "${PAGE_NAME}"...`);

  const fileRes = await fetch(`https://api.figma.com/v1/files/${FILE_ID}`, {
    headers: { "X-Figma-Token": FIGMA_TOKEN },
  });
  if (!fileRes.ok) {
    throw new Error(`Failed to fetch file: ${fileRes.status} ${fileRes.statusText}`);
  }

  const data = await fileRes.json();
  const page = data.document.children.find((p) => p.name === PAGE_NAME);
  if (!page) {
    throw new Error(`Page "${PAGE_NAME}" not found`);
  }

  const sections = extractSectionsWithComponents(page);

  if (Object.keys(sections).length === 0) {
    console.warn("⚠️ No sections with components found on page:", PAGE_NAME);
    return;
  }

  // Collect existing files to determine if we need overwrite prompt
  const existingGlobal = [];

  for (const [sectionSlug, components] of Object.entries(sections)) {
    const sectionDir = path.join(OUTPUT_BASE_DIR, sectionSlug);
    fs.mkdirSync(sectionDir, { recursive: true });

    for (const comp of components) {
      const name = slugify(comp.name);
      const svgPath = path.join(sectionDir, `${name}.svg`);
      if (fs.existsSync(svgPath)) {
        existingGlobal.push({ sectionSlug, name, svgPath });
      }
    }
  }

  let overwriteAll = false;
  if (existingGlobal.length > 0) {
    const ans = await askQuestion(
      `⚠️ ${existingGlobal.length} existing SVGs found in wwwroot/images/figma. Do you want to replace all? (yes/no): `
    );
    overwriteAll = ans === "yes" || ans === "y";
  }

  // Now fetch and write per-section
  for (const [sectionSlug, components] of Object.entries(sections)) {
    const sectionDir = path.join(OUTPUT_BASE_DIR, sectionSlug);

    console.log(
      `\n📂 Exporting section "${sectionSlug}" → ${path.relative(process.cwd(), sectionDir)}`
    );

    const ids = components.map((c) => c.id).join(",");

    const imagesRes = await fetch(
      `https://api.figma.com/v1/images/${FILE_ID}?ids=${ids}&format=svg`,
      { headers: { "X-Figma-Token": FIGMA_TOKEN } }
    );

    if (!imagesRes.ok) {
      console.warn(
        `⚠️ Failed to fetch images for section "${sectionSlug}": ${imagesRes.status} ${imagesRes.statusText}`
      );
      continue;
    }

    const { images } = await imagesRes.json();

    for (const [id, url] of Object.entries(images)) {
      const comp = components.find((c) => c.id === id);
      if (!comp) continue;

      const name = slugify(comp.name);
      const svgPath = path.join(sectionDir, `${name}.svg`);

      if (!overwriteAll && fs.existsSync(svgPath)) {
        console.log(`⏩ Skipping ${sectionSlug}/${name}.svg (exists)`);
        continue;
      }

      const iconRes = await fetch(url);
      if (!iconRes.ok) {
        console.warn(`⚠️ Failed to download ${sectionSlug}/${name}.svg: ${iconRes.statusText}`);
        continue;
      }

      const svg = await iconRes.text();

      const existed = fs.existsSync(svgPath);
      let updated = false;

      if (existed) {
        const oldSvg = fs.readFileSync(svgPath, "utf8");
        if (oldSvg.trim() !== svg.trim()) {
          fs.writeFileSync(svgPath, svg);
          updated = true;
        }
      } else {
        fs.writeFileSync(svgPath, svg);
      }

      if (!existed) {
        console.log(`🆕 Created ${sectionSlug}/${name}.svg`);
      } else if (updated) {
        console.log(`🔁 Updated ${sectionSlug}/${name}.svg`);
      } else {
        console.log(`⏩ Kept ${sectionSlug}/${name}.svg (unchanged)`);
      }
    }
  }

  console.log(`\n🎉 Done! SVG assets saved under: ${OUTPUT_BASE_DIR}`);
}

module.exports = {
  pullFigmaIcons,
  slugify,
};
