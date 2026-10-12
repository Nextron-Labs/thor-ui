// Writes build/THIRD-PARTY-NOTICES.txt: the licenses of the libraries that Vite bundles into the app.
// Electron and Chromium ship their own LICENSE / LICENSES.chromium.html inside the application folder.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Libraries bundled into the renderer (react-dom brings scheduler). Keep in sync with package.json devDependencies that src/renderer imports.
const BUNDLED = ['react', 'react-dom', 'scheduler', 'lucide-react', '@fontsource/roboto', '@fontsource/roboto-condensed', '@fontsource/roboto-mono']

const parts = [
  'THOR Forensic Lab – third-party notices',
  '',
  'The application is licensed under the GNU General Public License v3 (see LICENSE.txt).',
  'Electron and Chromium: see LICENSE and LICENSES.chromium.html in the application folder.',
  'The libraries below are bundled into the application and are used under their own licenses.',
  ''
]
let missing = 0
for (const name of BUNDLED) {
  const dir = path.join(root, 'node_modules', name)
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const file = fs.readdirSync(dir).find((f) => /^licen[sc]e(\.|$)/i.test(f))
  if (!file) missing++
  parts.push('='.repeat(78), `${name} ${pkg.version}  (${pkg.license})`, pkg.homepage ?? pkg.repository?.url ?? '', '='.repeat(78), file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : '(no license file shipped with this package)', '')
}
if (missing) {
  console.error(`${missing} bundled package(s) ship no license file; add their text before releasing.`)
  process.exit(1)
}
fs.mkdirSync(path.join(root, 'build'), { recursive: true })
fs.writeFileSync(path.join(root, 'build', 'THIRD-PARTY-NOTICES.txt'), parts.join('\n'))
console.log(`wrote build/THIRD-PARTY-NOTICES.txt (${BUNDLED.length} packages)`)
