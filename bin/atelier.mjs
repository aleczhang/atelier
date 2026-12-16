#!/usr/bin/env node
import { main } from '../lib/commands.js'

process.exitCode = main(process.argv.slice(2))
