import { build } from "esbuild";
const common = { bundle: true, format: "iife", target: "chrome110", minify: true, legalComments: "none", logLevel: "info" };
for (const name of ["content", "background", "popup"]) {
  await build({ ...common, entryPoints: [`src/${name}.js`], outfile: `extension/${name}.js` });
}
