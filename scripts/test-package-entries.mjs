import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { chromium } from 'playwright'

import { consumerNode, installConsumer, pnpmCommand } from './consumer-runtime.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
// Use the locked documentation bundler without adding a consumer dependency.
const astroRequire = createRequire(createRequire(import.meta.url).resolve('astro/package.json'))
const { build, normalizePath } = await import(pathToFileURL(astroRequire.resolve('vite')).href)
const temporaryDir = await realpath(await mkdtemp(path.join(tmpdir(), 'destyler-package-entries-')))
const entries = ['@destyler/navigation-menu', '@destyler/scroll-area', '@destyler/date', '@destyler/number-input']
const datePeers = ['3.0.0', '3.10.1', '3.12.4']
const runtimeFields = ['dependencies', 'optionalDependencies', 'peerDependencies']

function execute(command, args, cwd, capture = false) {
  const result = spawnSync(command, args, {
    cwd,
    env: process.env,
    stdio: capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  })
  // Capturing output for assertions must not hide warnings or expected failures.
  if (capture) {
    process.stdout.write(result.stdout ?? '')
    process.stderr.write(result.stderr ?? '')
  }
  if (result.error)
    throw result.error
  return result
}

function run(command, args, cwd, capture = false) {
  const result = execute(command, args, cwd, capture)
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed\n${result.stdout ?? ''}${result.stderr ?? ''}`)
  return result.stdout
}

function pnpm(args, cwd = root, capture = false) {
  const [command, commandArgs] = pnpmCommand(args)
  return run(command, commandArgs, cwd, capture)
}

async function manifest(directory) {
  return JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'))
}

async function runtimeClosure() {
  const workspaces = new Map()
  for (const workspace of JSON.parse(pnpm(['-r', 'list', '--depth', '-1', '--json'], root, true)))
    workspaces.set(workspace.name, { directory: workspace.path, manifest: await manifest(workspace.path) })
  const closure = new Map()
  function visit(name) {
    if (closure.has(name))
      return
    const workspace = workspaces.get(name)
    assert.ok(workspace, `Missing workspace ${name}`)
    assert.ok(!workspace.manifest.private, `Runtime dependency ${name} must be publishable`)
    closure.set(name, workspace)
    for (const field of runtimeFields) {
      for (const [dependency, specifier] of Object.entries(workspace.manifest[field] ?? {})) {
        if (specifier.startsWith('workspace:'))
          assert.ok(workspaces.has(dependency), `Missing workspace dependency ${dependency}`)
        if (workspaces.has(dependency))
          visit(dependency)
      }
    }
  }
  entries.forEach(visit)
  return [...closure.values()]
}

async function packClosure(packages) {
  const packed = new Map()
  for (const { directory, manifest: source } of packages) {
    const destination = path.join(temporaryDir, 'tarballs', source.name.replace('/', '-'))
    await mkdir(destination, { recursive: true })
    pnpm(['pack', '--pack-destination', destination], directory)
    const files = (await readdir(destination)).filter(name => name.endsWith('.tgz'))
    assert.equal(files.length, 1)
    const tarball = path.join(destination, files[0])
    const integrity = `sha512-${createHash('sha512').update(await readFile(tarball)).digest('base64')}`
    packed.set(source.name, { source, tarball, integrity })
  }
  return packed
}

async function assertProvenance(consumer, packed, datePeer) {
  const lock = JSON.parse(await readFile(path.join(consumer, 'package-lock.json'), 'utf8'))
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (location.endsWith('node_modules/@internationalized/date')) {
      assert.equal(location, 'node_modules/@internationalized/date', 'Unexpected nested Date peer')
      assert.equal(entry.version, datePeer)
      assert.equal(entry.link, undefined)
    }
    if (location.endsWith('node_modules/@internationalized/number')) {
      assert.equal(location, 'node_modules/@internationalized/number', 'Unexpected nested Number dependency')
      assert.equal(entry.version, '3.6.9')
      assert.equal(entry.link, undefined)
    }
    const name = location.match(/(?:^|\/)node_modules\/(@destyler\/[^/]+)$/)?.[1]
    if (!name)
      continue
    assert.ok(packed.has(name), `Unexpected registry/workspace package ${name}`)
    assert.equal(location, `node_modules/${name}`, `Unexpected nested dependency ${name}`)
    assert.equal(entry.link, undefined)
  }
  for (const [name, { source, tarball, integrity }] of packed) {
    const installed = path.join(consumer, 'node_modules', name)
    assert.equal((await lstat(installed)).isSymbolicLink(), false)
    assert.equal(await realpath(installed), installed)
    const entry = lock.packages[`node_modules/${name}`]
    assert.equal(entry.version, source.version)
    assert.ok(entry.resolved.startsWith('file:'))
    assert.equal(path.resolve(consumer, entry.resolved.slice(5)), tarball)
    assert.equal(entry.integrity, integrity)
    const installedManifest = await manifest(installed)
    assert.equal(installedManifest.name, name)
    assert.equal(installedManifest.version, source.version)
    const require = createRequire(path.join(installed, 'package.json'))
    for (const field of runtimeFields) {
      for (const dependency of Object.keys(source[field] ?? {})) {
        if (!packed.has(dependency))
          continue
        assert.equal(installedManifest[field][dependency], packed.get(dependency).source.version)
        assert.ok(require.resolve(dependency).startsWith(`${path.join(consumer, 'node_modules', dependency)}${path.sep}`))
      }
    }
  }
  const numberDirectory = path.join(consumer, 'node_modules/@internationalized/number')
  assert.equal((await manifest(numberDirectory)).version, '3.6.9')
  assert.equal((await lstat(numberDirectory)).isSymbolicLink(), false)
  assert.equal(await realpath(numberDirectory), numberDirectory)
  const numberRequire = createRequire(path.join(consumer, 'node_modules/@destyler/number-input/package.json'))
  assert.ok(numberRequire.resolve('@internationalized/number').startsWith(`${numberDirectory}${path.sep}`))
  const peerDirectory = path.join(consumer, 'node_modules/@internationalized/date')
  assert.equal((await manifest(peerDirectory)).version, datePeer)
  assert.equal((await lstat(peerDirectory)).isSymbolicLink(), false)
  assert.equal(await realpath(peerDirectory), peerDirectory)
  assert.equal(lock.packages['node_modules/@internationalized/date'].version, datePeer)
  const dateRequire = createRequire(path.join(consumer, 'node_modules/@destyler/date/package.json'))
  assert.ok(dateRequire.resolve('@internationalized/date').startsWith(`${peerDirectory}${path.sep}`))
}

const compilerArgs = resolution => ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--moduleResolution', resolution, '--module', resolution === 'NodeNext' ? 'NodeNext' : 'ESNext']

async function assertRejectsBrokenEntries(consumer) {
  for (const name of entries) {
    const filename = path.join(consumer, 'node_modules', name, 'package.json')
    const original = await readFile(filename, 'utf8')
    const source = JSON.parse(original)
    try {
      // Each mutation runs in a fresh consumer process to avoid resolver caching.
      await writeFile(filename, JSON.stringify({ ...source, main: 'dist/missing-entry.cjs' }))
      const runtime = execute(consumerNode, ['imports.mjs', '--legacy'], consumer, true)
      assert.notEqual(runtime.status, 0, `${name}: legacy runtime must reject broken main`)
      assert.ok(runtime.stderr.includes('MODULE_NOT_FOUND') && runtime.stderr.includes(name))
      await writeFile(filename, JSON.stringify({ ...source, types: 'dist/missing-entry.d.ts' }))
      const types = execute(consumerNode, compilerArgs('Node10'), consumer, true)
      assert.notEqual(types.status, 0, `${name}: Node10 consumer must reject broken types`)
      assert.ok(types.stdout.includes('TS7016') && types.stdout.includes(name), types.stdout + types.stderr)
    }
    finally {
      await writeFile(filename, original)
    }
  }
}

async function assertStaticDateImportControl(consumer, datePeer) {
  // Mutate only the disposable installed tarball, then restore its exact bytes.
  const require = createRequire(path.join(consumer, 'package.json'))
  const filename = require.resolve('@destyler/date')
  const original = await readFile(filename, 'utf8')
  try {
    await writeFile(filename, `import { CalendarDate as staticPeerCalendarDate } from '@internationalized/date'\nvoid staticPeerCalendarDate\n${original}`)
    const result = execute(consumerNode, ['imports.mjs'], consumer, true)
    if (datePeer === '3.0.0') {
      assert.notEqual(result.status, 0, 'Minimum peer must reject a restored static named import')
      assert.ok(result.stderr.includes('CalendarDate') && result.stderr.includes('@internationalized/date') && (result.stderr.includes('not found') || result.stderr.includes('does not provide an export named \'CalendarDate\'')), result.stderr)
    }
    else {
      assert.equal(result.status, 0, 'Modern peers support the static named-import control')
    }
  }
  finally {
    await writeFile(filename, original)
  }
  run(consumerNode, ['imports.mjs'], consumer)
}

async function dateBundleEntries(consumer) {
  const require = createRequire(path.join(consumer, 'package.json'))
  const dateEntry = normalizePath(require.resolve('@destyler/date'))
  const peerDirectory = path.join(consumer, 'node_modules/@internationalized/date')
  const peerManifest = await manifest(peerDirectory)
  const peerEntry = normalizePath(path.resolve(peerDirectory, peerManifest.exports?.import ?? peerManifest.module))
  return { dateEntry, peerEntry }
}

function matchesDateExportDiagnostic(diagnostic, { binding, dateEntry, peerEntry, source, statement, reference }) {
  if (!['MISSING_EXPORT', 'IMPORT_IS_UNDEFINED'].includes(diagnostic.code) || typeof diagnostic.message !== 'string')
    return false
  const statementPosition = source.indexOf(statement)
  if (statementPosition < 0)
    return false
  const line = source.slice(0, statementPosition).split('\n').length
  const rolldownNamespace = diagnostic.code === 'IMPORT_IS_UNDEFINED'
  const column = statement.indexOf(rolldownNamespace ? reference : binding)
  const position = statementPosition + column
  if (column < 0 || diagnostic.id !== dateEntry || diagnostic.loc?.file !== dateEntry || diagnostic.loc.line !== line || diagnostic.loc.column !== column || diagnostic.pos !== position || source.split('\n')[line - 1] !== statement)
    return false
  if (diagnostic.code === 'MISSING_EXPORT' && diagnostic.binding === binding)
    return diagnostic.exporter === peerEntry
  // Rolldown omits binding, and namespace warnings also omit exporter. Match
  // the complete diagnostic header so another export or file cannot pass.
  const exporter = normalizePath(path.relative(process.cwd(), peerEntry))
  const header = stripVTControlCharacters(diagnostic.message).split('\n')[0]
  if (rolldownNamespace)
    return diagnostic.binding === undefined && diagnostic.exporter === undefined && header === `[IMPORT_IS_UNDEFINED] Import \`${binding}\` will always be undefined because there is no matching export in '${exporter}'`
  return diagnostic.code === 'MISSING_EXPORT' && diagnostic.binding === undefined && diagnostic.exporter === peerEntry && header === `[MISSING_EXPORT] "${binding}" is not exported by "${exporter}".`
}

