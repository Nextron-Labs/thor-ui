import { inspectSource } from './sourceProbeWorker'
// Electron's parent message port keeps utility processes alive. Exit once stdout has flushed.
process.stdout.write(JSON.stringify(inspectSource(process.argv[2])), () => process.exit(0))
