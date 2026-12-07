#!/usr/bin/env node
import { runCli } from '../lib/core.js'
process.exitCode = await runCli(process.argv.slice(2), null)
