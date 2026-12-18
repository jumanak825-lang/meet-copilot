/* Single source of truth: the prepared cards live in web/kb.js + web/kb2.js.
   This writes them to kb/dram_interview.json for the desktop app.
   Run after editing any card:  node tools/export_kb.js */
const fs = require("fs");
const path = require("path");
const web = path.join(__dirname, "..", "web");
const code = fs.readFileSync(path.join(web, "kb.js"), "utf8") + "\n"
           + fs.readFileSync(path.join(web, "kb2.js"), "utf8") + "\nreturn KB;";
const KB = new Function(code)();
const out = path.join(__dirname, "..", "kb", "dram_interview.json");
fs.writeFileSync(out, JSON.stringify(KB, null, 1) + "\n");
console.log("wrote " + KB.length + " cards to " + path.relative(process.cwd(), out));
