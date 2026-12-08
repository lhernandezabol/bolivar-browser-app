const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");
const vendor = path.join(dist, "vendor");

fs.mkdirSync(dist, { recursive: true });
fs.mkdirSync(path.join(dist, "renderer"), { recursive: true });
for (const file of ["index.html", "styles.css", "welcome.html"]) {
  fs.copyFileSync(
    path.join(root, "src", "renderer", file),
    path.join(dist, "renderer", file),
  );
}
fs.mkdirSync(path.join(vendor, "bootstrap"), { recursive: true });
fs.mkdirSync(path.join(vendor, "bootstrap-icons"), { recursive: true });
fs.mkdirSync(path.join(vendor, "fonts"), { recursive: true });
fs.copyFileSync(
  path.join(root, "node_modules", "bootstrap", "dist", "css", "bootstrap.min.css"),
  path.join(vendor, "bootstrap", "bootstrap.min.css"),
);
fs.copyFileSync(
  path.join(root, "node_modules", "bootstrap-icons", "font", "bootstrap-icons.min.css"),
  path.join(vendor, "bootstrap-icons", "bootstrap-icons.min.css"),
);
fs.cpSync(
  path.join(root, "node_modules", "bootstrap-icons", "font", "fonts"),
  path.join(vendor, "fonts"),
  { recursive: true },
);
