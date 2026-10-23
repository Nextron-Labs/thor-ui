import { inspectSource } from './sourceProbeWorker'
process.stdout.write(JSON.stringify(inspectSource(process.argv[2])))
