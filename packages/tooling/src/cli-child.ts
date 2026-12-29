#!/usr/bin/env bun
import { runToolingStartup } from "./cli-startup.ts";

await runToolingStartup("child");