async function bundleDate(consumer, entry = 'date-browser-entry.mjs') {
  const warnings = []
  const result = await build({
    root: consumer,
    configFile: false,
    build: {
      write: false,
      lib: {
        entry: path.join(consumer, entry),
        formats: ['es'],
      },
      rollupOptions: {
        onwarn(warning, defaultHandler) {
          // Preserve Vite's normal warning output, including expected controls.
          defaultHandler(warning)
          warnings.push(warning)
        },
      },
    },
  })
  assert.deepEqual(warnings, [], 'Browser bundles must not emit missing-export or other warnings')
  assert.ok(Array.isArray(result))
  assert.equal(result.length, 1)
  assert.equal(result[0].output.length, 1)
  const [chunk] = result[0].output
  assert.equal(chunk.type, 'chunk')
  assert.deepEqual(chunk.imports, [], 'Date browser bundle must include its dependencies')
  assert.deepEqual(chunk.dynamicImports, [])
  for (const name of ['@destyler/date', '@internationalized/date']) {
    const prefix = `${normalizePath(path.join(consumer, 'node_modules', name))}/`
    assert.ok(Object.keys(chunk.modules).some(id => id.startsWith(prefix)), `Browser bundle must use installed ${name}`)
  }
  return chunk.code
}

async function assertDateBrowserBundle(consumer, datePeer) {
  const code = await bundleDate(consumer)
  const date = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  for (const input of ['2024-03-10', '2024-02-29', '0099-12-31', '9999-12-31'])
    assert.equal(date.parseDateString(input, 'ja-JP', 'UTC').toString(), input)
  console.log(`Date peer ${datePeer}, Vite browser bundle parsing in Node: PASS`)
}

