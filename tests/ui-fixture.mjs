// An isolated Next app using the real components and synthetic props. No .env or auth.
import {
  mkdir,
  readFile,
  writeFile,
  symlink,
  copyFile,
  mkdtemp,
} from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
const root = process.cwd();
const dir = await mkdtemp(path.join(tmpdir(), "pointed-ui-"));
// Each run copies about 126 MB of build output here; remove it when the fixture stops.
// node_modules, public and src/* are symlinks, so this removes the links, not their targets.
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
await mkdir(path.join(dir, "src/app"), { recursive: true });
await symlink(path.join(root, "node_modules"), path.join(dir, "node_modules"));
await symlink(path.join(root, "public"), path.join(dir, "public"));
for (const name of ["components", "lib"])
  await symlink(path.join(root, "src", name), path.join(dir, "src", name));
for (const name of ["tsconfig.json", "postcss.config.mjs"])
  await copyFile(path.join(root, name), path.join(dir, name));
await writeFile(
  path.join(dir, "package.json"),
  JSON.stringify({
    private: true,
    dependencies: JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).dependencies,
  }),
);
for (const name of ["layout.tsx", "globals.css", "room.css", "app.css"])
  await copyFile(
    path.join(root, "src/app", name),
    path.join(dir, "src/app", name),
  );
const demo = await readFile(path.join(root, "src/app/demo/page.tsx"), "utf8");
await writeFile(
  path.join(dir, "src/fixture.ts"),
  demo
    .slice(0, demo.indexOf("export default async"))
    .replace('import { LiveRoom } from "@/components/LiveRoom";', "")
    .replace("const demoSnapshot", "export const demoSnapshot"),
);
await copyFile(
  path.join(root, "tests/fixtures/page.tsx"),
  path.join(dir, "src/app/page.tsx"),
);
await mkdir(path.join(dir, "src/app/api/fixture-snapshot"), { recursive: true });
await writeFile(
  path.join(dir, "src/app/api/fixture-snapshot/route.ts"),
  'import { demoSnapshot } from "@/fixture";\nexport function GET() { return Response.json({ snapshot: demoSnapshot }); }\n',
);
await mkdir(path.join(dir, "src/app/privacy"), { recursive: true });
await copyFile(
  path.join(root, "src/app/privacy/page.tsx"),
  path.join(dir, "src/app/privacy/page.tsx"),
);
const invitePath = "src/app/s/[code]/page.tsx";
const invite = await readFile(path.join(root, invitePath), "utf8");
await mkdir(path.dirname(path.join(dir, invitePath)), { recursive: true });
await writeFile(
  path.join(dir, invitePath),
  invite
    .replace('import { getCurrentUser } from "@/lib/auth";', 'const getCurrentUser = async () => null;')
    .replace(
      'import { getPublicSessionPreview } from "@/lib/sessions";',
      'const getPublicSessionPreview = async (code) => code === "fixture-invite" ? { title: "Fixture pointing session", teamName: "Test workspace", issueCount: 3 } : null;',
    ),
);
// The isolated fixture omits server modules; the real app is typechecked separately.
await writeFile(path.join(dir, "next.config.mjs"),
  // Match the app: the dev badge would sit on the room's bottom-edge controls.
  'export default { devIndicators: false, typescript: { ignoreBuildErrors: true } };');
const production = Boolean(process.env.UI_TEST_PRODUCTION);
const options = {
  cwd: dir,
  stdio: "inherit",
  env: { PATH: process.env.PATH, HOME: process.env.HOME, TZ: "UTC", NEXT_PUBLIC_CLARITY_PROJECT_ID: process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID, NODE_ENV: production ? "production" : "development" },
};
const next = path.join(root, "node_modules/.bin/next");
if (production) {
  const build = spawn(next, ["build", "--webpack"], options);
  const code = await new Promise(resolve => build.on("exit", resolve));
  if (code !== 0) process.exit(code ?? 1);
}
const child = spawn(
  next,
  production
    ? ["start", "--port", "3005", "--hostname", "127.0.0.1"]
    : ["dev", "--webpack", "--port", "3005", "--hostname", "127.0.0.1"],
  options,
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