async function assertMissingDateExportControls(consumer, datePeer) {
  const { dateEntry: filename, peerEntry } = await dateBundleEntries(consumer)
  const original = await readFile(filename, 'utf8')
  try {
    const statement = 'const optionalDefault = dateModule.default;'
    const brokenDefault = original.replace(/const optionalDefault = Reflect\.get\(dateModule, ['"]default['"]\);/, statement)
    assert.notEqual(brokenDefault, original, 'Static default export control must change the installed bridge')
    await writeFile(filename, brokenDefault)
    await assert.rejects(() => bundleDate(consumer), error => error.code === 'ERR_ASSERTION' && Array.isArray(error.actual) && error.actual.some(warning => matchesDateExportDiagnostic(warning, {
      binding: 'default',
      dateEntry: filename,
      peerEntry,
      source: brokenDefault,
      statement,
      reference: 'dateModule.default',
    })))
  }
  finally {
    await writeFile(filename, original)
  }
  try {
    const brokenNamespace = original.replace('dateModule.CalendarDate ??', 'dateModule.__missingCalendarDate ??')
    assert.notEqual(brokenNamespace, original, 'Missing namespace export control must change the installed bridge')
    await writeFile(filename, brokenNamespace)
    await assert.rejects(() => bundleDate(consumer), error => error.code === 'ERR_ASSERTION' && Array.isArray(error.actual) && error.actual.some(warning => matchesDateExportDiagnostic(warning, {
      binding: '__missingCalendarDate',
      dateEntry: filename,
      peerEntry,
      source: brokenNamespace,
      statement: 'const CalendarDate = dateModule.__missingCalendarDate ?? optionalDefault?.CalendarDate;',
      reference: 'dateModule.__missingCalendarDate',
    })))
  }
  finally {
    await writeFile(filename, original)
  }
  try {
    const statement = 'import { __missingDateBinding } from \'@internationalized/date\''
    const brokenNamed = `${statement}\nvoid __missingDateBinding\n${original}`
    await writeFile(filename, brokenNamed)
    await assert.rejects(() => bundleDate(consumer), (error) => {
      console.error(error.message)
      const diagnostics = Array.isArray(error.errors) ? error.errors : [error]
      return diagnostics.length === 1 && matchesDateExportDiagnostic(diagnostics[0], {
        binding: '__missingDateBinding',
        dateEntry: filename,
        peerEntry,
        source: brokenNamed,
        statement,
        reference: '__missingDateBinding',
      })
    })
  }
  finally {
    await writeFile(filename, original)
  }
  console.log(`Date peer ${datePeer}, static default, missing namespace and named export controls: PASS`)
  await assertDateBrowserBundle(consumer, datePeer)
}

async function assertDateChromium(bundles) {
  const browser = await chromium.launch({ headless: true })
  try {
    for (const { datePeer, code } of bundles) {
      let parserAssertions = 0
      for (const timezoneId of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
        const page = await browser.newPage({ timezoneId })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', (message) => {
          if (message.type() === 'error')
            errors.push(message.text())
        })
        try {
          parserAssertions += await page.evaluate(async (url) => {
            const fixture = await import(url)
            return fixture.assertDateBrowserRuntime()
          }, `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
          assert.deepEqual(errors, [], `Date peer ${datePeer}, ${timezoneId}: browser errors`)
        }
        finally {
          await page.close()
        }
      }
      assert.equal(parserAssertions, 216)
      console.log(`Date peer ${datePeer}, Chromium: ${parserAssertions} ISO parser assertions and public format/range/mutation/month binding assertions passed`)
    }
  }
  finally {
    await browser.close()
  }
}

try {
  const packages = await runtimeClosure()
  pnpm([...entries.flatMap(name => ['--filter', `${name}...`]), '-r', 'run', 'build'])
  const packed = await packClosure(packages)
  const browserBundles = []
  for (const datePeer of datePeers) {
    const consumer = path.join(temporaryDir, `consumer-${datePeer}`)
    await cp(path.join(root, 'scripts/fixtures/package-entries'), consumer, { recursive: true })
    await writeFile(path.join(consumer, 'package.json'), JSON.stringify({
      name: 'destyler-package-entry-consumer',
      private: true,
      type: 'module',
      dependencies: {
        ...Object.fromEntries([...packed].map(([name, { tarball }]) => [name, `file:${tarball}`])),
        '@internationalized/date': datePeer,
        '@internationalized/number': '3.6.9',
        'typescript': '5.9.3',
      },
    }, null, 2))
    // No @destyler runtime dependency may silently fall back to a published version.
    await writeFile(path.join(consumer, '.npmrc'), '@destyler:registry=http://127.0.0.1:9/\nfetch-retries=0\n')
    installConsumer(consumer)
    await assertProvenance(consumer, packed, datePeer)
    const probes = [
      ['modern runtime', ['imports.mjs']],
      ['legacy main runtime', ['imports.mjs', '--legacy']],
      ...['Bundler', 'NodeNext', 'Node10'].map(resolution => [`${resolution} types`, compilerArgs(resolution)]),
    ]
    const failures = []
    for (const [label, args] of probes) {
      const result = execute(consumerNode, args, consumer, true)
      console.log(`Date peer ${datePeer}, ${label}: ${result.status === 0 ? 'PASS' : 'FAIL'}`)
      if (result.status !== 0)
        failures.push(`${label}\n${result.stdout}${result.stderr}`)
    }
    assert.deepEqual(failures, [], failures.join('\n'))
    for (const resolution of ['Bundler', 'NodeNext', 'Node10'])
      run(consumerNode, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.number.json', '--moduleResolution', resolution, '--module', resolution === 'NodeNext' ? 'NodeNext' : 'ESNext'], consumer)
    await assertRejectsBrokenEntries(consumer)
    run(consumerNode, ['imports.mjs', '--legacy'], consumer)
    run(consumerNode, compilerArgs('Node10'), consumer)
    await assertStaticDateImportControl(consumer, datePeer)
    await assertDateBrowserBundle(consumer, datePeer)
    await assertMissingDateExportControls(consumer, datePeer)
    browserBundles.push({ datePeer, code: await bundleDate(consumer, 'date-browser-runtime.mjs') })
    await rm(consumer, { recursive: true, force: true })
  }
  await assertDateChromium(browserBundles)
  console.log('Packed package entries: local tarball provenance, exact Date peers 3.0.0/3.10.1/3.12.4 and Number 3.6.9, modern/legacy runtime, strict Bundler/NodeNext/Node10 types, eight broken-entry controls per peer, static Date import controls, Vite browser bundles, static default/missing Date export controls, and Chromium runtime passed')
}
finally {
  await rm(temporaryDir, { recursive: true, force: true })
}
